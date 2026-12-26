import type { SpotifyPlaylist, SpotifyTrack } from '@wavr/shared/bridge';
import { best, queries, type MatchCandidate } from '@/data/match/trackMatcher';
import { searchSongs } from '@/data/music/api';
import type { Track } from '@/data/music/types';
import { getBridge } from '@/extension/bridge';

/**
 * Spotify through the extension (prompt §7.1): the library, a playlist's
 * tracks, and matching each one to its YouTube Music song. Ports
 * SpotifyLibrary.kt's paging and SpotifyImporter.matchTrack.
 */

export const LIKED_ID = 'liked';

function bridge() {
  const b = getBridge();
  if (!b) throw new Error('The wavr extension is not installed');
  return b;
}

/** Every playlist in the library, Liked Songs first, however many pages it takes. */
export async function fetchSpotifyPlaylists(): Promise<SpotifyPlaylist[]> {
  const out: SpotifyPlaylist[] = [];
  for (let offset = 0; ; ) {
    const page = await bridge().call('spotify.playlists', { offset }, { timeoutMs: 30_000 });
    out.push(...page.items);
    offset += page.raw;
    if (page.raw === 0 || offset >= page.total) break;
  }
  return out;
}

export function searchSpotifyCatalog(query: string, fast = false) {
  // 60s, not 30s: a cold host first reads the web-player bundle and mints a
  // token, and a short 429 cooldown is waited out once in the host — that
  // honest path can pass 30s, and the bridge then reported a "timeout" for
  // a search that was about to land. Warm searches answer in ~1s either
  // way; the prefix placeholder rows stay on screen while this runs.
  return bridge().call('spotify.search', { query, fast }, { timeoutMs: 60_000 });
}
/** Fire-and-forget warm on search focus; host throttles to 1/min. */
export function warmSpotifySearch(): void {
  try {
    void bridge().call('spotify.warmSearch', {}, { timeoutMs: 10_000 }).catch(() => undefined);
  } catch {
    // No extension/host: search itself will say so.
  }
}
export function fetchSpotifyHome() {
  return bridge().call('spotify.home', {}, { timeoutMs: 30_000 });
}
export function fetchSpotifyCatalogTracks(kind: 'album' | 'artist', id: string) {
  return bridge().call('spotify.catalogTracks', { kind, id }, { timeoutMs: 30_000 });
}
export function fetchSpotifyPlaylistInfo(playlistId: string) {
  return bridge().call('spotify.playlist', { playlistId }, { timeoutMs: 30_000 });
}

/** Every track of a playlist; [onPage] gets the running list after each page, so a long one fills in. */
export async function fetchSpotifyTracks(playlistId: string, onPage: (soFar: SpotifyTrack[], total: number) => void): Promise<SpotifyTrack[]> {
  const out: SpotifyTrack[] = [];
  for (let offset = 0; ; ) {
    const page = await bridge().call('spotify.tracks', { playlistId, offset }, { timeoutMs: 30_000 });
    out.push(...page.items);
    offset += page.raw;
    onPage([...out], page.total);
    if (page.raw === 0 || offset >= page.total) break;
  }
  return out;
}

/** A Spotify row as a list row, before its YouTube Music version is known. */
export function pendingTrack(track: SpotifyTrack, unavailable: 'matching' | 'missing' = 'matching'): Track {
  return {
    videoId: `spotify:${track.id}`,
    spotifyId: track.id,
    title: track.title,
    artists: track.artist ? track.artist.split(', ').map((name) => ({ name, id: null })) : [],
    album: track.album ? { name: track.album, id: null } : null,
    durationSec: track.durationMs > 0 ? Math.round(track.durationMs / 1000) : null,
    explicit: false,
    thumbnail: track.imageUrl,
    index: null,
    plays: null,
    unavailable,
  };
}

export function candidateOf(track: Track): MatchCandidate {
  return {
    title: track.title,
    artist: track.artists.map((a) => a.name).join(', '),
    durationSec: track.durationSec,
    album: track.album?.name ?? null,
    explicit: track.explicit,
  };
}

/** A found match is kept; a miss expires quickly so a transient error isn't "Not found" for long. */
const matched = new Map<string, { track: Track | null; until: number }>();
const matching = new Map<string, Promise<Track | null>>();
const MATCH_MISS_TTL_MS = 15_000;

/**
 * The YouTube Music song that is [track], or null if there is none:
 * the best candidate by title, artist, length and album, and failing that
 * the search's first hit (SpotifyImporter.matchTrack). Single-flight per
 * Spotify id: the same track in Search, a playlist and Home at once used
 * to run one YouTube search per surface.
 *
 * A search that errors or comes back empty is retried with the matcher's
 * other query shapes before the row is called missing, and a miss is only
 * cached briefly — caching it for the session turned one transient failure
 * into a permanently dead "Not found" row.
 */
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise.finally(() => {
      if (timer !== undefined) clearTimeout(timer);
    }),
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('match-timeout')), ms);
    }),
  ]);
}

// Global FIFO limiter across Search, Home, playlists, and album pages so
// matching never floods YouTube Music after several plays.
const MAX_MATCH_CONCURRENT = 3;
let matchActive = 0;
const matchQueue: (() => void)[] = [];
async function runLimitedMatch<T>(work: () => Promise<T>): Promise<T> {
  if (matchActive >= MAX_MATCH_CONCURRENT) {
    await new Promise<void>((resolve) => matchQueue.push(resolve));
  }
  matchActive++;
  try {
    return await work();
  } finally {
    matchActive--;
    matchQueue.shift()?.();
  }
}

export function matchToYouTube(track: SpotifyTrack): Promise<Track | null> {
  const hit = matched.get(track.id);
  if (hit && Date.now() < hit.until) return Promise.resolve(hit.track);
  const flying = matching.get(track.id);
  if (flying) return flying;
  const run = runLimitedMatch(async (): Promise<Track | null> => {
    const target = {
      title: track.title,
      artist: track.artist,
      durationSec: track.durationMs > 0 ? Math.round(track.durationMs / 1000) : null,
      album: track.album,
    };
    const shapes = [...new Set([[track.title, track.artist].filter((s) => s.trim()).join(' '), ...queries(target)])]
      .filter(Boolean)
      .slice(0, 2);
    let found: Track | null = null;
    let sawError = false;
    for (const query of shapes) {
      let candidates: Track[] | null = null;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          candidates = await withTimeout(searchSongs(query), 5_500);
          break;
        } catch {
          sawError = true;
          if (attempt === 0) await new Promise((resolve) => setTimeout(resolve, 250));
        }
      }
      if (!candidates?.length) continue;
      const scored = best(candidates.map((c) => ({ ...candidateOf(c), track: c })), target);
      found = scored?.track ?? candidates[0] ?? null;
      if (found) break;
    }
    // The matched song keeps its Spotify id, so the play-count mirror knows
    // which Spotify track this YouTube Music row is.
    const result = found
      ? {
          ...found,
          title: track.title || found.title,
          artists: found.artists.length
            ? found.artists
            : track.artist
              ? [{ id: null, name: track.artist }]
              : [],
          durationSec: track.durationMs > 0 ? Math.round(track.durationMs / 1000) : found.durationSec,
          album: track.album ? { id: found.album?.id ?? null, name: track.album } : found.album,
          video: false,
          spotifyId: track.id,
          thumbnail: found.thumbnail ?? track.imageUrl,
        }
      : null;
    // Never cache transient errors/timeouts as "Not found" for 15s.
    if (result || !sawError) {
      matched.set(track.id, { track: result, until: result ? Number.POSITIVE_INFINITY : Date.now() + MATCH_MISS_TTL_MS });
      if (matched.size > 500) matched.delete(matched.keys().next().value!);
    }
    return result;
  }).finally(() => matching.delete(track.id));
  matching.set(track.id, run);
  return run;
}

/** A found counterpart is kept; a miss only briefly, an error barely at all. */
const counterparts = new Map<string, { id: string | null; until: number }>();
const counterpartFlights = new Map<string, Promise<string | null>>();

/**
 * The Spotify track id that is [track], for the play-count mirror: a
 * YouTube/local row carries no Spotify id, so without this the mirror
 * stayed off for everything not started from a Spotify playlist (the
 * Android catalogue rows always carry the id). Same matcher as Canvas,
 * so a cover/remix never counts as the original. Cached per videoId, but
 * a miss expires (10 min) and a failure sooner (1 min): caching either
 * forever meant one 429 or one signed-out minute silently disabled the
 * mirror for that song for the whole session. Single-flight, so Canvas
 * and the mirror asking together run one Spotify search, not two.
 */
export function resolveSpotifyCounterpartId(track: {
  videoId: string;
  title: string;
  artist: string;
  durationSec: number | null;
}): Promise<string | null> {
  const hit = counterparts.get(track.videoId);
  if (hit && Date.now() < hit.until) return Promise.resolve(hit.id);
  const flying = counterpartFlights.get(track.videoId);
  if (flying) return flying;
  const run = (async (): Promise<string | null> => {
    let id: string | null = null;
    let failed = false;
    try {
      const hits = await bridge().call(
        'spotify.searchTracks',
        { query: `${track.title} ${track.artist}`.trim() },
        { timeoutMs: 20_000 },
      );
      const pick = best(
        hits.map((h) => ({
          title: h.title,
          artist: h.artist,
          durationSec: h.durationMs > 0 ? Math.round(h.durationMs / 1000) : null,
          album: h.album,
          id: h.id,
        })),
        {
          title: track.title,
          artist: track.artist,
          durationSec: track.durationSec != null && track.durationSec > 0 ? Math.round(track.durationSec) : null,
        },
      );
      id = pick?.id ?? null;
      // The mirror's first question is always "was a counterpart found?";
      // answer it in the log instead of leaving a silent no-start.
      console.info(
        id
          ? `wavr: spotify counterpart resolved for "${track.title}" — ${track.artist}: spotify:track:${id} (${hits.length} candidates)`
          : `wavr: spotify counterpart not found for "${track.title}" — ${track.artist} (${hits.length} candidates, none matched); mirror will not count this track`,
      );
    } catch (error) {
      failed = true;
      console.warn(
        `wavr: spotify counterpart search failed for "${track.title}" — ${track.artist}: ${error instanceof Error ? error.message : String(error)}; mirror will not count this track`,
      );
    }
    counterparts.set(track.videoId, {
      id,
      until: Date.now() + (id ? Number.POSITIVE_INFINITY : failed ? 60_000 : 10 * 60_000),
    });
    if (counterparts.size > 200) counterparts.delete(counterparts.keys().next().value!);
    return id;
  })().finally(() => counterpartFlights.delete(track.videoId));
  counterpartFlights.set(track.videoId, run);
  return run;
}

// ---- Canvas (SpotifyCanvas / DesktopSpotifyCanvas) ---------------------------------

const canvases = new Map<string, string>();

/**
 * The looping clip Spotify shows behind [track], or null. The Spotify
 * counterpart is the mirror's own lookup (same matcher, same cache), so a
 * cover or a remix never lends its canvas to the original and one track
 * costs one Spotify search however many features ask. Only a found clip
 * is cached here; a miss is governed by the counterpart cache's expiry.
 */
export async function fetchCanvas(track: { videoId: string; title: string; artist: string; durationSec: number }): Promise<string | null> {
  const cached = canvases.get(track.videoId);
  if (cached) return cached;
  const trackId = await resolveSpotifyCounterpartId(track);
  if (!trackId) return null;
  const url = (await bridge().call('spotify.canvas', { trackId }, { timeoutMs: 20_000 })).url;
  if (url) {
    canvases.set(track.videoId, url);
    if (canvases.size > 200) canvases.delete(canvases.keys().next().value!);
  }
  return url;
}
