import { useQuery } from '@tanstack/react-query';
import { useSyncExternalStore } from 'react';
import type { SpotifyTrack } from '@bitchord/shared/bridge';
import type { Track } from '@/data/music/types';
import { useSpotifyAuth, useSpotifySignedIn } from '@/extension/useSpotifyAuth';
import { queryClient } from '@/lib/queryClient';
import { fetchSpotifyCatalogTracks, fetchSpotifyHome, fetchSpotifyPlaylistInfo, fetchSpotifyPlaylists, fetchSpotifyTracks, matchToYouTube, pendingTrack, searchSpotifyCatalog } from './api';

export function useSpotifyPlaylists() {
  const signedIn = useSpotifySignedIn();
  return useQuery({
    queryKey: ['spotify', 'data', 'playlists'],
    queryFn: fetchSpotifyPlaylists,
    enabled: signedIn,
    staleTime: 5 * 60_000,
  });
}

export function useSpotifyPlaylistInfo(playlistId: string) {
  const signedIn = useSpotifySignedIn();
  return useQuery({
    queryKey: ['spotify', 'data', 'playlist', playlistId],
    queryFn: () => fetchSpotifyPlaylistInfo(playlistId),
    enabled: signedIn && !!playlistId,
    staleTime: 5 * 60_000,
  });
}

/** How many tracks are looked up on YouTube Music at once (MainViewModel.SPOTIFY_MATCH_PARALLELISM). */
const MATCH_PARALLELISM = 6;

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

  retry() {
    if (this.state.status !== 'error') return;
    this.emit({ status: 'loading', error: null });
    this.start();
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
    this.pump();
  }

  /** Keeps up to MATCH_PARALLELISM lookups going, in order, while someone is looking. */
  private pump() {
    while (this.inFlight.size < MATCH_PARALLELISM && this.listeners.size > 0) {
      const index = this.state.rows.findIndex((r, i) => r.unavailable === 'matching' && !this.inFlight.has(i));
      if (index < 0) return;
      this.inFlight.add(index);
      const track = this.source[index]!;
      void matchToYouTube(track)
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

/** Per account and playlist: another account's rows are never shown. */
export function useSpotifyRows(playlistId: string): SpotifyRows & { retry: () => void } {
  const auth = useSpotifyAuth();
  const account = auth.state === 'ready' && auth.auth.signedIn ? (auth.auth.user?.name ?? '?') : null;
  const key = `${account}|${playlistId}`;
  let job = jobs.get(key);
  if (!job) {
    job = new PlaylistJob((onPage) => fetchSpotifyTracks(playlistId, onPage));
    jobs.set(key, job);
  }
  const current = job;
  const state = useSyncExternalStore(account ? current.subscribe : noSubscribe, () => current.state);
  return { ...state, retry: () => current.retry() };
}

const noSubscribe = () => () => undefined;


/** Spotify catalogue search (Android SpotifyCatalog.search + MainViewModel
 *  prefixMatch): 120s cache, no React-Query retry on top of the host's own
 *  429 handling (a retry here re-ran the whole fan-out and read as a
 *  timeout), and the longest earlier query this starts with stays on
 *  screen while the narrower search runs. */
export function useSpotifySearch(query: string) {
  const signedIn = useSpotifySignedIn();
  const key = query.trim().toLowerCase();
  return useQuery({
    queryKey: ['spotify', 'data', 'search', key],
    queryFn: () => searchSpotifyCatalog(query),
    enabled: signedIn && !!key,
    staleTime: 120_000, gcTime: 5 * 60_000, retry: 0,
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
/** Spotify home shelves (Android home feed). */
export function useSpotifyHome() {
  const signedIn = useSpotifySignedIn();
  return useQuery({ queryKey: ['spotify', 'data', 'home'], queryFn: fetchSpotifyHome, enabled: signedIn, staleTime: 5 * 60_000 });
}
/** Search-result tracks, matched to YouTube Music like a playlist's rows. */
export function useSpotifyTrackRows(key: string, tracks: SpotifyTrack[] | undefined): SpotifyRows {
  const jobKey = `rows|${key}|${tracks?.map((t) => t.id).join(',') ?? ''}`;
  let job = jobs.get(jobKey);
  if (!job && tracks) {
    const source = tracks;
    job = new PlaylistJob(async (onPage) => { onPage(source, source.length); return source; });
    jobs.set(jobKey, job);
  }
  const current = job;
  return useSyncExternalStore(current ? current.subscribe : noSubscribe, () => current?.state ?? EMPTY_ROWS);
}
const EMPTY_ROWS: SpotifyRows = { status: 'loading', error: null, rows: [], total: 0, matching: 0 };
/** A Spotify album/artist page's tracks + header. */
export function useSpotifyCatalogPage(kind: 'album' | 'artist', id: string) {
  const signedIn = useSpotifySignedIn();
  const info = useQuery({ queryKey: ['spotify', 'data', 'catalog', kind, id], queryFn: () => fetchSpotifyCatalogTracks(kind, id), enabled: signedIn && !!id, staleTime: 30 * 60_000 });
  const rows = useSpotifyTrackRows(`${kind}:${id}`, info.data?.tracks);
  return { info, rows };
}
