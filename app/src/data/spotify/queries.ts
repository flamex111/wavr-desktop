import { useQuery } from '@tanstack/react-query';
import { useSyncExternalStore } from 'react';
import type { SpotifyTrack } from '@wavr/shared/bridge';
import type { Track } from '@/data/music/types';
import { useSpotifyAuth, useSpotifySignedIn } from '@/extension/useSpotifyAuth';
import { queryClient } from '@/lib/queryClient';
import { isBusySearchError, rankSearchResults } from '@/data/searchRanking';
import { fetchSpotifyCatalogTracks, fetchSpotifyHome, fetchSpotifyPlaylistInfo, fetchSpotifyPlaylists, fetchSpotifyTracks, matchToYouTube, pendingTrack, searchSpotifyCatalog } from './api';

// retry: 0 on every Spotify query below, as on search: the query client's
// default retry:2 re-ran a 429'd host call three times (each one a fresh
// fan-out against an already rate-limited Spotify) and read as a hang.
// The pages all offer a manual retry instead.
function useAccountKey(): string {
  const auth = useSpotifyAuth();
  return auth.state === 'ready' && auth.auth.signedIn ? (auth.auth.user?.name ?? '?') : 'signed-out';
}

export function useSpotifyPlaylists() {
  const signedIn = useSpotifySignedIn();
  const account = useAccountKey();
  return useQuery({
    queryKey: ['spotify', 'data', 'playlists', account],
    queryFn: fetchSpotifyPlaylists,
    enabled: signedIn,
    staleTime: 5 * 60_000,
    retry: 0,
  });
}

export function useSpotifyPlaylistInfo(playlistId: string) {
  const signedIn = useSpotifySignedIn();
  return useQuery({
    queryKey: ['spotify', 'data', 'playlist', playlistId],
    queryFn: () => fetchSpotifyPlaylistInfo(playlistId),
    enabled: signedIn && !!playlistId,
    staleTime: 5 * 60_000,
    retry: 0,
  });
}

/** How many tracks are looked up on YouTube Music at once (with per-lookup timeout so slots never stall). */
const MATCH_PARALLELISM = 5;

export interface SpotifyRows {
  status: 'loading' | 'ready' | 'error';
  error: unknown;
  /** Spotify's rows, each replaced by its YouTube Music song as the matches arrive. */
  rows: Track[];
  total: number;
  /** How many rows still wait on a match. */
  matching: number;
}

/**
 * One playlist's rows and their matches (MainViewModel.openSpotifyPage). The
 * rows go up as soon as they are read, marked as still matching, and are
 * swapped in place as their YouTube Music songs are found. Kept per playlist
 * for the session, like the phone's hoisted page state, so going back to a
 * playlist doesn't look everything up again; matching pauses while nobody is
 * looking and resumes where it stopped.
 */
class PlaylistJob {
  state: SpotifyRows = { status: 'loading', error: null, rows: [], total: 0, matching: 0 };
  private source: SpotifyTrack[] = [];
  private readonly listeners = new Set<() => void>();
  private fetching = false;
  private readonly inFlight = new Set<number>();

  constructor(private readonly load: (onPage: (soFar: SpotifyTrack[], total: number) => void) => Promise<SpotifyTrack[]>) {}

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    this.start();
    return () => void this.listeners.delete(listener);
  };

  private emit(change: Partial<SpotifyRows>) {
    const rows = change.rows ?? this.state.rows;
    this.state = { ...this.state, ...change, matching: rows.filter((r) => r.unavailable === 'matching').length };
    this.listeners.forEach((l) => l());
  }

  private lastMissRetryAt = 0;

  retry() {
    // Also re-matches rows settled as missing: their "Not found" may have
    // been one transient search failure, not a verdict on the song.
    this.rematchMissing(true);
    if (this.state.status !== 'error') return;
    this.emit({ status: 'loading', error: null });
    this.start();
  }

  /** Missing rows go back to matching, at most once a minute unless forced. */
  private rematchMissing(force = false) {
    if (!this.state.rows.some((r) => r.unavailable === 'missing')) return;
    if (!force && Date.now() - this.lastMissRetryAt < 60_000) return;
    this.lastMissRetryAt = Date.now();
    const rows = this.state.rows.map((r, i) =>
      r.unavailable === 'missing' && this.source[i] ? pendingTrack(this.source[i]!) : r,
    );
    this.emit({ rows });
    this.pump();
  }

  private start() {
    if (this.state.status === 'loading' && !this.fetching && !this.source.length) {
      this.fetching = true;
      this.load((soFar, total) => {
        this.source = soFar;
        // Rows already matched keep their match; new ones join as pending.
        const rows = soFar.map((t, i) => this.state.rows[i] ?? pendingTrack(t));
        this.emit({ rows, total });
        this.pump();
      })
        .then(() => this.emit({ status: 'ready' }))
        .catch((error: unknown) => this.emit({ status: this.source.length ? 'ready' : 'error', error }))
        .finally(() => (this.fetching = false));
      return;
    }
    // Revisiting a playlist re-asks about its missing rows (throttled in
    // rematchMissing), so a song that failed to match once can recover
    // without an app restart.
    this.rematchMissing();
    this.pump();
  }

  /** Keeps up to MATCH_PARALLELISM lookups going, in order, while someone is looking. */
  private pump() {
    while (this.inFlight.size < MATCH_PARALLELISM && this.listeners.size > 0) {
      const index = this.state.rows.findIndex((r, i) => r.unavailable === 'matching' && !this.inFlight.has(i));
      if (index < 0) return;
      this.inFlight.add(index);
      const track = this.source[index]!;
      void Promise.race([
        matchToYouTube(track),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 12_000)),
      ])
        .catch(() => null)
        .then((found) => {
          const rows = [...this.state.rows];
          rows[index] = found ?? pendingTrack(track, 'missing');
          this.emit({ rows });
        })
        .finally(() => {
          this.inFlight.delete(index);
          this.pump();
        });
    }
  }
}

const jobs = new Map<string, PlaylistJob>();
const EMPTY_ROWS: SpotifyRows = { status: 'loading', error: null, rows: [], total: 0, matching: 0 };

/** Jobs are kept for the session, but not without bound (every search made one). */
function rememberJob(key: string, job: PlaylistJob): void {
  jobs.set(key, job);
  while (jobs.size > 30) jobs.delete(jobs.keys().next().value!);
}

/**
 * Rows for [playlistId] (per account: another account's rows are never
 * shown), or an inert empty state for null: Library only
 * wants Liked Songs on its Songs section, and asking unconditionally made
 * every Library visit fetch and YouTube-match the whole Liked list.
 */
export function useSpotifyRows(playlistId: string | null): SpotifyRows & { retry: () => void } {
  const auth = useSpotifyAuth();
  const account = auth.state === 'ready' && auth.auth.signedIn ? (auth.auth.user?.name ?? '?') : null;
  const key = `${account}|${playlistId}`;
  let job = playlistId ? jobs.get(key) : undefined;
  if (!job && playlistId) {
    job = new PlaylistJob((onPage) => fetchSpotifyTracks(playlistId, onPage));
    rememberJob(key, job);
  }
  const current = job;
  const state = useSyncExternalStore(
    account && current ? current.subscribe : noSubscribe,
    () => current?.state ?? EMPTY_ROWS,
  );
  return { ...state, retry: () => current?.retry() };
}

const noSubscribe = () => () => undefined;


/** Spotify catalogue search (Android SpotifyCatalog.search + MainViewModel
 *  prefixMatch): 120s cache, the longest earlier query this starts with
 *  stays on screen while the narrower search runs (keepPreviousData), and
 *  results are re-ranked so the official song beats sped/slowed/karaoke/
 *  cover twins. A busy/429 answer is retried quietly twice with backoff —
 *  the listener never sees the raw error (the page words it kindly if the
 *  retries also fail); any other error still surfaces at once. */
export function useSpotifySearch(query: string) {
  const signedIn = useSpotifySignedIn();
  const key = query.trim().toLowerCase();
  return useQuery({
    queryKey: ['spotify', 'data', 'search', key],
    queryFn: () => searchSpotifyCatalog(key),
    enabled: signedIn && !!key,
    staleTime: 120_000, gcTime: 10 * 60_000,
    retry: (count, error) => isBusySearchError(error) && count < 2,
    retryDelay: (count) => Math.min(4_000, 900 * 2 ** count),
    select: (data) => ({
      ...data,
      tracks: rankSearchResults(data.tracks, key, (t) => ({ title: t.title, artist: t.artist, extra: t.album })),
      albums: rankSearchResults(data.albums, key, (a) => ({ title: a.title, artist: a.subtitle })),
      artists: rankSearchResults(data.artists, key, (a) => ({ title: a.title })),
      playlists: rankSearchResults(data.playlists, key, (p) => ({ title: p.title, artist: p.subtitle })),
    }),
    placeholderData: (previous) => {
      if (previous) return previous;
      let best: { len: number; data: unknown } | null = null;
      for (const [queryKey, data] of queryClient.getQueriesData({ queryKey: ['spotify', 'data', 'search'] })) {
        const earlier = String(queryKey[3] ?? '');
        if (data && earlier && earlier !== key && key.startsWith(earlier) && (!best || earlier.length > best.len)) {
          best = { len: earlier.length, data };
        }
      }
      return best?.data as typeof previous;
    },
  });
}
/** Warms a search before it is picked (recent-search rows, hover/focus). */
export function prefetchSpotifySearch(query: string): void {
  const key = query.trim().toLowerCase();
  if (!key) return;
  void queryClient.prefetchQuery({
    queryKey: ['spotify', 'data', 'search', key],
    queryFn: () => searchSpotifyCatalog(key),
    staleTime: 120_000,
    retry: (count, error) => isBusySearchError(error) && count < 2,
    retryDelay: (count) => Math.min(4_000, 900 * 2 ** count),
  });
}
/** Spotify home shelves (Android home feed). */
export function useSpotifyHome() {
  const signedIn = useSpotifySignedIn();
  const account = useAccountKey();
  // Account in the key: another account never sees the previous one's
  // home/For You shelves from cache while the new feed loads.
  return useQuery({ queryKey: ['spotify', 'data', 'home', account], queryFn: fetchSpotifyHome, enabled: signedIn, staleTime: 5 * 60_000, retry: 0 });
}
/** Search-result tracks, matched to YouTube Music like a playlist's rows. */
export function useSpotifyTrackRows(key: string, tracks: SpotifyTrack[] | undefined): SpotifyRows & { retry: () => void } {
  const jobKey = `rows|${key}|${tracks?.map((t) => t.id).join(',') ?? ''}`;
  let job = jobs.get(jobKey);
  if (!job && tracks) {
    const source = tracks;
    job = new PlaylistJob(async (onPage) => { onPage(source, source.length); return source; });
    rememberJob(jobKey, job);
  }
  const current = job;
  const state = useSyncExternalStore(current ? current.subscribe : noSubscribe, () => current?.state ?? EMPTY_ROWS);
  return { ...state, retry: () => current?.retry() };
}
/** A Spotify album/artist page's tracks + header. */
export function useSpotifyCatalogPage(kind: 'album' | 'artist', id: string) {
  const signedIn = useSpotifySignedIn();
  const info = useQuery({ queryKey: ['spotify', 'data', 'catalog', kind, id], queryFn: () => fetchSpotifyCatalogTracks(kind, id), enabled: signedIn && !!id, staleTime: 30 * 60_000, retry: 0 });
  const rows = useSpotifyTrackRows(`${kind}:${id}`, info.data?.tracks);
  return { info, rows };
}
