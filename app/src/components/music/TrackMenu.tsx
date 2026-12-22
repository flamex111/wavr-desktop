import { useQuery } from '@tanstack/react-query';
import { AlertCircle, ChevronLeft, ChevronRight, Minus, MoreHorizontal, Plus, Star } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import {
  AddToPlaylistIcon,
  AlbumIcon,
  ArtistIcon,
  AutomixIcon,
  CopyLogIcon,
  DislikeFilledIcon,
  DislikeIcon,
  DownloadIcon,
  DownloadedIcon,
  DownloadProgressRing,
  HistoryIcon,
  InfoIcon,
  LikeFilledIcon,
  LikeIcon,
  MusicNoteIcon,
  PlayLastIcon,
  PlayNextIcon,
  RadioIcon,
  RemoveFromPlaylistIcon,
  ShareIcon,
  SleepTimerIcon,
  SlidersIcon,
  UpgradeIcon,
  VideoIcon,
} from '@/components/icons/MenuIcons';
import {
  Menu,
  MenuHeader,
  MenuItem,
  MenuQuickAction,
  MenuQuickActions,
  MenuSeparator,
  type MenuPlacement,
} from '@/components/Menu';
import {
  useAddToPlaylist,
  useLikeStatus,
  usePlaylistOptions,
  useRemoveFromHistory,
  useRemoveFromPlaylist,
  useSetDisliked,
  useSetLiked,
  useSignedIn,
} from '@/data/music/queries';
import type { Track } from '@/data/music/types';
import { ratingKey, useRatings, useTrackRating, type StarRating } from '@/data/music/ratings';
import { useTurnOnAutomix } from '@/shell/AutomixWarning';
import { ensureAddonsLoaded, useAddons } from '@/addons/store';
import { useUpgrades } from '@/addons/upgrade';
import { config } from '@/config';
import { useArtworkMode } from '@/data/artworkMode';
import { useAppleSettings, useTrackMotionState } from '@/data/apple/motionArt';
import { useSpotifyCatalogue } from '@/data/spotify/catalogue';
import { useCanvasState, useSpotifySettings } from '@/data/spotify/canvas';
import { desktop, getDesktopLogHeading } from '@/desktop';
import { discordSnapshot } from '@/extension/useDiscord';
import { spotifyAuthQueryKey } from '@/extension/useSpotifyAuth';
import type { SpotifyAuthState } from '@wavr/shared/bridge';
import { queryClient } from '@/lib/queryClient';
import { useParty } from '@/party/listenTogether';
import {
  cancelDownload,
  clearDownloadFailure,
  downloadTrack,
  removeDownloadedTrack,
  useDownloads,
  verifyDownloadedTrack,
} from '@/playback/download';
import type { QueueSource } from '@/playback/queue/timeline';
import {
  formatLyricsOffset,
  LYRICS_OFFSET_STEP_MS,
  MAX_LYRICS_OFFSET_MS,
  MIN_LYRICS_OFFSET_MS,
  useLyricsSettings,
} from '@/lyrics/settings';
import {
  cancelSleepTimer,
  CUSTOM_MAX,
  CUSTOM_MIN,
  CUSTOM_STEP,
  formatCountdown,
  setCustomMinutes,
  setSleepFadeOut,
  sleepAfterThisSong,
  sleepDuration,
  SLEEP_PRESETS,
  startSleepTimer,
  useSleepTimer,
} from '@/playback/sleepTimer';
import { useTrackLog } from '@/playback/trackLog';
import { useVersionSwitch, versionsOf } from '@/playback/versionSwitch';
import { PillLoader } from '@/components/PillLoader';
import { artistCredits, artistOpenTarget } from '@/lib/artistCredits';
import { ArtistChoices } from './ArtistChoices';
import { describeStream } from '@/shell/NerdStats';
import { albumPageFor, artistPageFor } from '@/shell/nowPlayingLinks';
import { openSongInfo } from '@/shell/SongInfoDialog';
import { convertVersion, revertToOriginal, upgradeQuality, usePlayer } from '@/state/player';
import { copyText, toast } from '@/state/toast';
import { qualityLabel, setVideoQuality, useVideo, VIDEO_QUALITY_CHOICES, type VideoQuality } from '@/state/video';
import { useUi } from '@/state/ui';

export type TrackMenuVariant = 'outside' | 'now-playing';

const isAddonKey = (videoId: string) => videoId.startsWith('src:');

/** The link YouTube Music's own Share gives. */
const shareUrl = (videoId: string) => `https://music.youtube.com/watch?v=${videoId}`;

export function PlaylistChoices({
  videoId,
  onDone,
  onBack,
}: {
  videoId: string | string[];
  onDone: () => void;
  onBack: () => void;
}) {
  const firstId = Array.isArray(videoId) ? (videoId[0] ?? '') : videoId;
  const options = usePlaylistOptions(firstId, Boolean(firstId));
  const add = useAddToPlaylist();
  const count = Array.isArray(videoId) ? videoId.length : 1;
  return (
    <>
      <MenuItem icon={<ChevronLeft size={14} />} onSelect={onBack}>
        Back
      </MenuItem>
      <MenuSeparator />
      <MenuHeader>Add to Playlist</MenuHeader>
      {options.isPending && (
        <MenuItem disabled onSelect={() => {}}>
          Loading…
        </MenuItem>
      )}
      {options.isError && (
        <MenuItem disabled onSelect={() => {}}>
          Couldn’t load your playlists
        </MenuItem>
      )}
      {options.data?.length === 0 && (
        <MenuItem disabled onSelect={() => {}}>
          No playlists yet
        </MenuItem>
      )}
      {options.data?.map((option) => (
        <MenuItem
          key={option.playlistId}
          onSelect={() => {
            add.mutate(
              { playlistId: option.playlistId, videoId },
              {
                onSuccess: () =>
                  toast(count > 1 ? `Added ${count} songs to ${option.title}` : `Added to ${option.title}`),
                onError: () => toast(`Couldn’t add to ${option.title}`),
              },
            );
            onDone();
          }}
        >
          {option.title}
        </MenuItem>
      ))}
    </>
  );
}

/** "12:04 left", ticking while the submenu is open. */
function useSleepRemaining(): number | null {
  const endsAt = useSleepTimer((s) => s.endsAt);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (endsAt === null) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [endsAt]);
  return endsAt === null ? null : endsAt - now;
}

/** Android's SleepTimerPicker: presets, After this song, Custom, Fade out, and Turn off while one runs. */
function SleepTimerChoices({ onBack, onDone }: { onBack: () => void; onDone: () => void }) {
  const afterTrack = useSleepTimer((s) => s.afterTrack);
  const fadeOut = useSleepTimer((s) => s.fadeOut);
  const customMinutes = useSleepTimer((s) => s.customMinutes);
  const remaining = useSleepRemaining();
  const running = remaining !== null || afterTrack;
  const choose = (minutes: number) => {
    startSleepTimer(minutes);
    toast(`Sleep timer set for ${sleepDuration(minutes)}`);
    onDone();
  };

  return (
    <>
      <MenuItem icon={<ChevronLeft size={14} />} onSelect={onBack}>
        Back
      </MenuItem>
      <MenuSeparator />
      <MenuHeader>
        {remaining !== null ? `Sleep timer · ${formatCountdown(remaining)} left` : afterTrack ? 'Sleep timer · after this song' : 'Sleep timer'}
      </MenuHeader>
      <MenuItem
        checked={afterTrack}
        onSelect={() => {
          sleepAfterThisSong();
          toast('Playback will stop after this song');
          onDone();
        }}
      >
        After this song
      </MenuItem>
      {SLEEP_PRESETS.map((minutes) => (
        <MenuItem key={minutes} checked={false} onSelect={() => choose(minutes)}>
          {sleepDuration(minutes)}
        </MenuItem>
      ))}
      <div className="flex items-center gap-2 rounded-[9px] px-2 py-1">
        <span className="inline-grid w-3.5 flex-none" />
        <button
          className="min-w-0 flex-1 truncate rounded-[7px] py-0.5 text-start type-body text-primary hover:bg-quinary"
          onClick={() => choose(customMinutes)}
        >
          Custom · {sleepDuration(customMinutes)}
        </button>
        <button
          className="grid size-6 flex-none place-items-center rounded-full text-secondary hover:bg-quinary hover:text-primary disabled:opacity-40"
          aria-label="Shorter"
          disabled={customMinutes <= CUSTOM_MIN}
          onClick={() => setCustomMinutes(customMinutes - CUSTOM_STEP)}
        >
          <Minus size={13} />
        </button>
        <button
          className="grid size-6 flex-none place-items-center rounded-full text-secondary hover:bg-quinary hover:text-primary disabled:opacity-40"
          aria-label="Longer"
          disabled={customMinutes >= CUSTOM_MAX}
          onClick={() => setCustomMinutes(customMinutes + CUSTOM_STEP)}
        >
          <Plus size={13} />
        </button>
      </div>
      <MenuSeparator />
      <MenuItem checked={fadeOut} description="Lowers the volume over the last 30 seconds" onSelect={() => setSleepFadeOut(!fadeOut)}>
        Fade out
      </MenuItem>
      {running && (
        <MenuItem
          destructive
          onSelect={() => {
            cancelSleepTimer();
            toast('Sleep timer off');
            onDone();
          }}
        >
          Turn off timer
        </MenuItem>
      )}
    </>
  );
}

/** Android's LyricsOffsetSheet as a subpage of the player's three-dot menu. */
function LyricsOffsetChoices({ onBack }: { onBack: () => void }) {
  const offsetMs = useLyricsSettings((s) => s.offsetMs);
  const setOffsetMs = useLyricsSettings((s) => s.setOffsetMs);
  const [dragging, setDragging] = useState(false);

  const fraction =
    (offsetMs - MIN_LYRICS_OFFSET_MS) / (MAX_LYRICS_OFFSET_MS - MIN_LYRICS_OFFSET_MS);

  const updateFromClientX = (clientX: number, rect: DOMRect) => {
    if (rect.width <= 0) return;
    const f = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const raw = MIN_LYRICS_OFFSET_MS + f * (MAX_LYRICS_OFFSET_MS - MIN_LYRICS_OFFSET_MS);
    setOffsetMs(Math.round(raw / LYRICS_OFFSET_STEP_MS) * LYRICS_OFFSET_STEP_MS);
  };

  return (
    <>
      <MenuItem icon={<ChevronLeft size={14} />} onSelect={onBack}>
        Back
      </MenuItem>
      <MenuSeparator />
      <div className="px-2.5 pt-1 pb-2">
        <div className="type-[700_15px/19px] text-primary">Lyrics offset</div>
        <p className="mt-0.5 type-caption-1 text-secondary">Positive values show lyrics later</p>

        <div className="mt-3 rounded-[14px] bg-quinary px-2.5 py-3 text-center">
          <div className="type-[600_21px/26px] tabular-nums text-primary" data-testid="lyrics-offset-readout">
            {formatLyricsOffset(offsetMs)}
          </div>
          <div className="mt-2.5 flex items-center gap-1.5">
            <button
              type="button"
              className="grid size-7 flex-none place-items-center rounded-full text-primary/85 transition-colors hover:bg-quaternary disabled:opacity-25"
              aria-label="Decrease lyrics offset"
              disabled={offsetMs <= MIN_LYRICS_OFFSET_MS}
              onClick={() => setOffsetMs(offsetMs - LYRICS_OFFSET_STEP_MS)}
            >
              <Minus size={14} strokeWidth={2.2} />
            </button>
            <div
              role="slider"
              tabIndex={0}
              aria-label="Lyrics offset"
              aria-valuemin={MIN_LYRICS_OFFSET_MS}
              aria-valuemax={MAX_LYRICS_OFFSET_MS}
              aria-valuenow={offsetMs}
              aria-valuetext={formatLyricsOffset(offsetMs)}
              data-dragging={dragging || undefined}
              className="group/offset flex h-7 flex-1 cursor-pointer touch-none items-center outline-none"
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture?.(e.pointerId);
                setDragging(true);
                updateFromClientX(e.clientX, e.currentTarget.getBoundingClientRect());
              }}
              onPointerMove={(e) => {
                if (dragging) updateFromClientX(e.clientX, e.currentTarget.getBoundingClientRect());
              }}
              onPointerUp={() => setDragging(false)}
              onPointerCancel={() => setDragging(false)}
              onKeyDown={(e) => {
                if (e.key === 'ArrowLeft') {
                  e.stopPropagation();
                  e.preventDefault();
                  setOffsetMs(offsetMs - LYRICS_OFFSET_STEP_MS);
                } else if (e.key === 'ArrowRight') {
                  e.stopPropagation();
                  e.preventDefault();
                  setOffsetMs(offsetMs + LYRICS_OFFSET_STEP_MS);
                } else if (e.key === 'Home') {
                  e.stopPropagation();
                  e.preventDefault();
                  setOffsetMs(MIN_LYRICS_OFFSET_MS);
                } else if (e.key === 'End') {
                  e.stopPropagation();
                  e.preventDefault();
                  setOffsetMs(MAX_LYRICS_OFFSET_MS);
                }
              }}
            >
              <div className="relative h-1.5 w-full overflow-hidden rounded-pill bg-quaternary transition-[height] duration-120 ease-out group-hover/offset:h-2.5 group-data-dragging/offset:h-2.5">
                <div
                  className="h-full rounded-pill bg-primary/90"
                  style={{ width: `${Math.max(4, fraction * 100)}%` }}
                />
              </div>
            </div>
            <button
              type="button"
              className="grid size-7 flex-none place-items-center rounded-full text-primary/85 transition-colors hover:bg-quaternary disabled:opacity-25"
              aria-label="Increase lyrics offset"
              disabled={offsetMs >= MAX_LYRICS_OFFSET_MS}
              onClick={() => setOffsetMs(offsetMs + LYRICS_OFFSET_STEP_MS)}
            >
              <Plus size={14} strokeWidth={2.2} />
            </button>
          </div>
        </div>

        <div className="mt-2.5 flex justify-center">
          <button
            type="button"
            disabled={offsetMs === 0}
            className={`rounded-pill px-4 py-1.5 type-caption-1 font-medium transition-colors ${
              offsetMs === 0
                ? 'cursor-default text-primary/35'
                : 'cursor-pointer text-primary/85 hover:bg-quinary'
            }`}
            onClick={() => setOffsetMs(0)}
          >
            Reset
          </button>
        </div>
      </div>
    </>
  );
}

/** The phone's animated-clip row: Animated (Apple Music first, Canvas fallback) or Static album art. */
function AlbumArtChoices({ track, onBack }: { track: Track; onBack: () => void }) {
  const mode = useArtworkMode((s) => s.mode);
  const setMode = useArtworkMode((s) => s.setMode);
  const apple = useTrackMotionState(track.title, track.artists[0]?.name, track.album?.name ?? null, track.videoId);
  const canvas = useCanvasState();
  const searching = apple.pending || canvas.pending;
  const found = apple.found || canvas.found;
  const status = searching
    ? 'Searching animated clip…'
    : apple.found
      ? 'Apple Music animated clip found'
      : canvas.found
        ? 'Spotify Canvas clip found'
        : 'No animated clip found for this song';
  return (
    <>
      <MenuItem icon={<ChevronLeft size={14} />} onSelect={onBack}>
        Back
      </MenuItem>
      <MenuSeparator />
      <MenuHeader>Album art</MenuHeader>
      <MenuItem
        icon={<VideoIcon size={17} />}
        checked={mode === 'animated'}
        description={status}
        onSelect={() => {
          // Choosing Animated turns its sources on too, or the choice would
          // silently do nothing behind a settings toggle left off.
          useAppleSettings.getState().setMotion(true);
          useSpotifySettings.getState().setCanvas(true);
          setMode('animated');
          toast(found ? 'Animated album art on' : 'Animated album art on — no clip for this song');
        }}
      >
        Animated
      </MenuItem>
      <MenuItem
        icon={<AlbumIcon size={17} />}
        checked={mode === 'static'}
        description="Still album cover"
        onSelect={() => {
          setMode('static');
          toast('Static album art on');
        }}
      >
        Static
      </MenuItem>
    </>
  );
}

function QuickActionsGroup({ track, signedIn, nowPlaying }: { track: Track; signedIn: boolean; nowPlaying: boolean }) {
  const ownSong = !isAddonKey(track.videoId);
  const status = useLikeStatus(signedIn && ownSong ? track.videoId : null);
  const setLiked = useSetLiked();
  const setDisliked = useSetDisliked();
  const liked = status.data === 'LIKE';
  const disliked = status.data === 'DISLIKE';
  const rated = signedIn && ownSong;

  return (
    <MenuQuickActions>
      {rated && (
        <MenuQuickAction
          icon={liked ? <LikeFilledIcon size={20} /> : <LikeIcon size={20} />}
          label={liked ? 'Liked' : 'Like'}
          active={liked}
          disabled={status.isPending || setLiked.isPending}
          onSelect={() =>
            setLiked.mutate(
              { videoId: track.videoId, liked: !liked },
              { onError: () => toast('Couldn’t update your likes') },
            )
          }
        />
      )}
      {rated && (
        <MenuQuickAction
          icon={disliked ? <DislikeFilledIcon size={20} /> : <DislikeIcon size={20} />}
          label={disliked ? 'Disliked' : 'Dislike'}
          active={disliked}
          disabled={status.isPending || setDisliked.isPending}
          onSelect={() => {
            setDisliked.mutate(
              { videoId: track.videoId, disliked: !disliked },
              { onError: () => toast('Couldn’t update your rating') },
            );
            // The phone's rule: disliking the song that's playing moves on from it.
            if (!disliked && nowPlaying && usePlayer.getState().nowPlaying?.videoId === track.videoId) {
              usePlayer.getState().next();
            }
          }}
        />
      )}
      <MenuQuickAction
        icon={<ShareIcon size={20} />}
        label="Share"
        disabled={!ownSong}
        onSelect={() => void copyText(shareUrl(track.videoId), 'Link copied')}
      />
    </MenuQuickActions>
  );
}

/**
 * The user's own 1-5 star rating (data/music/ratings.ts), saved on this
 * device — no sign-in needed, unlike the YouTube-backed Like above which
 * never shows on desktop. Tap a star to rate; tap the same star to clear.
 * The menu stays open so the filled stars are visible as feedback.
 */
function StarRatingRow({ track }: { track: Track }) {
  const rating = useTrackRating(track);
  const setRating = useRatings((s) => s.setRating);
  const key = ratingKey(track);
  return (
    <div className="flex items-center gap-2 px-2 py-1.5" role="group" aria-label="Your rating">
      <span className="type-body text-primary">Your rating</span>
      <span className="ml-auto flex items-center gap-0.5">
        {([1, 2, 3, 4, 5] as StarRating[]).map((star) => (
          <button
            key={star}
            type="button"
            className={`grid size-7 cursor-pointer place-items-center rounded-[8px] transition-colors duration-100 hover:bg-quinary ${star <= rating ? 'text-[#f5c518]' : 'text-secondary'}`}
            aria-label={star === rating ? 'Clear rating' : `Rate ${star} star${star > 1 ? 's' : ''}`}
            aria-pressed={star <= rating}
            title={star === rating ? 'Clear rating' : `${star} star${star > 1 ? 's' : ''}`}
            onClick={() => setRating(key, star === rating ? 0 : star)}
          >
            <Star size={17} fill={star <= rating ? 'currentColor' : 'none'} strokeWidth={1.8} />
          </button>
        ))}
      </span>
    </div>
  );
}

/**
 * The playing song's own rows: which copy ("Revert to Original" over an
 * addon's, "Upgrade Quality" over YouTube's) and which cut ("Convert to Audio"
 * / "Convert to Video").
 */
function NowPlayingItems({ track, onClose, onOpenConvert }: { track: Track; onClose: () => void; onOpenConvert: () => void }) {
  const stream = usePlayer((s) => (s.nowPlaying?.videoId === track.videoId ? s.nowPlaying.stream : null));
  const current = usePlayer((s) => s.nowPlaying?.videoId === track.videoId);
  // Built-in Monochrome counts too: with no addon of their own, Upgrade
  // Quality was hidden even though a source was ready to ask.
  const addonsOn = useAddons(
    (s) =>
      s.playFromAddons &&
      (s.playbackSource === 'monochrome'
        ? config.desktop
        : s.playbackSource === 'tidal' || s.playbackSource === 'qobuz'
          ? s.sources.some((source) => source.enabled)
          : config.desktop || s.sources.some((source) => source.enabled)),
  );
  const upgrading = useUpgrades((s) => s.upgrading.includes(track.videoId));
  const noBetter = useUpgrades((s) => s.noBetter?.videoId === track.videoId);
  const inParty = useParty((s) => !!s.code);
  const ownSong = !isAddonKey(track.videoId);
  // The addon list loads lazily; the row needs it to know addons are set up.
  useEffect(() => void ensureAddonsLoaded(), []);
  const versions = useQuery({
    queryKey: ['versions', track.videoId],
    queryFn: () => versionsOf(track),
    enabled: current && ownSong && !inParty,
    staleTime: Infinity,
    retry: false,
  });
  const switching = useVersionSwitch((s) => s.switching === track.videoId);
  const missing = useVersionSwitch((s) => s.missing.includes(track.videoId));
  if (!current || !ownSong) return null;

  const isVideo = versions.data?.isVideo ?? track.video ?? !track.album;
  const onAddon = stream?.mode === 'addon';
  const copyRow = config.desktop && (addonsOn || onAddon);
  const versionRow = !inParty;
  if (!copyRow && !versionRow) return null;

  const upgrade = async () => {
    onClose();
    toast('Looking for a better copy…');
    const upgraded = await upgradeQuality();
    if (upgraded === true) toast('Upgraded to the addon’s copy');
    else if (upgraded === false) toast('No better copy found');
    else toast('Nothing to upgrade right now');
  };

  return (
    <>
      <MenuSeparator />
      {copyRow &&
        (onAddon ? (
          <MenuItem
            icon={<UpgradeIcon size={17} />}
            description={stream?.client ? `Playing from ${stream.client}` : null}
            onSelect={() => {
              onClose();
              toast(revertToOriginal() ? 'Back to YouTube’s original' : 'Couldn’t revert right now');
            }}
          >
            Revert to Original
          </MenuItem>
        ) : (
          <MenuItem
            icon={<UpgradeIcon size={17} />}
            description={isVideo ? 'Music videos play from YouTube' : stream ? null : 'Waiting for the stream…'}
            disabled={upgrading || noBetter || isVideo || !stream}
            onSelect={() => void upgrade()}
          >
            {upgrading ? 'Upgrading Quality…' : noBetter ? 'No Better Copy Found' : 'Upgrade Quality'}
          </MenuItem>
        ))}
      {versionRow && (
        <MenuItem
          icon={switching ? <PillLoader size={17} /> : isVideo ? <MusicNoteIcon size={17} /> : <VideoIcon size={17} />}
          description={isVideo ? null : 'Pick a quality, then convert'}
          trailing={switching || missing ? undefined : <ChevronRight size={14} />}
          disabled={versions.isPending || switching || missing}
          onSelect={onOpenConvert}
        >
          {switching
            ? 'Converting…'
            : missing
              ? isVideo
                ? 'No Audio Version'
                : 'No Video Version'
              : isVideo
                ? 'Convert to Audio / Quality'
                : 'Convert to Video'}
        </MenuItem>
      )}
    </>
  );
}

/**
 * Convert to Audio / Video with the quality choice in the same menu: from
 * audio, each quality row converts at that quality (Auto adapts); from video,
 * Convert to Audio sits on top and the quality rows re-hold the picture
 * without converting away and back. The pick is remembered (state/video.ts).
 */
function ConvertChoices({ track, onBack, onClose }: { track: Track; onBack: () => void; onClose: () => void }) {
  const quality = useVideo((s) => s.quality);
  const heights = useVideo((s) => s.heights);
  const versions = useQuery({
    queryKey: ['versions', track.videoId],
    queryFn: () => versionsOf(track),
    staleTime: Infinity,
    retry: false,
  });
  const switching = useVersionSwitch((s) => s.switching === track.videoId);
  const missing = useVersionSwitch((s) => s.missing.includes(track.videoId));
  const isVideo = versions.data?.isVideo ?? track.video ?? !track.album;
  // Known renditions once the picture has loaded; the preset ladder before that.
  const choices: VideoQuality[] = heights.length ? ['auto', ...heights] : VIDEO_QUALITY_CHOICES;
  const pick = (next: VideoQuality) => {
    setVideoQuality(next);
    onClose();
    if (!isVideo) {
      toast(next === 'auto' ? 'Converting to video (Auto quality)…' : `Converting to video (${qualityLabel(next)})…`);
      void convertVersion();
    } else {
      toast(next === 'auto' ? 'Video quality: Auto' : `Video quality: ${qualityLabel(next)}`);
    }
  };
  return (
    <>
      <MenuItem icon={<ChevronLeft size={14} />} onSelect={onBack}>
        Back
      </MenuItem>
      <MenuSeparator />
      <MenuHeader>{isVideo ? 'Convert / Video Quality' : 'Convert to Video'}</MenuHeader>
      {isVideo && (
        <MenuItem
          icon={<MusicNoteIcon size={17} />}
          disabled={switching || missing}
          onSelect={() => (onClose(), void convertVersion())}
        >
          {switching ? 'Converting…' : missing ? 'No Audio Version' : 'Convert to Audio'}
        </MenuItem>
      )}
      {!isVideo && (
        <MenuItem
          icon={<MusicNoteIcon size={17} />}
          checked
          description="Playing the audio cut now"
          onSelect={onBack}
        >
          Audio (current)
        </MenuItem>
      )}
      <MenuSeparator />
      <MenuHeader>Video Quality</MenuHeader>
      {choices.map((choice) => (
        <MenuItem
          key={String(choice)}
          icon={<VideoIcon size={17} />}
          checked={quality === choice}
          trailing={choice === 'auto' ? 'Adapts' : `${choice}p`}
          disabled={switching || (!isVideo && missing)}
          onSelect={() => pick(choice)}
        >
          {choice === 'auto' ? 'Auto' : qualityLabel(choice)}
        </MenuItem>
      ))}
    </>
  );
}

/** Formats the copied debug log text for [track], prepending the desktop heading when running in Electron. */
export function formatCopyLogText(track: Track): { text: string; lineCount: number } {
  const np = usePlayer.getState().nowPlaying;
  const ids = new Set([track.videoId, ...(np?.videoId === track.videoId ? (np.aliasVideoIds ?? []) : [])]);
  const lines = useTrackLog.getState().lines.filter((line) => line.about && ids.has(line.about));
  const heading = getDesktopLogHeading();
  const text = [
    ...(heading ? [heading] : []),
    `${track.title} — ${track.artists.map((a) => a.name).join(', ')} (${track.videoId})`,
    ...lines.map((line) => `+${(line.t / 1000).toFixed(3)}s ${line.level.toUpperCase()[0]} ${line.message}`),
  ];
  if (np && np.videoId === track.videoId) {
    text.push('', '— Stats for nerds —');
    const stream = describeStream(np);
    if (stream) text.push(`Stream: ${stream}`);
    if (np.streamInfo) text.push(`Info: ${np.streamInfo}`);
    if (np.format) text.push(`Format: ${np.format}`);
    if (np.loudnessDb != null) text.push(`Loudness: ${np.loudnessDb.toFixed(1)} dB`);
  }
  return { text: text.join('\n'), lineCount: lines.length };
}

/** Live Discord / Spotify mirror / web-player status for Copy log, so one paste says what actually worked. */
export async function formatStatusLogLines(): Promise<string[]> {
  const lines: string[] = ['', '— Status —'];
  const auth = queryClient.getQueryData<SpotifyAuthState>(spotifyAuthQueryKey);
  lines.push(
    `Spotify account: ${auth?.signedIn ? `signed in${auth.user?.name ? ` as ${auth.user.name}` : ''}` : auth?.browserSignedIn ? 'signed in in browser, not connected' : 'not signed in'}${auth?.problem ? ` (${auth.problem})` : ''}`,
    `Spotify catalogue: ${useSpotifyCatalogue.getState().on ? 'on' : 'off'}`,
    `Album art: ${useArtworkMode.getState().mode} (Apple animated ${useAppleSettings.getState().motion ? 'on' : 'off'}, Spotify Canvas ${useSpotifySettings.getState().canvas ? 'on' : 'off'})`,
  );
  const mirror = await desktop?.spotifyMirror?.state().catch(() => null);
  if (!desktop?.spotifyMirror) lines.push('Spotify mirror: not in this build (no hidden web player)');
  else if (!mirror) lines.push('Spotify mirror: could not read state');
  else
    lines.push(
      `Spotify mirror: ${mirror.enabled ? 'enabled' : 'disabled'}, status=${mirror.status}, web player ${mirror.landed ? 'landed on the track (counting)' : 'not landed yet'}${mirror.ad ? ', ad playing' : ''}`,
      `Spotify mirror track: ${mirror.uri ?? 'none'}${mirror.lastError ? `, error: ${mirror.lastError}` : ''}`,
      ...(mirror.landed
        ? []
        : [
            `Spotify mirror reason: ${mirror.reason ?? 'not reported by this build'}`,
            `Spotify mirror page: drm=${mirror.drmSupported ?? 'unknown'}, services=${mirror.pageReady ?? 'unknown'}, device=${mirror.deviceRegistered ?? 'unknown'}, starts=${mirror.starts ?? 'unknown'}, pageTrack=${mirror.pageUri ?? 'none'}, pagePaused=${mirror.pagePaused ?? 'unknown'}, pageActive=${mirror.pageActive ?? 'unknown'}`,
          ]),
    );
  const discord = discordSnapshot();
  const desktopDiscord = await desktop?.discordStatus?.().catch(() => null);
  lines.push(
    `Discord: available=${discord.available}, connected=${discord.connected}, presence ${discord.enabled ? 'on' : 'off'}, gateway=${discord.gateway}${discord.user?.name ? `, user=${discord.user.name}` : ''}${discord.problem ? `, problem: ${discord.problem}` : ''}`,
  );
  if (desktopDiscord)
    lines.push(
      `Discord desktop: local app RPC ${desktopDiscord.localRpcConnected ? 'connected' : 'not connected'}, gateway card ${desktopDiscord.gatewayCard ? 'up' : 'down'}${desktopDiscord.lastPresence ? `, last presence via ${desktopDiscord.lastPresence.route}${desktopDiscord.lastPresence.track ? ` (${desktopDiscord.lastPresence.track})` : ''} at ${desktopDiscord.lastPresence.at}` : ', no presence sent yet'}`,
    );
  return lines;
}

/** The phone's Copy log: this track's log lines, its stats, then live status. */
async function copyLog(track: Track) {
  const { text, lineCount } = formatCopyLogText(track);
  const status = await formatStatusLogLines().catch(() => ['', '— Status —', 'Status read failed']);
  const full = [text, ...status].join('\n');
  void copyText(full, `Copied ${lineCount} log line${lineCount === 1 ? '' : 's'} + status`);
}

/** Android-parity Download row: stays open to show live progress ring + %, flips to Downloaded, then auto-collapses. */
function DownloadMenuRow({ track, onClose }: { track: Track; onClose: () => void }) {
  const downloading = useDownloads((s) => s.active[track.videoId]);
  const downloadedPath = useDownloads((s) => s.downloaded[track.videoId]);
  const failure = useDownloads((s) => s.failed[track.videoId]);
  const wasDownloading = useRef(false);

  useEffect(() => {
    void verifyDownloadedTrack(track.videoId);
    return () => clearDownloadFailure(track.videoId);
  }, [track.videoId]);

  useEffect(() => {
    if (downloading !== undefined) {
      wasDownloading.current = true;
      return;
    }
    if (wasDownloading.current && downloadedPath && !failure) {
      wasDownloading.current = false;
      const timer = setTimeout(onClose, 850);
      return () => clearTimeout(timer);
    }
    wasDownloading.current = false;
  }, [downloading, downloadedPath, failure, onClose]);

  if (downloading !== undefined) {
    const pct = downloading > 0 ? `${Math.round(downloading * 100)}%` : undefined;
    return (
      <MenuItem
        icon={
          <span className="text-primary">
            <DownloadProgressRing fraction={downloading} size={17} />
          </span>
        }
        trailing={pct ? <span className="type-caption-1 font-semibold text-primary tabular-nums">{pct}</span> : undefined}
        onSelect={() => cancelDownload(track.videoId)}
      >
        Downloading
      </MenuItem>
    );
  }

  if (failure) {
    return (
      <MenuItem
        icon={<AlertCircle size={17} className="text-red" />}
        trailing={<span className="type-caption-1 font-semibold text-red">Retry</span>}
        description={failure}
        onSelect={() => void downloadTrack(track)}
      >
        Download failed
      </MenuItem>
    );
  }

  if (downloadedPath) {
    return (
      <MenuItem
        icon={
          <span className="text-primary">
            <DownloadedIcon size={17} />
          </span>
        }
        trailing={<span className="type-caption-1 font-medium text-primary">Remove</span>}
        onSelect={() => {
          onClose();
          void removeDownloadedTrack(track.videoId);
        }}
      >
        Downloaded
      </MenuItem>
    );
  }

  return (
    <MenuItem icon={<DownloadIcon size={17} />} onSelect={() => void downloadTrack(track)}>
      Download
    </MenuItem>
  );
}

function TrackMenuItems({
  track,
  variant,
  source,
  onClose,
  turnOnAutomix,
}: {
  track: Track;
  variant: TrackMenuVariant;
  source?: QueueSource | null;
  onClose: () => void;
  /** From TrackMenu: the memory-warning dialog must outlive this menu closing. */
  turnOnAutomix: () => void;
}) {
  const [view, setView] = useState<'main' | 'playlists' | 'sleep-timer' | 'lyrics-offset' | 'artist' | 'album-art' | 'convert'>('main');
  const signedIn = useSignedIn();
  const automix = usePlayer((s) => s.automix);
  const lyricsOffsetMs = useLyricsSettings((s) => s.offsetMs);
  const artworkMode = useArtworkMode((s) => s.mode);
  const sleepEndsAt = useSleepTimer((s) => s.endsAt);
  const sleepAfterTrack = useSleepTimer((s) => s.afterTrack);
  const navigate = useNavigate();
  const removeFromPlaylist = useRemoveFromPlaylist();
  const removeFromHistory = useRemoveFromHistory();
  // The same credits the LCD links: a single unlinked byline ("A & B") is split into its names.
  const artistTarget = artistOpenTarget(artistCredits('', track.artists));

  /** Opens a page whose address may need a lookup first; the full player closes as the route changes. */
  const go = (resolve: () => Promise<string>) => {
    onClose();
    resolve()
      .then((href) => {
        useUi.getState().setFullScreen(false);
        navigate(href);
      })
      .catch(() => toast('Couldn’t open that page'));
  };

  if (view === 'playlists') {
    return <PlaylistChoices videoId={track.videoId} onDone={onClose} onBack={() => setView('main')} />;
  }
  if (view === 'sleep-timer') {
    return <SleepTimerChoices onBack={() => setView('main')} onDone={onClose} />;
  }
  if (view === 'convert') {
    return <ConvertChoices track={track} onBack={() => setView('main')} onClose={onClose} />;
  }
  if (view === 'album-art') {
    return <AlbumArtChoices track={track} onBack={() => setView('main')} />;
  }
  if (view === 'lyrics-offset') {
    return <LyricsOffsetChoices onBack={() => setView('main')} />;
  }
  if (view === 'artist' && artistTarget?.pick) {
    return (
      <ArtistChoices
        artists={artistTarget.artists}
        onBack={() => setView('main')}
        onPick={(artist) => go(() => artistPageFor(track.videoId, artist))}
      />
    );
  }

  const { playNext, addToQueue, startRadio } = usePlayer.getState();
  const nowPlaying = variant === 'now-playing';
  const isAddonTrack = isAddonKey(track.videoId);
  const removal = !nowPlaying && signedIn && !isAddonTrack ? (track.removal ?? null) : null;
  const historyToken =
    !nowPlaying && signedIn && !isAddonTrack && (track.historyToken ?? null) && (!source || source.type === 'library')
      ? track.historyToken!
      : null;
  const showPlaylistGroup = (signedIn && !isAddonTrack) || !!removal;
  const artistNames = artistTarget?.artists.map((a) => a.name).join(', ') ?? '';
  const showAlbum = !isAddonTrack && Boolean(track.album?.id || track.album?.name || nowPlaying);
  const showArtist = !isAddonTrack && artistTarget !== null;
  const fallbackQuery = [track.title, artistNames].filter(Boolean).join(' ');

  return (
    <>
      <QuickActionsGroup track={track} signedIn={signedIn} nowPlaying={nowPlaying} />
      <StarRatingRow track={track} />

      {nowPlaying && <NowPlayingItems track={track} onClose={onClose} onOpenConvert={() => setView('convert')} />}

      {showPlaylistGroup && (
        <>
          <MenuSeparator />
          {signedIn && !isAddonTrack && (
            <MenuItem
              icon={<AddToPlaylistIcon size={17} />}
              trailing={<ChevronRight size={14} />}
              onSelect={() => setView('playlists')}
            >
              Add to playlist
            </MenuItem>
          )}
          {removal && (
            <MenuItem
              icon={<RemoveFromPlaylistIcon size={17} />}
              onSelect={() => {
                onClose();
                removeFromPlaylist.mutate(
                  { playlistId: removal.playlistId, videoId: track.videoId, setVideoId: removal.setVideoId },
                  {
                    onSuccess: () => toast('Removed from playlist'),
                    onError: () => toast('Couldn’t remove it from the playlist'),
                  },
                );
              }}
            >
              Remove from this playlist
            </MenuItem>
          )}
        </>
      )}

      <MenuSeparator />
      {!isAddonTrack && (
        <MenuItem
          icon={<RadioIcon size={17} />}
          onSelect={() => {
            onClose();
            startRadio(track).catch(() => toast('Couldn’t start a radio for this song'));
          }}
        >
          Start radio
        </MenuItem>
      )}
      <MenuItem icon={<PlayNextIcon size={17} />} onSelect={() => (onClose(), playNext([track]), toast('Playing next'))}>
        Play next
      </MenuItem>
      <MenuItem icon={<PlayLastIcon size={17} />} onSelect={() => (onClose(), addToQueue([track]), toast('Added to queue'))}>
        Add to queue
      </MenuItem>
      <DownloadMenuRow track={track} onClose={onClose} />
      {historyToken && (
        <MenuItem
          icon={<HistoryIcon size={17} />}
          onSelect={() => {
            onClose();
            removeFromHistory.mutate({ token: historyToken }, {
              onSuccess: () => toast('Removed from history'),
              onError: () => toast('Couldn’t remove it from history'),
            });
          }}
        >
          Remove from history
        </MenuItem>
      )}

      <MenuSeparator />
      {showAlbum && (
        <MenuItem
          icon={<AlbumIcon size={17} />}
          description={track.album?.name ?? null}
          onSelect={() => go(() => albumPageFor(track.videoId, track.album, fallbackQuery))}
        >
          Open album
        </MenuItem>
      )}
      {showArtist && (
        <MenuItem
          icon={<ArtistIcon size={17} />}
          description={artistNames || null}
          onSelect={() => {
            if (!artistTarget) return;
            if (artistTarget.pick) {
              setView('artist');
            } else {
              go(() => artistPageFor(track.videoId, artistTarget.artists[0]!));
            }
          }}
        >
          Open artist
        </MenuItem>
      )}
      <MenuItem icon={<InfoIcon size={17} />} onSelect={() => (onClose(), openSongInfo(track))}>
        Song Info
      </MenuItem>
      <MenuSeparator />
      <MenuItem
        icon={<ShareIcon size={17} />}
        description={isAddonTrack ? 'Addon tracks have no YouTube link' : null}
        disabled={isAddonTrack}
        onSelect={() => (onClose(), void copyText(shareUrl(track.videoId), 'Link copied'))}
      >
        Copy link
      </MenuItem>
      <MenuItem
        icon={<CopyLogIcon size={17} />}
        onSelect={() =>
          (onClose(),
          void copyText(
            [track.title, artistNames].filter(Boolean).join(' — '),
            'Title and artist copied',
          ))
        }
      >
        Copy title &amp; artist
      </MenuItem>
      <MenuItem icon={<CopyLogIcon size={17} />} onSelect={() => (onClose(), void copyLog(track))}>
        Copy log
      </MenuItem>

      {nowPlaying && (
        <>
          <MenuSeparator />
          <MenuItem
            icon={<SlidersIcon size={17} />}
            description={lyricsOffsetMs !== 0 ? formatLyricsOffset(lyricsOffsetMs) : null}
            trailing={<ChevronRight size={14} />}
            onSelect={() => setView('lyrics-offset')}
          >
            Lyrics offset
          </MenuItem>
          <MenuItem
            icon={<VideoIcon size={17} />}
            description={artworkMode === 'animated' ? 'Animated' : 'Static'}
            trailing={<ChevronRight size={14} />}
            onSelect={() => setView('album-art')}
          >
            Album art
          </MenuItem>
          <MenuItem
            icon={<SleepTimerIcon size={17} />}
            description={sleepEndsAt !== null ? 'On' : sleepAfterTrack ? 'After this song' : null}
            trailing={<ChevronRight size={14} />}
            onSelect={() => setView('sleep-timer')}
          >
            Sleep timer
          </MenuItem>
          <MenuItem
            icon={<AutomixIcon size={17} />}
            description={automix ? 'Beat-matched blends on' : 'Beat-matched DJ blends between songs'}
            checked={automix}
            onSelect={() => {
              onClose();
              if (automix) usePlayer.getState().setAutomix(false);
              else turnOnAutomix();
            }}
          >
            Automix
          </MenuItem>
          {automix && (
            <MenuItem icon={<AutomixIcon size={17} />} onSelect={() => (onClose(), useUi.getState().setAutomixOverviewOpen(true))}>
              Automix overview
            </MenuItem>
          )}
        </>
      )}
    </>
  );
}

/**
 * The ⋯ button for a track: `'now-playing'` (miniplayer & full-screen player)
 * or `'outside'` (track rows, cards, and search results), matching Android's
 * SongActionsMenu without "Remove from cache".
 */
export function TrackMenu({
  track,
  className,
  placement,
  variant = 'outside',
  source,
  onOpenChange,
}: {
  track: Track;
  className?: string;
  /** Where the menu opens from the button; the player's sit at the bottom of the window. */
  placement?: MenuPlacement;
  /** Now Playing (PlayerBar + FullScreenPlayer) vs Outside Playing Now (rows/cards/search). */
  variant?: TrackMenuVariant;
  /** Optional container context for playlist/history-specific actions. */
  source?: QueueSource | null;
  /** Told when the menu opens and closes; most mounts don't need to know. */
  onOpenChange?: (open: boolean) => void;
}) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const close = useCallback(() => setAnchor(null), []);
  const automixWarning = useTurnOnAutomix();
  useEffect(() => {
    onOpenChange?.(anchor !== null);
  }, [anchor, onOpenChange]);

  return (
    <>
      <button
        className={className}
        aria-label={`More options for ${track.title}`}
        aria-haspopup="menu"
        aria-expanded={anchor !== null}
        data-open={anchor !== null || undefined}
        onClick={(event) => {
          event.stopPropagation();
          setAnchor(anchor ? null : event.currentTarget);
        }}
        onDoubleClick={(event) => event.stopPropagation()}
      >
        <MoreHorizontal size={18} strokeWidth={2} />
      </button>
      {anchor && (
        <Menu
          anchor={anchor}
          placement={placement}
          onClose={close}
          label={track.title}
          panelClassName="w-[252px]"
        >
          <TrackMenuItems track={track} variant={variant} source={source} onClose={close} turnOnAutomix={automixWarning.turnOn} />
        </Menu>
      )}
      {automixWarning.dialog}
    </>
  );
}
