import type { DetectedExtension } from '@wavr/shared/bridge';
import { useEffect, useRef } from 'react';
import {
  addToPlaylist,
  fetchLastPlayedFromYouTube,
  fetchLikeStatus,
  fetchPlaylistOptions,
  type LikeStatus,
  setTrackLiked,
} from '@/data/music/api';
import { LIKED_MUSIC_PLAYLIST } from '@/data/music/library';
import type { Track } from '@/data/music/types';
import { desktop, type SavedPlayback } from '@/desktop';
import { extensionQueryKey } from '@/extension/useExtension';
import { useYtAuth, ytAuthSnapshot } from '@/extension/useYtAuth';
import { artistCredits } from '@/lib/artistCredits';
import { displayWords, endMs as lyricEndMs, type LyricLine } from '@/lyrics/model';
import { lookupLyrics, type LyricsResult } from '@/lyrics/repository';
import { adjustedLyricsPositionMs, useLyricsSettings } from '@/lyrics/settings';
import { queryClient } from '@/lib/queryClient';
import type { QueueSource } from '@/playback/queue/timeline';
import { trackLog } from '@/playback/trackLog';
import { artistPageFor, resolveAlbumHref } from '@/shell/nowPlayingLinks';
import {
  getAudio,
  getAudioOutputDelaySec,
  getPlayhead,
  isApplyingPrefetch,
  onUserSeek,
  prefetchRestoredTrack,
  restoreLastPlayback,
  usePlayer,
} from '@/state/player';
import { toast } from '@/state/toast';
import { useUi } from '@/state/ui';

const SAVE_INTERVAL_MS = 5_000;
const RESYNC_MIN_INTERVAL_MS = 5_000;
const MAX_RECENT_LOCAL_IDS = 12;
const RECENT_SOURCE: QueueSource = { title: 'Recently Played', type: 'other' };

function appendRecentIds(current: readonly string[], ids: readonly (string | undefined)[]): string[] {
  const next: string[] = [];
  for (const id of ids) {
    if (id && !next.includes(id)) next.push(id);
  }
  for (const id of current) {
    if (id && !next.includes(id)) next.push(id);
    if (next.length >= MAX_RECENT_LOCAL_IDS) break;
  }
  return next.slice(0, MAX_RECENT_LOCAL_IDS);
}

export interface ResumeChoice {
  track: Track;
  positionSec: number;
  source?: QueueSource | null;
  lastYtVideoId?: string | null;
}

/**
 * Chooses the track to display on the miniplayer when signed in to YouTube:
 * - Keeps local config/playback.json + position when it matches YouTube's latest track
 *   or when YouTube history is still pointing to the older track already seen before
 *   the local track was played on this device.
 * - Uses YouTube's latest played track when another device played something newer
 *   (or no matching local track exists).
 * - Falls back to local config/playback.json if YouTube history has no track.
 */
export function chooseSignedInResume(
  ytTrack: Track | null,
  localSaved: SavedPlayback | null,
  activeAccountId: string | null,
): ResumeChoice | null {
  const localMatchesAccount =
    localSaved !== null && (localSaved.accountId === activeAccountId || localSaved.accountId === null);

  if (ytTrack) {
    if (localMatchesAccount) {
      const sameTrackAsYt =
        localSaved.track.videoId === ytTrack.videoId ||
        Boolean(localSaved.aliasVideoIds?.includes(ytTrack.videoId));
      if (sameTrackAsYt) {
        return {
          track:
            localSaved.track.videoId === ytTrack.videoId
              ? {
                  ...ytTrack,
                  durationSec: ytTrack.durationSec ?? localSaved.track.durationSec,
                  thumbnail: ytTrack.thumbnail ?? localSaved.track.thumbnail,
                }
              : localSaved.track,
          positionSec: localSaved.positionSec,
          source: localSaved.source,
          lastYtVideoId: ytTrack.videoId,
        };
      }
      const ytSeenLocallyBefore =
        (localSaved.lastYtVideoId && localSaved.lastYtVideoId === ytTrack.videoId) ||
        Boolean(localSaved.recentVideoIds?.includes(ytTrack.videoId));
      if (ytSeenLocallyBefore) {
        return {
          track: localSaved.track,
          positionSec: localSaved.positionSec,
          source: localSaved.source,
          lastYtVideoId: ytTrack.videoId,
        };
      }
    }
    return {
      track: ytTrack,
      positionSec: 0,
      source: RECENT_SOURCE,
      lastYtVideoId: ytTrack.videoId,
    };
  }

  if (localMatchesAccount) {
    return {
      track: localSaved.track,
      positionSec: localSaved.positionSec,
      source: localSaved.source,
      lastYtVideoId: localSaved.lastYtVideoId ?? null,
    };
  }

  return null;
}

function trackFromNowPlaying(): Track | null {
  const { queue, index, nowPlaying } = usePlayer.getState();
  if (!nowPlaying) return null;
  const entry = queue[index];
  const baseTrack = entry?.track.videoId === nowPlaying.videoId ? entry.track : null;
  if (baseTrack) {
    return {
      ...baseTrack,
      title: baseTrack.title || nowPlaying.title,
      thumbnail: baseTrack.thumbnail ?? nowPlaying.artworkUrl,
      durationSec: baseTrack.durationSec ?? (nowPlaying.durationSec > 0 ? nowPlaying.durationSec : null),
    };
  }
  return {
    videoId: nowPlaying.videoId,
    title: nowPlaying.title,
    artists: nowPlaying.artist ? [{ name: nowPlaying.artist, id: null }] : [],
    album: null,
    durationSec: nowPlaying.durationSec > 0 ? nowPlaying.durationSec : null,
    explicit: false,
    thumbnail: nowPlaying.artworkUrl,
    index: null,
    plays: null,
  };
}

function capturePlaybackSnapshot(
  lastYtHead: { accountId: string | null; videoId: string } | null,
  previousSaved: SavedPlayback | null,
  authSettled: boolean,
  recentLocalIds: readonly string[],
): SavedPlayback | null {
  const { queue, index, nowPlaying } = usePlayer.getState();
  const track = trackFromNowPlaying();
  if (!nowPlaying || !track) return null;
  const entry = queue[index];
  const playhead = getPlayhead();
  const positionSec = playhead ? Math.max(0, playhead.sec) : 0;
  const durationSec = nowPlaying.durationSec > 0 ? nowPlaying.durationSec : (track.durationSec ?? 0);
  const auth = ytAuthSnapshot();
  // Avoid poisoning a signed-in snapshot with 'anonymous' while startup auth check is still running.
  const accountId = !authSettled
    ? (previousSaved?.accountId ?? null)
    : auth.signedIn && auth.active
      ? auth.active.id
      : 'anonymous';
  const matchesAccount = (savedId: string | null) => accountId === null || savedId === accountId || savedId === null;
  const lastYtVideoId =
    lastYtHead && matchesAccount(lastYtHead.accountId)
      ? lastYtHead.videoId
      : previousSaved?.lastYtVideoId && matchesAccount(previousSaved.accountId)
        ? previousSaved.lastYtVideoId
        : null;
  const rawAliases =
    nowPlaying.aliasVideoIds ??
    entry?.aliasVideoIds ??
    (previousSaved?.track.videoId === track.videoId ? previousSaved.aliasVideoIds : undefined);
  const aliasVideoIds = rawAliases?.length ? rawAliases : undefined;
  const ownIds = new Set([track.videoId, ...(aliasVideoIds ?? [])]);
  const recentVideoIds = recentLocalIds.filter((id) => id && !ownIds.has(id)).slice(0, MAX_RECENT_LOCAL_IDS);
  return {
    accountId,
    track,
    ...(aliasVideoIds && { aliasVideoIds }),
    ...(recentVideoIds.length > 0 && { recentVideoIds }),
    positionSec,
    durationSec,
    source: entry?.source ?? null,
    lastYtVideoId,
    savedAt: Date.now(),
  };
}

/**
 * The Spotify track URI for what is playing, when it is known: the row's
 * Spotify id (a Spotify playlist row matched to YouTube Music keeps it,
 * data/spotify/api.ts), or a pending Spotify row's `spotify:<id>` videoId.
 * A plain YouTube/local row has none here; the caller resolves its
 * Spotify counterpart (data/spotify/api.ts) before reporting it.
 */
export function spotifyMirrorUri(
  nowPlaying: { videoId: string; spotifyId?: string | null; aliasVideoIds?: string[] } | null,
  entryTrack?: { spotifyId?: string | null } | null,
): string | null {
  const id = nowPlaying?.spotifyId ?? entryTrack?.spotifyId ?? null;
  if (id && /^[A-Za-z0-9]{22}$/.test(id)) return `spotify:track:${id}`;
  for (const videoId of [nowPlaying?.videoId, ...(nowPlaying?.aliasVideoIds ?? [])]) {
    const pending = videoId ? /^spotify:([A-Za-z0-9]{22})$/.exec(videoId) : null;
    if (pending) return `spotify:track:${pending[1]}`;
  }
  return null;
}

export interface MiniLyricWord {
  text: string;
  startMs: number;
  endMs: number;
}

export interface MiniLyricState {
  lyricLine: string | null;
  lyricNext: string | null;
  /** Upcoming sung lines after the next, for Apple-style progressive blur outside. */
  lyricUpcoming: string[];
  /** The current line's words with timings, for word-by-word highlighting in the mini player. */
  lyricWords: MiniLyricWord[] | null;
  /** Where the song was when this state was taken; the mini window runs its own clock from here. */
  lyricPositionMs: number | null;
  lyricPlaying: boolean;
}

const NO_MINI_LYRICS: MiniLyricState = {
  lyricLine: null,
  lyricNext: null,
  lyricUpcoming: [],
  lyricWords: null,
  lyricPositionMs: null,
  lyricPlaying: false,
};

/**
 * The synced line being sung at [positionMs], its words, and the next sung
 * line. An instrumental gap clears the line instead of leaving the previous
 * sentence up, and a line whose singing ended well before the next one
 * clears too. The answering vocal rides along with the lead.
 */
export function currentLyricLines(
  lines: readonly LyricLine[] | null | undefined,
  positionMs: number,
  playing = true,
): MiniLyricState {
  if (!lines?.length) return NO_MINI_LYRICS;
  let current: LyricLine | null = null;
  let next: LyricLine | null = null;
  let boundaryMs: number | null = null;
  let inGap = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.timeMs > positionMs) {
      boundaryMs = line.timeMs;
      if (line.text.trim()) next = line;
      else {
        // The next sung line after this gap is the "next" to preview.
        next = lines.slice(i + 1).find((l) => l.text.trim()) ?? null;
      }
      break;
    }
    if (line.text.trim()) {
      current = line;
      inGap = false;
    } else {
      inGap = true;
    }
  }
  const lyricNext = next ? [next.text.trim(), next.background?.text.trim()].filter(Boolean).join(' ') : null;
  const lyricUpcoming = next
    ? lines
        .slice(lines.indexOf(next) + 1)
        .filter((l) => l.text.trim())
        .slice(0, 2)
        .map((l) => [l.text.trim(), l.background?.text.trim()].filter(Boolean).join(' '))
    : [];
  if (!current || inGap) {
    return { lyricLine: null, lyricNext, lyricUpcoming, lyricWords: null, lyricPositionMs: positionMs, lyricPlaying: playing };
  }
  const nextMs = next?.timeMs ?? null;
  const endedMs = lyricEndMs(current);
  const knownEnd = current.words.length > 0 || current.sungUntilMs !== null;
  if (knownEnd && positionMs > endedMs + 900 && (nextMs === null || nextMs - positionMs > 1500)) {
    return { lyricLine: null, lyricNext, lyricUpcoming, lyricWords: null, lyricPositionMs: positionMs, lyricPlaying: playing };
  }
  const words = [
    ...displayWords(current, boundaryMs ?? nextMs),
    ...(current.background ? displayWords(current.background, boundaryMs ?? nextMs) : []),
  ]
    .sort((a, b) => a.startMs - b.startMs)
    .map((w) => ({ text: w.text, startMs: w.startMs, endMs: Math.max(w.startMs, w.endMs) }));
  return {
    lyricLine: [current.text.trim(), current.background?.text.trim()].filter(Boolean).join(' '),
    lyricNext,
    lyricUpcoming,
    lyricWords: words.length ? words : null,
    lyricPositionMs: positionMs,
    lyricPlaying: playing,
  };
}

/**
 * Desktop-only track sync & persistence:
 * 1. Immediately shows the last song from config/playback.json on the miniplayer
 *    so startup never waits on the network.
 * 2. Saves the playing/paused track to config/playback.json during playback and
 *    before close.
 * 3. When signed in, fetches the latest track from YouTube Music history on
 *    launch and when returning from tray/background, updating the miniplayer
 *    and config/playback.json if a newer track was played on another device.
 */
export function useDesktopPlaybackSync(onNavigate?: (to: string) => void): void {
  const authStatus = useYtAuth();
  const authReady = authStatus.state !== 'checking';
  const signedIn = authStatus.state === 'ready' && authStatus.auth.signedIn;
  const activeId = signedIn ? (authStatus.auth.active?.id ?? null) : null;
  const syncSong = usePlayer((s) => s.syncSong);

  const authReadyRef = useRef(authReady);
  authReadyRef.current = authReady;
  const onNavigateRef = useRef(onNavigate);
  onNavigateRef.current = onNavigate;
  const syncedKeyRef = useRef<string | null>(null);
  const restoredVideoRef = useRef<string | null>(null);
  const restoringRef = useRef(false);
  const lastYtVideoRef = useRef<{ accountId: string | null; videoId: string } | null>(null);
  const lastYtSyncAtRef = useRef<number>(0);
  const userInteractedRef = useRef(false);
  const localSavedRef = useRef<SavedPlayback | null>(null);
  const recentLocalIdsRef = useRef<string[]>([]);

  const applyRestore = (choice: ResumeChoice, replace: boolean): boolean => {
    const previousRestored = restoredVideoRef.current;
    restoredVideoRef.current = choice.track.videoId;
    restoringRef.current = true;
    try {
      if (!restoreLastPlayback({ ...choice, replace })) {
        restoredVideoRef.current = previousRestored;
        return false;
      }
      return true;
    } finally {
      restoringRef.current = false;
    }
  };

  // Immediate local restore + playback persistence (runs at mount without waiting for auth/network).
  useEffect(() => {
    const playbackApi = desktop?.playback;
    if (!playbackApi) return;

    let cancelled = false;
    void playbackApi
      .get()
      .then((localSaved) => {
        if (localSaved && !localSavedRef.current) localSavedRef.current = localSaved;
        if (localSaved?.lastYtVideoId && !lastYtVideoRef.current) {
          lastYtVideoRef.current = { accountId: localSaved.accountId, videoId: localSaved.lastYtVideoId };
        }
        if (localSaved?.recentVideoIds?.length && recentLocalIdsRef.current.length === 0) {
          recentLocalIdsRef.current = localSaved.recentVideoIds.slice(0, MAX_RECENT_LOCAL_IDS);
        }
        if (cancelled || !localSaved || userInteractedRef.current || usePlayer.getState().nowPlaying !== null) return;
        if (
          applyRestore(
            {
              track: localSaved.track,
              positionSec: localSaved.positionSec,
              source: localSaved.source,
            },
            false,
          )
        ) {
          void prefetchRestoredTrack();
        }
      })
      .catch(() => {});

    const push = () => {
      if (!userInteractedRef.current) return;
      const snapshot = capturePlaybackSnapshot(
        lastYtVideoRef.current,
        localSavedRef.current,
        authReadyRef.current,
        recentLocalIdsRef.current,
      );
      if (snapshot) {
        localSavedRef.current = snapshot;
        void playbackApi.set(snapshot);
      }
    };
    const saveNow = () => {
      if (!userInteractedRef.current) return;
      const snapshot = capturePlaybackSnapshot(
        lastYtVideoRef.current,
        localSavedRef.current,
        authReadyRef.current,
        recentLocalIdsRef.current,
      );
      if (snapshot) {
        localSavedRef.current = snapshot;
        playbackApi.saveNow(snapshot);
      }
    };

    let boundAudio: HTMLAudioElement | null = null;
    const bindAudioSeek = () => {
      const audio = getAudio();
      if (audio === boundAudio) return;
      boundAudio?.removeEventListener('seeked', push);
      boundAudio = audio;
      boundAudio?.addEventListener('seeked', push);
    };
    bindAudioSeek();

    const unsub = usePlayer.subscribe((state, prev) => {
      bindAudioSeek();
      if (isApplyingPrefetch()) {
        if (state.nowPlaying && !userInteractedRef.current) restoredVideoRef.current = state.nowPlaying.videoId;
        return;
      }
      if (restoringRef.current) return;
      if (
        prev.nowPlaying &&
        state.nowPlaying?.videoId !== prev.nowPlaying.videoId &&
        (userInteractedRef.current || state.status === 'playing' || state.status === 'loading')
      ) {
        recentLocalIdsRef.current = appendRecentIds(recentLocalIdsRef.current, [
          prev.nowPlaying.videoId,
          ...(prev.nowPlaying.aliasVideoIds ?? []),
        ]);
      }
      if (
        state.status === 'playing' ||
        state.status === 'loading' ||
        state.deck !== prev.deck ||
        (state.nowPlaying && state.nowPlaying.videoId !== restoredVideoRef.current)
      ) {
        userInteractedRef.current = true;
      }
      if (
        state.nowPlaying?.videoId !== prev.nowPlaying?.videoId ||
        state.status !== prev.status ||
        state.deck !== prev.deck
      ) {
        push();
      }
    });

    const unsubSeek = onUserSeek(() => {
      userInteractedRef.current = true;
      push();
    });

    const timer = setInterval(() => {
      if (usePlayer.getState().status === 'playing') push();
    }, SAVE_INTERVAL_MS);

    const onHide = () => {
      if (document.visibilityState === 'hidden') saveNow();
    };
    window.addEventListener('beforeunload', saveNow);
    window.addEventListener('pagehide', saveNow);
    document.addEventListener('visibilitychange', onHide);

    // If local/synced restore landed before the extension ping settled, pre-fetch as soon as it becomes ready.
    const unsubQuery = queryClient.getQueryCache().subscribe((event) => {
      if (cancelled || userInteractedRef.current) return;
      if (event?.query.queryKey[0] !== extensionQueryKey[0]) return;
      const detected = queryClient.getQueryData<DetectedExtension | null>(extensionQueryKey);
      if (!detected?.info.capabilities.includes('yt')) return;
      const { nowPlaying, status } = usePlayer.getState();
      if (nowPlaying && status === 'paused') void prefetchRestoredTrack();
    });

    return () => {
      cancelled = true;
      saveNow();
      unsub();
      unsubSeek();
      unsubQuery();
      boundAudio?.removeEventListener('seeked', push);
      clearInterval(timer);
      window.removeEventListener('beforeunload', saveNow);
      window.removeEventListener('pagehide', saveNow);
      document.removeEventListener('visibilitychange', onHide);
    };
  }, []);

  // Windows taskbar thumbnail preview controls (Shuffle / Previous / Play-Pause / Next / Repeat).
  useEffect(() => {
    const playbackApi = desktop?.playback;
    if (!playbackApi?.updateThumbar || !playbackApi?.onThumbarAction) return;

    const pushThumbar = () => {
      const s = usePlayer.getState();
      playbackApi.updateThumbar?.({
        hasTrack: s.nowPlaying !== null,
        playing: s.status === 'playing' || s.status === 'buffering',
        hasNext: s.index + 1 < s.queue.length || s.repeat !== 'off' || (s.autoplay && s.index >= 0),
        shuffle: s.shuffle,
        repeat: s.repeat,
      });
    };

    pushThumbar();
    const unsubPlayer = usePlayer.subscribe((s, prev) => {
      if (
        (s.nowPlaying !== null) !== (prev.nowPlaying !== null) ||
        s.status !== prev.status ||
        s.index !== prev.index ||
        s.queue.length !== prev.queue.length ||
        s.repeat !== prev.repeat ||
        s.shuffle !== prev.shuffle ||
        s.autoplay !== prev.autoplay
      ) {
        pushThumbar();
      }
    });

    const unsubAction = playbackApi.onThumbarAction((action) => {
      const { toggleShuffle, previous, togglePlay, next, cycleRepeat } = usePlayer.getState();
      if (action === 'toggleShuffle') toggleShuffle();
      else if (action === 'previous') previous();
      else if (action === 'togglePlay') togglePlay();
      else if (action === 'next') next();
      else if (action === 'cycleRepeat') cycleRepeat();
    });

    return () => {
      unsubPlayer();
      unsubAction();
    };
  }, []);

  // System tray context menu playback state & controls.
  useEffect(() => {
    const playbackApi = desktop?.playback;
    if (!playbackApi?.updateTray || !playbackApi?.onTrayAction) return;

    const likeKey = (videoId: string) => ['music', 'like', videoId] as const;
    let fetchedLikeFor: string | null = null;

    // Floating lyrics section (mini player part 2): the synced line being
    // sung, pushed whenever it changes. Lines come from the lyrics panel's
    // query cache when it has them; while the window is minimized/hidden
    // (when the mini player is up) a miss is looked up directly, through
    // the same repository cache the panel uses.
    let lyricsFor: string | null = null;
    let lyricsResult: LyricsResult | null = null;
    let lyricsLoadingFor: string | null = null;
    const ensureLyrics = () => {
      const s = usePlayer.getState();
      const videoId = s.nowPlaying?.videoId ?? null;
      if (!videoId || !s.nowPlaying?.title) {
        lyricsFor = null;
        lyricsResult = null;
        return;
      }
      // Keep the best answer seen for this track: a line-timed result held
      // here must not block the panel's word-timed one (or a retry after a
      // miss) for the rest of the song.
      const heldScore = lyricsFor === videoId ? (lyricsResult?.timingScore ?? -1) : -1;
      let best: LyricsResult | null = null;
      for (const [, data] of queryClient.getQueriesData<LyricsResult | null>({
        queryKey: ['lyrics', videoId],
      })) {
        if (data && (data.timingScore ?? 0) > (best?.timingScore ?? -1)) best = data;
      }
      if (best && (best.timingScore ?? 0) > heldScore) {
        lyricsFor = videoId;
        lyricsResult = best;
        return;
      }
      if (lyricsFor === videoId && lyricsResult?.strongWordSync) return;
      if (lyricsFor === videoId && lyricsResult) return;
      if (lyricsLoadingFor === videoId) return;
      lyricsLoadingFor = videoId;
      const entry = s.queue[s.index];
      void lookupLyrics({
        videoId,
        title: s.nowPlaying.title,
        artist: s.nowPlaying.artist ?? '',
        durationMs: Math.round((entry?.track.durationSec || s.nowPlaying.durationSec || 0) * 1000),
        album: entry?.track.album?.name ?? null,
      })
        .then((result) => {
          if (usePlayer.getState().nowPlaying?.videoId !== videoId) return;
          lyricsFor = videoId;
          lyricsResult = result;
          pushTray();
        })
        .catch(() => undefined)
        .finally(() => {
          if (lyricsLoadingFor === videoId) lyricsLoadingFor = null;
        });
    };
    const lyricLinesNow = (): MiniLyricState => {
      ensureLyrics();
      if (!lyricsResult?.synced) return NO_MINI_LYRICS;
      const playhead = getPlayhead();
      // The same audible position the lyrics panel uses: output latency
      // (Bluetooth/mixer) subtracted, then the user's lyric offset. The
      // mini player used the raw playhead, so it ran ahead of the sound.
      const audibleSec = Math.max(0, (playhead?.sec ?? 0) - getAudioOutputDelaySec());
      const positionMs = adjustedLyricsPositionMs(
        Math.round(audibleSec * 1000),
        useLyricsSettings.getState().offsetMs,
      );
      const status = usePlayer.getState().status;
      const playing = !(playhead?.paused ?? true) && (status === 'playing' || status === 'buffering');
      return currentLyricLines(lyricsResult.lines, positionMs, playing);
    };

    const pushTray = () => {
      const s = usePlayer.getState();
      const videoId = s.nowPlaying?.videoId ?? null;
      const canRate = Boolean(signedIn && videoId && !videoId.startsWith('src:'));
      const likeData = canRate && videoId ? queryClient.getQueryData<LikeStatus>(likeKey(videoId)) : undefined;
      if (canRate && videoId && likeData === undefined && fetchedLikeFor !== videoId) {
        fetchedLikeFor = videoId;
        void queryClient
          .fetchQuery({
            queryKey: likeKey(videoId),
            queryFn: () => fetchLikeStatus(videoId),
            staleTime: 5 * 60_000,
          })
          .catch(() => undefined);
      }
      const canRadio = Boolean(videoId && !videoId.startsWith('src:'));
      const radioActive = Boolean(
        canRadio && (s.radioActive || s.queue[s.index]?.source?.type === 'radio'),
      );
      const playhead = getPlayhead();
      const durationSec = s.nowPlaying?.durationSec ?? 0;
      const positionMs = s.nowPlaying && playhead ? Math.round(Math.max(0, playhead.sec) * 1000) : null;
      const durationMs = durationSec > 0 ? Math.round(durationSec * 1000) : null;
      playbackApi.updateTray?.({
        hasTrack: s.nowPlaying !== null,
        playing: s.status === 'playing' || s.status === 'buffering',
        hasNext: s.index + 1 < s.queue.length || s.repeat !== 'off' || (s.autoplay && s.index >= 0),
        shuffle: s.shuffle,
        repeat: s.repeat,
        muted: s.muted,
        canRate,
        canRadio,
        radioActive,
        liked: likeData === 'LIKE',
        title: s.nowPlaying?.title ?? null,
        artist: s.nowPlaying?.artist ?? null,
        artworkUrl: s.nowPlaying?.artworkUrl ?? null,
        ...lyricLinesNow(),
        positionMs,
        durationMs,
        lyricSentAt: Date.now(),
        miniArtTransition: useUi.getState().miniArtTransition,
        lyricShadow: useLyricsSettings.getState().overlayShadow,
        lyricStyle: useLyricsSettings.getState().lyricStyle,
        lyricScale: useLyricsSettings.getState().lyricScale,
        lyricColorMode: useLyricsSettings.getState().lyricColorMode,
        lyricCustomColor: useLyricsSettings.getState().lyricCustomColor,
        lyricPosition: useLyricsSettings.getState().lyricPosition,
        ambientEnabled: useLyricsSettings.getState().ambientEnabled,
        ambientIntensity: useLyricsSettings.getState().ambientIntensity,
      });
    };

    pushTray();
    const unsubPlayer = usePlayer.subscribe((s, prev) => {
      if (
        s.nowPlaying?.videoId !== prev.nowPlaying?.videoId ||
        s.nowPlaying?.title !== prev.nowPlaying?.title ||
        s.nowPlaying?.artist !== prev.nowPlaying?.artist ||
        s.nowPlaying?.artworkUrl !== prev.nowPlaying?.artworkUrl ||
        s.status !== prev.status ||
        s.index !== prev.index ||
        s.queue.length !== prev.queue.length ||
        s.repeat !== prev.repeat ||
        s.shuffle !== prev.shuffle ||
        s.autoplay !== prev.autoplay ||
        s.muted !== prev.muted ||
        s.radioActive !== prev.radioActive
      ) {
        pushTray();
      }
    });

    const unsubCache = queryClient.getQueryCache().subscribe((event) => {
      if (event.type !== 'updated') return;
      if (event.action.type !== 'success' && event.action.type !== 'setState') return;
      const key = event.query.queryKey;
      const currentVideoId = usePlayer.getState().nowPlaying?.videoId;
      if (currentVideoId && key[0] === 'music' && key[1] === 'like' && key[2] === currentVideoId) {
        pushTray();
      }
    });

    const unsubAction = playbackApi.onTrayAction((action) => {
      const { togglePlay, previous, next, toggleShuffle, cycleRepeat, setRepeat, toggleMute, nowPlaying } =
        usePlayer.getState();
      if (action === 'togglePlay') togglePlay();
      else if (action === 'previous') previous();
      else if (action === 'next') next();
      else if (action === 'toggleShuffle') toggleShuffle();
      else if (action === 'cycleRepeat') cycleRepeat();
      else if (action === 'repeatOff') setRepeat('off');
      else if (action === 'repeatAll') setRepeat('all');
      else if (action === 'repeatOne') setRepeat('one');
      else if (action === 'toggleMute') toggleMute();
      else if (action === 'toggleLike') {
        const videoId = nowPlaying?.videoId;
        if (!signedIn || !videoId || videoId.startsWith('src:')) return;
        const previousLike = queryClient.getQueryData<LikeStatus>(likeKey(videoId));
        const nextLiked = previousLike !== 'LIKE';
        queryClient.setQueryData<LikeStatus>(likeKey(videoId), nextLiked ? 'LIKE' : 'INDIFFERENT');
        void setTrackLiked(videoId, nextLiked)
          .catch(() => {
            queryClient.setQueryData(likeKey(videoId), previousLike);
          })
          .finally(() => {
            void queryClient.invalidateQueries({ queryKey: ['music', 'library', 'songs'] });
            void queryClient.invalidateQueries({ queryKey: ['music', 'playlist', LIKED_MUSIC_PLAYLIST] });
            void queryClient.invalidateQueries({ queryKey: ['music', 'playlist', `VL${LIKED_MUSIC_PLAYLIST}`] });
          });
      } else if (action === 'startRadio') {
        const player = usePlayer.getState();
        const track = trackFromNowPlaying();
        if (!track || track.videoId.startsWith('src:')) return;
        const radioOn = player.radioActive || player.queue[player.index]?.source?.type === 'radio';
        if (radioOn) {
          player.stopRadio();
          return;
        }
        void player.startRadio(track).catch(() => {
          toast('Couldn’t start a radio for this song');
        });
      } else if (action === 'openArtist') {
        const state = usePlayer.getState();
        const videoId = state.nowPlaying?.videoId;
        if (!videoId) return;
        const entry = state.queue[state.index];
        const activeTrack = entry && entry.track.videoId === videoId ? entry.track : null;
        const credit =
          activeTrack?.artists[0] ??
          (state.nowPlaying?.artist
            ? (artistCredits(state.nowPlaying.artist, [])[0] ?? { name: state.nowPlaying.artist, id: null })
            : null);
        if (!credit) return;
        void artistPageFor(videoId, credit)
          .then((href) => {
            if (usePlayer.getState().nowPlaying?.videoId !== videoId) return;
            useUi.getState().setFullScreen(false);
            onNavigateRef.current?.(href);
          })
          .catch(() => {});
      } else if (action === 'openSong') {
        const state = usePlayer.getState();
        const videoId = state.nowPlaying?.videoId;
        if (!videoId) return;
        const entry = state.queue[state.index];
        const activeTrack = entry && entry.track.videoId === videoId ? entry.track : null;
        void resolveAlbumHref(videoId, activeTrack?.album ?? null)
          .then((href) => {
            if (usePlayer.getState().nowPlaying?.videoId !== videoId) return;
            if (href) {
              useUi.getState().setFullScreen(false);
              onNavigateRef.current?.(href);
            } else {
              useUi.getState().setFullScreen(true);
            }
          })
          .catch(() => {
            if (usePlayer.getState().nowPlaying?.videoId === videoId) {
              useUi.getState().setFullScreen(true);
            }
          });
      }
    });

    const unsubSeek = playbackApi.onTraySeek?.((fraction) => {
      const s = usePlayer.getState();
      const durationSec = s.nowPlaying?.durationSec ?? 0;
      if (!s.nowPlaying || durationSec <= 0 || !Number.isFinite(fraction)) return;
      const clamped = Math.min(1, Math.max(0, fraction));
      s.seek(clamped * durationSec);
      pushTray();
    });

    const unsubRpc = playbackApi.onTrayRpc?.(async (request) => {
      const videoId = usePlayer.getState().nowPlaying?.videoId;
      if (!signedIn || !videoId || videoId.startsWith('src:')) {
        playbackApi.sendTrayRpcResult?.({
          id: request.id,
          ok: false,
          playlists: [],
          error: !signedIn ? 'Sign in to add to playlists' : 'No track selected',
        });
        return;
      }

      if (request.type === 'getPlaylists') {
        try {
          const playlists = await fetchPlaylistOptions(videoId);
          playbackApi.sendTrayRpcResult?.({ id: request.id, ok: true, playlists });
        } catch {
          playbackApi.sendTrayRpcResult?.({
            id: request.id,
            ok: false,
            playlists: [],
            error: 'Couldn’t load your playlists',
          });
        }
        return;
      }

      if (request.type === 'addToPlaylist') {
        try {
          await addToPlaylist(request.playlistId, videoId);
          void queryClient.invalidateQueries({ queryKey: ['music', 'playlist', request.playlistId] });
          void queryClient.invalidateQueries({
            queryKey: ['music', 'playlist', `VL${request.playlistId.replace(/^VL/, '')}`],
          });
          playbackApi.sendTrayRpcResult?.({ id: request.id, ok: true });
        } catch {
          playbackApi.sendTrayRpcResult?.({
            id: request.id,
            ok: false,
            error: 'Couldn’t add song to playlist',
          });
        }
      }
    });

    let lastLyricKey = '';
    // 250 ms: keeps both the minimized mini player and the USB companion
    // display synced word-by-word; only pushes IPC when line/word/second changes.
    const lyricTimer = setInterval(() => {
      const state = lyricLinesNow();
      const wordIndex = state.lyricWords
        ? state.lyricWords.findIndex(
            (w) => state.lyricPositionMs !== null && state.lyricPositionMs >= w.startMs && state.lyricPositionMs < w.endMs,
          )
        : -1;
      const playhead = getPlayhead();
      const playerStatus = usePlayer.getState().status;
      const isPlayingNow = !(playhead?.paused ?? true) && (playerStatus === 'playing' || playerStatus === 'buffering');
      const progressSec = isPlayingNow && playhead ? Math.floor(Math.max(0, playhead.sec)) : -1;
      const anchorSecond =
        state.lyricPlaying && state.lyricPositionMs !== null ? Math.floor(state.lyricPositionMs / 500) : -1;
      const key = `${state.lyricLine ?? ''}\n${state.lyricNext ?? ''}\n${wordIndex}\n${anchorSecond}\n${state.lyricPlaying}\n${progressSec}`;
      if (key === lastLyricKey) return;
      lastLyricKey = key;
      pushTray();
    }, 250);

    // The mini windows' own appearance settings ride the tray state, so a
    // toggle in Settings reaches them at once, not on the next track.
    const unsubUi = useUi.subscribe((s, prev) => {
      if (s.miniArtTransition !== prev.miniArtTransition) pushTray();
    });
    const unsubLyrics = useLyricsSettings.subscribe((s, prev) => {
      if (
        s.overlayShadow !== prev.overlayShadow ||
        s.lyricStyle !== prev.lyricStyle ||
        s.lyricScale !== prev.lyricScale ||
        s.lyricColorMode !== prev.lyricColorMode ||
        s.lyricCustomColor !== prev.lyricCustomColor ||
        s.lyricPosition !== prev.lyricPosition ||
        s.ambientEnabled !== prev.ambientEnabled ||
        s.ambientIntensity !== prev.ambientIntensity
      ) pushTray();
    });

    return () => {
      clearInterval(lyricTimer);
      unsubPlayer();
      unsubCache();
      unsubAction();
      unsubSeek?.();
      unsubUi();
      unsubLyrics();
      unsubRpc?.();
    };
  }, [signedIn]);

  // Spotify play-count mirror (desktop/src/spotifyPlayMirror.ts): report
  // the current track's Spotify URI, play/pause and seeks, so the hidden
  // muted Spotify window plays the same song. A track with no known
  // Spotify URI stops it rather than leaving the previous song counting.
  useEffect(() => {
    const mirror = desktop?.spotifyMirror;
    if (!mirror) return;

    const positionMs = () => Math.round(Math.max(0, getPlayhead()?.sec ?? 0) * 1000);
    // A YouTube/local row has no Spotify id: resolve its Spotify
    // counterpart (same matcher as Canvas) or the mirror never starts
    // for anything not begun from a Spotify playlist.
    const resolving = new Set<string>();
    // The videoId the mirror was last told "nothing" for, so the 5s tick
    // does not re-stop it (and re-pause the hidden page) forever.
    let stoppedFor: string | null = null;
    const stopOnce = (videoId: string | null) => {
      if (stoppedFor === videoId && videoId !== null) return;
      stoppedFor = videoId;
      mirror.track(null);
    };
    // Counterparts resolved here, so a later tick/status flip re-sends the
    // URI at once instead of looking it up again (the api cache also holds
    // it, but only behind an async call).
    const resolvedIds = new Map<string, string>();
    const pushTrack = () => {
      const s = usePlayer.getState();
      const np = s.nowPlaying;
      if (!np) {
        stopOnce(null);
        return;
      }
      // Loading counts as intent to play: the hidden page gets its shell
      // loading and the start sent while wavr buffers, instead of only
      // being told once the first note is already out. A pause during
      // loading flips this back through the status subscription below.
      const playing = s.status === 'playing' || s.status === 'buffering' || s.status === 'loading';
      const uri =
        spotifyMirrorUri(np, s.queue[s.index]?.track) ??
        (resolvedIds.has(np.videoId) ? `spotify:track:${resolvedIds.get(np.videoId)}` : null);
      if (uri) {
        stoppedFor = null;
        mirror.track({
          uri,
          playing,
          positionMs: positionMs(),
          title: np.title || undefined,
          artist: np.artist || undefined,
          durationMs: np.durationSec > 0 ? Math.round(np.durationSec * 1000) : undefined,
        });
        return;
      }
      // Stop the previous song counting while this one's counterpart is
      // looked up; it starts again below if a counterpart is found. The
      // lookup runs from the moment the track is known (loading/paused
      // included), not only once it is playing: gating on playing meant
      // a track that resolved its Spotify id late, or started paused,
      // never reached the mirror at all (idle, no track, page never
      // started).
      stopOnce(np.videoId);
      if (resolving.has(np.videoId)) return;
      resolving.add(np.videoId);
      const entryTrack = s.queue[s.index]?.track;
      void import('@/data/spotify/api')
        .then(({ resolveSpotifyCounterpartId }) =>
          resolveSpotifyCounterpartId({
            videoId: np.videoId,
            title: np.title || entryTrack?.title || '',
            // NowPlaying carries the artist as one string (`artist`); the
            // queue row carries the list. Reading `np.artists` here threw
            // on every lookup and the catch swallowed it, so the mirror
            // silently never started for a YouTube/local row.
            artist: np.artist || entryTrack?.artists.map((a) => a.name).join(', ') || '',
            durationSec: np.durationSec > 0 ? np.durationSec : (entryTrack?.durationSec ?? null),
          }),
        )
        .then((id) => {
          resolving.delete(np.videoId);
          if (id) resolvedIds.set(np.videoId, id);
          const cur = usePlayer.getState();
          if (cur.nowPlaying?.videoId !== np.videoId) return;
          if (id) {
            stoppedFor = null;
            mirror.track({
              uri: `spotify:track:${id}`,
              playing: cur.status === 'playing' || cur.status === 'buffering' || cur.status === 'loading',
              positionMs: positionMs(),
              title: np.title || undefined,
              artist: np.artist || undefined,
              durationMs: np.durationSec > 0 ? Math.round(np.durationSec * 1000) : undefined,
            });
          } else {
            stopOnce(np.videoId);
          }
        })
        .catch((error: unknown) => {
          resolving.delete(np.videoId);
          // Never silent: a failed lookup is why the mirror is idle.
          trackLog.w(`spotify mirror: counterpart lookup failed for "${np.title}": ${String(error)}`);
        });
    };
    pushTrack();
    const unsubPlayer = usePlayer.subscribe((s, prev) => {
      const trackChanged = s.nowPlaying?.videoId !== prev.nowPlaying?.videoId || s.index !== prev.index;
      // The Spotify id can land after the track does (a Spotify row matched
      // to YouTube, a hint replaced by the loaded track): that arrival is
      // what starts the mirror, so it must push even though neither the
      // videoId nor the status moved.
      const spotifyIdArrived =
        (s.nowPlaying?.spotifyId ?? null) !== (prev.nowPlaying?.spotifyId ?? null) ||
        (s.queue[s.index]?.track.spotifyId ?? null) !== (prev.queue[prev.index]?.track.spotifyId ?? null);
      if (trackChanged || spotifyIdArrived) {
        pushTrack();
        // Lyrics khud khule: a new song playing opens the lyrics panel.
        if (trackChanged && s.nowPlaying && (s.status === 'playing' || s.status === 'buffering')) {
          useUi.getState().setSidePanel('lyrics');
        }
      } else if (s.status !== prev.status) {
        if (s.nowPlaying && s.status === 'playing' && prev.status !== 'playing' && prev.status !== 'buffering') {
          useUi.getState().setSidePanel('lyrics');
        }
        // Every status flip goes through pushTrack, pause included: a
        // track whose Spotify counterpart was never resolved (started
        // paused) has no uri in the main process, so a bare playState
        // resumed nothing, and a pause must not cancel a lookup that is
        // about to hand the mirror its track.
        pushTrack();
      }
    });
    const unsubSeek = onUserSeek(() => mirror.seek({ positionMs: positionMs() }));
    // The alignment tick: fresh position for the main process while playing.
    const timer = setInterval(() => {
      const status = usePlayer.getState().status;
      if (status === 'playing' || status === 'buffering') pushTrack();
    }, SAVE_INTERVAL_MS);
    return () => {
      unsubPlayer();
      unsubSeek();
      clearInterval(timer);
      mirror.stop();
    };
  }, []);

  // Warm YouTube playback sessions, BotGuard, and addons as soon as startup auth/extension detection settles.
  useEffect(() => {
    if (!authReady || !queryClient.getQueryData<DetectedExtension | null>(extensionQueryKey)) return;
    void import('@/playback/youtube/engine').then((m) => m.warmYouTubePlayback()).catch(() => {});
  }, [authReady]);

  // Fast YouTube track sync + background audio prefetch when auth/extension is ready and Sync Song is on.
  useEffect(() => {
    const playbackApi = desktop?.playback;
    if (!playbackApi) return;

    if (!syncSong) {
      syncedKeyRef.current = null;
      lastYtVideoRef.current = null;
      if (!userInteractedRef.current && usePlayer.getState().nowPlaying !== null) {
        void prefetchRestoredTrack();
      }
      return;
    }

    if (!authReady) return;

    if (!signedIn) {
      if (!userInteractedRef.current && usePlayer.getState().nowPlaying !== null) {
        void prefetchRestoredTrack();
      }
      return;
    }

    const key = `yt:${activeId ?? 'unknown'}`;
    let cancelled = false;

    const cacheChoice = (choice: ResumeChoice) => {
      const head = lastYtVideoRef.current;
      const lastYtVideoId = choice.lastYtVideoId ?? (head && head.accountId === activeId ? head.videoId : null);
      recentLocalIdsRef.current = [];
      const next: SavedPlayback = {
        accountId: activeId,
        track: choice.track,
        positionSec: choice.positionSec,
        durationSec: choice.track.durationSec ?? 0,
        source: choice.source ?? RECENT_SOURCE,
        lastYtVideoId,
        savedAt: Date.now(),
      };
      localSavedRef.current = next;
      void playbackApi.set(next);
    };

    const syncFromYouTube = async (isInitial: boolean) => {
      const now = Date.now();
      if (!isInitial && now - lastYtSyncAtRef.current < RESYNC_MIN_INTERVAL_MS) return;
      lastYtSyncAtRef.current = now;

      let ytOk = true;
      const [localSaved, ytTrack] = await Promise.all([
        localSavedRef.current !== null ? Promise.resolve(localSavedRef.current) : playbackApi.get().catch(() => null),
        fetchLastPlayedFromYouTube().catch((error: unknown) => {
          ytOk = false;
          trackLog.w(`sync: failed reading YouTube history: ${String(error)}`);
          return null;
        }),
      ]);
      if (cancelled) return;
      if (localSaved && !localSavedRef.current) localSavedRef.current = localSaved;

      const latestSaved = localSavedRef.current ?? localSaved;
      const player = usePlayer.getState();
      const activelyPlaying = player.status === 'playing' || player.status === 'loading';
      const currentVideoId = player.nowPlaying?.videoId ?? null;
      const runInitial = isInitial || syncedKeyRef.current !== key;

      const backfillLocalHead = (ytVideoId: string) => {
        const current = localSavedRef.current;
        if (!current) return;
        if (current.accountId !== activeId && current.accountId !== null) return;
        if (current.accountId === activeId && current.lastYtVideoId === ytVideoId) return;
        const updated: SavedPlayback = { ...current, accountId: activeId, lastYtVideoId: ytVideoId };
        localSavedRef.current = updated;
        void playbackApi.set(updated);
      };

      if (runInitial) {
        if (!ytOk) {
          if (!activelyPlaying && currentVideoId !== null && !userInteractedRef.current) void prefetchRestoredTrack();
          return;
        }
        syncedKeyRef.current = key;
        if (!ytTrack) {
          if (!activelyPlaying && currentVideoId !== null && !userInteractedRef.current) void prefetchRestoredTrack();
          return;
        }
        lastYtVideoRef.current = { accountId: activeId, videoId: ytTrack.videoId };

        if (activelyPlaying || userInteractedRef.current || (currentVideoId !== null && restoredVideoRef.current === null)) {
          backfillLocalHead(ytTrack.videoId);
          return;
        }

        const choice = chooseSignedInResume(ytTrack, latestSaved, activeId);
        if (!choice) return;
        if (currentVideoId === choice.track.videoId) {
          backfillLocalHead(ytTrack.videoId);
          void prefetchRestoredTrack();
          return;
        }
        if (applyRestore(choice, currentVideoId !== null)) {
          cacheChoice(choice);
          void prefetchRestoredTrack();
        }
        return;
      }

      if (!ytOk || !ytTrack) return;
      const previousYtVideo = lastYtVideoRef.current?.accountId === activeId ? lastYtVideoRef.current.videoId : null;
      lastYtVideoRef.current = { accountId: activeId, videoId: ytTrack.videoId };

      if (activelyPlaying) {
        backfillLocalHead(ytTrack.videoId);
        return;
      }

      const ytChanged = previousYtVideo !== null && ytTrack.videoId !== previousYtVideo;
      const matchesCurrent =
        currentVideoId !== null &&
        (ytTrack.videoId === currentVideoId ||
          Boolean(player.nowPlaying?.aliasVideoIds?.includes(ytTrack.videoId)) ||
          recentLocalIdsRef.current.includes(ytTrack.videoId));
      if (currentVideoId === null || (ytChanged && !matchesCurrent)) {
        const choice: ResumeChoice = {
          track: ytTrack,
          positionSec: 0,
          source: RECENT_SOURCE,
          lastYtVideoId: ytTrack.videoId,
        };
        if (applyRestore(choice, currentVideoId !== null)) {
          cacheChoice(choice);
          void prefetchRestoredTrack();
        }
      } else {
        backfillLocalHead(ytTrack.videoId);
      }
    };

    if (syncedKeyRef.current !== key) {
      void syncFromYouTube(true);
    }

    const onReturn = () => {
      if (document.visibilityState === 'visible') void syncFromYouTube(false);
    };
    window.addEventListener('focus', onReturn);
    document.addEventListener('visibilitychange', onReturn);

    return () => {
      cancelled = true;
      window.removeEventListener('focus', onReturn);
      document.removeEventListener('visibilitychange', onReturn);
    };
  }, [syncSong, authReady, signedIn, activeId]);
}
