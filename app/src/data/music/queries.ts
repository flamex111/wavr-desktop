import {
  infiniteQueryOptions,
  queryOptions,
  useInfiniteQuery,
  useMutation,
  useQuery,
  type InfiniteData,
} from '@tanstack/react-query';
import type { DetectedExtension } from '@wavr/shared/bridge';
import { extensionQueryKey, useExtension } from '@/extension/useExtension';
import { useYtAuth, ytAuthSnapshot } from '@/extension/useYtAuth';
import { queryClient } from '@/lib/queryClient';
import { isBusySearchError, rankSearchResults } from '@/data/searchRanking';
import { ytSearchGate, ytSuggestionsGate } from '@/data/searchGate';
import { fetchSpotifyCatalogTracks } from '@/data/spotify/api';
import {
  addToPlaylist,
  fetchAlbum,
  fetchArtist,
  fetchBrowse,
  fetchCategories,
  fetchExplore,
  fetchHome,
  fetchLibrary,
  fetchLibraryPlaylists,
  fetchLikeStatus,
  fetchPlaylist,
  fetchPlaylistOptions,
  fetchSearch,
  fetchSuggestions,
  setListSaved,
  setTrackLiked,
  setTrackDisliked,
  removeFromPlaylist,
  removeFromHistory,
  type LikeStatus,
  type Paged,
} from './api';
import { isLibrarySection, LIKED_MUSIC_PLAYLIST, type LibrarySection } from './library';
import type { AlbumPage, BrowseLink, BrowsePage, HeaderInfo, PlaylistPage, Shelf, Track } from './types';

// TanStack Query for every browse request (prompt §1: caching, dedupe,
// retries). YouTube requests need the extension, so every query waits for it;
// pages render their install prompt instead when it's missing.

const STALE = 10 * 60_000;

export const albumQuery = (id: string) =>
  queryOptions({ queryKey: ['music', 'album', id], queryFn: () => fetchAlbum(id), staleTime: STALE });
export const artistQuery = (id: string) =>
  queryOptions({ queryKey: ['music', 'artist', id], queryFn: () => fetchArtist(id), staleTime: STALE });
export const exploreQuery = () =>
  queryOptions({ queryKey: ['music', 'explore'], queryFn: fetchExplore, staleTime: STALE });
export const categoriesQuery = () =>
  queryOptions({ queryKey: ['music', 'categories'], queryFn: fetchCategories, staleTime: 60 * 60_000 });
export const searchQuery = (query: string) =>
  queryOptions({ queryKey: ['music', 'search', query], queryFn: () => fetchSearch(query), staleTime: STALE });
export const browseQuery = (link: BrowseLink) =>
  queryOptions({ queryKey: ['music', 'browse', link.browseId, link.params], queryFn: () => fetchBrowse(link), staleTime: STALE });

type HomePageParam = (() => Promise<Paged<Shelf[]>>) | null;
export const homeQuery = () =>
  infiniteQueryOptions({
    queryKey: ['music', 'home'],
    queryFn: ({ pageParam }: { pageParam: HomePageParam }) => (pageParam ? pageParam() : fetchHome()),
    initialPageParam: null as HomePageParam,
    getNextPageParam: (last) => last.next ?? undefined,
    staleTime: STALE,
  });

interface PlaylistChunk {
  header: PlaylistPage | null;
  tracks: Track[];
  next: (() => Promise<Paged<Track[]>>) | null;
}
type PlaylistPageParam = (() => Promise<Paged<Track[]>>) | null;
export const playlistQuery = (id: string) =>
  infiniteQueryOptions({
    queryKey: ['music', 'playlist', id],
    queryFn: async ({ pageParam }: { pageParam: PlaylistPageParam }): Promise<PlaylistChunk> => {
      if (pageParam) {
        const page = await pageParam();
        return { header: null, tracks: page.data, next: page.next };
      }
      const { page, more } = await fetchPlaylist(id);
      return { header: page, tracks: page.tracks, next: more };
    },
    initialPageParam: null as PlaylistPageParam,
    getNextPageParam: (last) => last.next ?? undefined,
    staleTime: STALE,
  });

/** True once the extension has answered; queries wait on it. */
export function useYouTubeReady(): { ready: boolean; missing: boolean } {
  const extension = useExtension();
  return {
    ready: extension.state === 'present' && extension.extension.info.capabilities.includes('yt'),
    missing: extension.state === 'missing',
  };
}

export function useAlbum(id: string) {
  const { ready } = useYouTubeReady();
  return useQuery({ ...albumQuery(id), enabled: ready });
}
export function useArtist(id: string) {
  const { ready } = useYouTubeReady();
  return useQuery({ ...artistQuery(id), enabled: ready });
}
/** An artist page only if it is already cached: never fetches (a picker's avatars). */
export function useCachedArtist(id: string) {
  return useQuery({ ...artistQuery(id), enabled: false });
}
export function useExplore() {
  const { ready } = useYouTubeReady();
  return useQuery({ ...exploreQuery(), enabled: ready });
}
export function useCategories() {
  const { ready } = useYouTubeReady();
  return useQuery({ ...categoriesQuery(), enabled: ready });
}
export function useSearch(query: string) {
  const { ready } = useYouTubeReady();
  // Previous results stay on screen while the narrower query runs
  // (keepPreviousData), the official song is re-ranked above sped/slowed/
  // karaoke/cover twins, and a busy/429 answer retries quietly twice with
  // backoff instead of showing raw. Other errors surface at once: the
  // default retry:2 re-ran a failed search three times and read as a hang.
  const key = query.trim();
  return useQuery({
    ...searchQuery(query),
    // Instant per letter, max 2 in flight, only the latest pending
    // (Spotishit gate): superseded prefixes never reach YouTube.
    queryFn: () => ytSearchGate.run(key, () => fetchSearch(query)),
    enabled: ready && key.length > 0,
    gcTime: 10 * 60_000,
    retry: (count, error) => isBusySearchError(error) && count < 2,
    retryDelay: (count) => Math.min(8_000, 3_000 * 2 ** count),
    placeholderData: (previous) => previous,
    select: (data) => {
      const rank = (items: typeof data.songs) =>
        rankSearchResults(items, key, (item) => ({
          title: item.title,
          artist: item.artists.map((a) => a.name).join(', '),
          extra: item.subtitle,
        }));
      return { ...data, top: rank(data.top), songs: rank(data.songs), videos: rank(data.videos) };
    },
  });
}

/** Warms a search before it is picked (recent-search rows, hover/focus). */
export function prefetchSearch(query: string): void {
  const key = query.trim();
  if (key) void queryClient.prefetchQuery({ ...searchQuery(key), retry: 0 });
}
export function useBrowse(link: BrowseLink) {
  const { ready } = useYouTubeReady();
  return useQuery({ ...browseQuery(link), enabled: ready });
}
export function useHome() {
  const { ready } = useYouTubeReady();
  return useInfiniteQuery({ ...homeQuery(), enabled: ready });
}
export function usePlaylist(id: string) {
  const { ready } = useYouTubeReady();
  return useInfiniteQuery({ ...playlistQuery(id), enabled: ready });
}

export function playlistCachedTracks(id: string): Track[] {
  const data = queryClient.getQueryData<InfiniteData<PlaylistChunk, PlaylistPageParam>>(playlistQuery(id).queryKey);
  return data ? data.pages.flatMap((page) => page.tracks) : [];
}

const playlistDrains = new Map<string, Promise<void>>();
const playlistKeepAlives = new Map<string, Set<() => boolean>>();
const playlistUpdateListeners = new Map<string, Set<(tracks: Track[]) => void>>();

/**
 * Drains remaining continuation pages of playlist [id] into React Query's cache
 * while at least one caller's [shouldContinue] stays true (or unconditionally if omitted).
 * Multiple concurrent callers coalesce onto the same loop and receive updates via [onUpdate].
 */
export async function drainPlaylist(
  id: string,
  { shouldContinue, onUpdate }: { shouldContinue?: () => boolean; onUpdate?: (tracks: Track[]) => void } = {},
): Promise<void> {
  if (!id) return;
  const keep = shouldContinue ?? (() => true);
  let keepers = playlistKeepAlives.get(id);
  if (!keepers) {
    keepers = new Set();
    playlistKeepAlives.set(id, keepers);
  }
  keepers.add(keep);

  let listeners = playlistUpdateListeners.get(id);
  if (!listeners) {
    listeners = new Set();
    playlistUpdateListeners.set(id, listeners);
  }
  if (onUpdate) listeners.add(onUpdate);

  let run = playlistDrains.get(id);
  if (!run) {
    run = (async () => {
      const key = playlistQuery(id).queryKey;
      try {
        while (keepers.size > 0 && [...keepers].some((fn) => fn())) {
          const data = queryClient.getQueryData<InfiniteData<PlaylistChunk, PlaylistPageParam>>(key);
          const last = data?.pages.at(-1);
          if (!last?.next) break;
          const nextPage = await last.next();
          if (![...keepers].some((fn) => fn())) break;
          queryClient.setQueryData<InfiniteData<PlaylistChunk, PlaylistPageParam>>(key, (old) => {
            if (!old) return old;
            if (old.pages.at(-1)?.next !== last.next) return old;
            return {
              pages: [...old.pages, { header: null, tracks: nextPage.data, next: nextPage.next }],
              pageParams: [...old.pageParams, last.next],
            };
          });
          const latest = playlistCachedTracks(id);
          for (const listener of [...(playlistUpdateListeners.get(id) ?? [])]) listener(latest);
        }
      } catch {
        // Ignore transient continuation failures; manual retry or next trigger can resume.
      } finally {
        playlistDrains.delete(id);
      }
    })();
    playlistDrains.set(id, run);
  }

  try {
    await run;
  } finally {
    keepers.delete(keep);
    if (keepers.size === 0) playlistKeepAlives.delete(id);
    if (onUpdate) {
      listeners.delete(onUpdate);
      if (listeners.size === 0) playlistUpdateListeners.delete(id);
    }
  }
}

/** Typeahead completions: instant per letter (no debounce), max 2 in
 *  flight with only the latest pending — the light suggestions endpoint
 *  is the YouTube-side equivalent of Spotishit's searchSuggestions. */
export function useSuggestions(input: string) {
  const { ready } = useYouTubeReady();
  const key = input.trim();
  return useQuery({
    queryKey: ['music', 'suggestions', key],
    queryFn: () => ytSuggestionsGate.run(key, () => fetchSuggestions(key)),
    enabled: ready && key.length > 0,
    staleTime: STALE,
    retry: 0,
    placeholderData: (previous) => previous,
  });
}

/** Warms the first query of a page, for links' hover/focus prefetch (prompt §3). */
export function prefetchPageData(pathname: string): void {
  const [, kind, id, subId] = pathname.split('/');
  // Spotify album/artist pages warm on hover/focus like the YouTube ones;
  // they need no YouTube capability, so this runs before that check.
  if (kind === 'spotify' && (id === 'album' || id === 'artist') && subId) {
    const decoded = decodeURIComponent(subId);
    void queryClient.prefetchQuery({
      queryKey: ['spotify', 'data', 'catalog', id, decoded],
      queryFn: () => fetchSpotifyCatalogTracks(id, decoded),
      staleTime: 30 * 60_000,
      retry: 0,
    });
    return;
  }
  const detected = queryClient.getQueryData<DetectedExtension | null>(extensionQueryKey);
  if (!detected?.info.capabilities.includes('yt')) return;
  if (!id) {
    if (kind === 'home') void queryClient.prefetchInfiniteQuery(homeQuery());
    if (kind === 'new') void queryClient.prefetchQuery(exploreQuery());
    return;
  }
  const decoded = decodeURIComponent(id);
  if (kind === 'album') void queryClient.prefetchQuery(albumQuery(decoded));
  else if (kind === 'artist') void queryClient.prefetchQuery(artistQuery(decoded));
  else if (kind === 'playlist') void queryClient.prefetchInfiniteQuery(playlistQuery(decoded));
  else if (kind === 'library' && isLibrarySection(decoded) && ytAuthSnapshot().signedIn) {
    void queryClient.prefetchInfiniteQuery(libraryQuery(decoded));
  }
}

// ---- Signed in (prompt §5.3) ------------------------------------------------------

/** True when YouTube requests are made as the user (the extension reports a chosen channel). */
export function useSignedIn(): boolean {
  const auth = useYtAuth();
  return auth.state === 'ready' && auth.auth.signedIn;
}

type LibraryPageParam = (() => Promise<Paged<BrowsePage>>) | null;
export const libraryQuery = (section: LibrarySection) =>
  infiniteQueryOptions({
    queryKey: ['music', 'library', section],
    queryFn: ({ pageParam }: { pageParam: LibraryPageParam }) => (pageParam ? pageParam() : fetchLibrary(section)),
    initialPageParam: null as LibraryPageParam,
    getNextPageParam: (last) => last.next ?? undefined,
    staleTime: 2 * 60_000,
  });

export function useLibrary(section: LibrarySection) {
  const signedIn = useSignedIn();
  return useInfiniteQuery({ ...libraryQuery(section), enabled: signedIn });
}

/** The sidebar's playlist list. */
export function useLibraryPlaylists() {
  const signedIn = useSignedIn();
  return useQuery({
    queryKey: ['music', 'library', 'sidebar-playlists'],
    queryFn: fetchLibraryPlaylists,
    enabled: signedIn,
    staleTime: 2 * 60_000,
  });
}

const likeKey = (videoId: string) => ['music', 'like', videoId] as const;

export function useLikeStatus(videoId: string | null) {
  const signedIn = useSignedIn();
  return useQuery({
    queryKey: likeKey(videoId ?? ''),
    queryFn: () => fetchLikeStatus(videoId!),
    enabled: signedIn && !!videoId,
    staleTime: 5 * 60_000,
  });
}

type LikeListener = (videoId: string, liked: boolean) => void;
const likeListeners = new Set<LikeListener>();

/** Hears every like or unlike made here (and its rollback), for wavr Connect to pass on. */
export function onLocalLike(listener: LikeListener): () => void {
  likeListeners.add(listener);
  return () => likeListeners.delete(listener);
}

function announceLike(videoId: string, liked: boolean) {
  for (const listener of likeListeners) listener(videoId, liked);
}

function refreshLikedLists() {
  void queryClient.invalidateQueries({ queryKey: ['music', 'library', 'songs'] });
  void queryClient.invalidateQueries({ queryKey: ['music', 'playlist', LIKED_MUSIC_PLAYLIST] });
  void queryClient.invalidateQueries({ queryKey: ['music', 'playlist', `VL${LIKED_MUSIC_PLAYLIST}`] });
}

/**
 * A like made on another device that already told YouTube: repaint the star
 * and the liked lists here without rating again.
 */
export function applyRemoteLike(videoId: string, liked: boolean) {
  queryClient.setQueryData<LikeStatus>(likeKey(videoId), liked ? 'LIKE' : 'INDIFFERENT');
  refreshLikedLists();
}

/** Like or unlike, shown at once and put back if YouTube refuses. */
export function useSetLiked() {
  return useMutation({
    mutationFn: ({ videoId, liked }: { videoId: string; liked: boolean }) => setTrackLiked(videoId, liked),
    onMutate: ({ videoId, liked }) => {
      const previous = queryClient.getQueryData<LikeStatus>(likeKey(videoId));
      queryClient.setQueryData<LikeStatus>(likeKey(videoId), liked ? 'LIKE' : 'INDIFFERENT');
      announceLike(videoId, liked);
      return { previous };
    },
    onError: (_error, { videoId }, context) => {
      queryClient.setQueryData(likeKey(videoId), context?.previous);
      announceLike(videoId, context?.previous === 'LIKE');
    },
    onSettled: refreshLikedLists,
  });
}

/** Dislike or take it back, shown at once and put back if YouTube refuses. */
export function useSetDisliked() {
  return useMutation({
    mutationFn: ({ videoId, disliked }: { videoId: string; disliked: boolean }) => setTrackDisliked(videoId, disliked),
    onMutate: ({ videoId, disliked }) => {
      const previous = queryClient.getQueryData<LikeStatus>(likeKey(videoId));
      queryClient.setQueryData<LikeStatus>(likeKey(videoId), disliked ? 'DISLIKE' : 'INDIFFERENT');
      return { previous };
    },
    onError: (_error, { videoId }, context) => queryClient.setQueryData(likeKey(videoId), context?.previous),
    onSettled: () => {
      // A disliked song leaves Liked Music if it was there.
      void queryClient.invalidateQueries({ queryKey: ['music', 'library', 'songs'] });
      void queryClient.invalidateQueries({ queryKey: ['music', 'playlist', LIKED_MUSIC_PLAYLIST] });
      void queryClient.invalidateQueries({ queryKey: ['music', 'playlist', `VL${LIKED_MUSIC_PLAYLIST}`] });
    },
  });
}

/** "Remove from this playlist": the playlist's pages are fetched again once YouTube has it. */
export function useRemoveFromPlaylist() {
  return useMutation({
    mutationFn: ({ playlistId, videoId, setVideoId }: { playlistId: string; videoId: string; setVideoId: string }) =>
      removeFromPlaylist(playlistId, videoId, setVideoId),
    onSettled: (_data, _error, { playlistId }) => {
      const bare = playlistId.replace(/^VL/, '');
      void queryClient.invalidateQueries({ queryKey: ['music', 'playlist', bare] });
      void queryClient.invalidateQueries({ queryKey: ['music', 'playlist', `VL${bare}`] });
    },
  });
}

/** "Remove from history": History is fetched again once YouTube has it. */
export function useRemoveFromHistory() {
  return useMutation({
    mutationFn: ({ token }: { token: string }) => removeFromHistory(token),
    onSettled: () => void queryClient.invalidateQueries({ queryKey: ['music', 'library'] }),
  });
}

/** Writes an album's or playlist's "in library" state into whichever cached page shows it. */
function markSaved(playlistId: string, saved: boolean) {
  const apply = <T extends { library: HeaderInfo['library'] }>(page: T | null | undefined): T | null | undefined =>
    page?.library?.playlistId === playlistId ? { ...page, library: { playlistId, saved } } : page;
  queryClient.setQueriesData<AlbumPage>({ queryKey: ['music', 'album'] }, (page) => apply(page) ?? undefined);
  queryClient.setQueriesData<InfiniteData<PlaylistChunk>>({ queryKey: ['music', 'playlist'] }, (data) =>
    data && { ...data, pages: data.pages.map((chunk) => ({ ...chunk, header: apply(chunk.header) ?? null })) },
  );
}

/** "Add to Library" on an album or playlist header. */
export function useSetListSaved() {
  return useMutation({
    mutationFn: ({ playlistId, saved }: { playlistId: string; saved: boolean }) => setListSaved(playlistId, saved),
    onMutate: ({ playlistId, saved }) => markSaved(playlistId, saved),
    onError: (_error, { playlistId, saved }) => markSaved(playlistId, !saved),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ['music', 'library'] });
    },
  });
}

export function usePlaylistOptions(videoId: string, enabled: boolean) {
  const signedIn = useSignedIn();
  return useQuery({
    queryKey: ['music', 'playlist-options', videoId],
    queryFn: () => fetchPlaylistOptions(videoId),
    enabled: signedIn && enabled,
    staleTime: 0,
  });
}

export function useAddToPlaylist() {
  return useMutation({
    mutationFn: ({ playlistId, videoId }: { playlistId: string; videoId: string | string[] }) =>
      addToPlaylist(playlistId, videoId),
    onSettled: (_data, _error, { playlistId }) => {
      void queryClient.invalidateQueries({ queryKey: ['music', 'playlist', playlistId] });
      void queryClient.invalidateQueries({ queryKey: ['music', 'playlist', `VL${playlistId.replace(/^VL/, '')}`] });
    },
  });
}
