import { desktop } from './desktop';
import { usePlayer } from './state/player';
import { useUi, type FullScreenTheme, type ThemePreference } from './state/ui';
import { useHistorySettings } from './playback/historyReporting';
import { setDownloadSettings, useDownloadSettings, type DownloadQuality } from './playback/download';
import { useAddons, type PlaybackSource } from './addons/store';
import { useSpotifySettings } from './data/spotify/canvas';
import { isMotionQuality, useAppleSettings } from './data/apple/motionArt';
import { useArtworkMode, type ArtworkMode } from './data/artworkMode';
import { useArtistSignatureSettings } from './data/artistSignature';
import { useDiscordOptions } from './extension/useDiscord';
import { orderedSources, type LyricsSourceId } from './lyrics/sources';
import { useLyricsSettings } from './lyrics/settings';

/**
 * Mirrors every settings store into the desktop app's config/settings.json
 * (inside the user's Music folder) and hydrates them back on launch. Runs
 * only in the desktop app.
 *
 * The rule for every section: nothing is pushed before the saved config has
 * been read, so in-memory defaults can never overwrite saved values (the old
 * player/history push did exactly that, and appearance/artwork/downloads/
 * addons/Discord were never mirrored at all, so those toggles only lived in
 * localStorage). A control changed while the config loads wins over the
 * saved value; after that, every change pushes live.
 */

type Obj = Record<string, unknown>;
const asObj = (value: unknown): Obj | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Obj) : null;
const bool = (value: unknown): boolean | undefined => (typeof value === 'boolean' ? value : undefined);
const num = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;
const str = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);

interface Section {
  key: string;
  /** Current values, for the config file. */
  read: () => Obj;
  /** Apply saved values live. */
  hydrate: (saved: Obj) => void;
  subscribe: (onChange: () => void) => () => void;
}

function sections(): Section[] {
  return [
    {
      key: 'player',
      read: () => {
        const s = usePlayer.getState();
        return {
          shuffle: s.shuffle,
          repeat: s.repeat,
          autoplay: s.autoplay,
          volume: s.volume,
          muted: s.muted,
          crossfadeSec: s.crossfadeSec,
          automix: s.automix,
          automixBars: s.automixBars,
          showNerdStats: s.showNerdStats,
          preferMusicOnly: s.preferMusicOnly,
          syncSong: s.syncSong,
        };
      },
      hydrate: (saved) => {
        const s = usePlayer.getState();
        const shuffle = bool(saved.shuffle);
        if (shuffle !== undefined && shuffle !== s.shuffle) s.toggleShuffle();
        const repeat = str(saved.repeat);
        if ((repeat === 'off' || repeat === 'all' || repeat === 'one') && repeat !== s.repeat) s.setRepeat(repeat);
        const autoplay = bool(saved.autoplay);
        if (autoplay !== undefined && autoplay !== s.autoplay) s.setAutoplay(autoplay);
        const volume = num(saved.volume);
        if (volume !== undefined) s.setVolume(Math.min(1, Math.max(0, volume)));
        const muted = bool(saved.muted);
        if (muted !== undefined && muted !== usePlayer.getState().muted) s.toggleMute();
        const crossfadeSec = num(saved.crossfadeSec);
        if (crossfadeSec !== undefined && crossfadeSec !== s.crossfadeSec) s.setCrossfade(crossfadeSec);
        const automix = bool(saved.automix);
        if (automix !== undefined && automix !== s.automix) s.setAutomix(automix);
        const automixBars = num(saved.automixBars);
        if (automixBars !== undefined && automixBars !== s.automixBars) s.setAutomixBars(automixBars);
        const showNerdStats = bool(saved.showNerdStats);
        if (showNerdStats !== undefined && showNerdStats !== s.showNerdStats) s.setShowNerdStats(showNerdStats);
        const preferMusicOnly = bool(saved.preferMusicOnly);
        if (preferMusicOnly !== undefined && preferMusicOnly !== s.preferMusicOnly) {
          s.setPreferMusicOnly(preferMusicOnly);
        }
        const syncSong = bool(saved.syncSong);
        if (syncSong !== undefined && syncSong !== s.syncSong) s.setSyncSong(syncSong);
      },
      subscribe: (onChange) => usePlayer.subscribe(onChange),
    },
    {
      key: 'history',
      read: () => ({ share: useHistorySettings.getState().share }),
      hydrate: (saved) => {
        const share = bool(saved.share);
        if (share !== undefined) useHistorySettings.getState().setShare(share);
      },
      subscribe: (onChange) => useHistorySettings.subscribe(onChange),
    },
    {
      key: 'appearance',
      read: () => {
        const s = useUi.getState();
        return {
          theme: s.theme,
          glassBlur: s.glassBlur,
          fullScreenTheme: s.fullScreenTheme,
          sidebarCollapsed: s.sidebarCollapsed,
          artTransition: s.artTransition,
          miniArtTransition: s.miniArtTransition,
          artworkMode: useArtworkMode.getState().mode,
          // Marker: configs written before animated became the default may
          // carry a stale 'static' nobody chose; see hydrate.
          artworkModeDefaultV2: true,
        };
      },
      hydrate: (saved) => {
        const theme = str(saved.theme);
        const fullScreenTheme = str(saved.fullScreenTheme);
        useUi.getState().hydrateAppearance({
          ...(theme === 'system' || theme === 'light' || theme === 'dark'
            ? { theme: theme as ThemePreference }
            : {}),
          ...(num(saved.glassBlur) !== undefined && { glassBlur: num(saved.glassBlur) }),
          ...(fullScreenTheme === 'simple' || fullScreenTheme === 'glassy'
            ? { fullScreenTheme: fullScreenTheme as FullScreenTheme }
            : {}),
          ...(bool(saved.sidebarCollapsed) !== undefined && { sidebarCollapsed: bool(saved.sidebarCollapsed) }),
          ...(bool(saved.artTransition) !== undefined && { artTransition: bool(saved.artTransition) }),
          ...(bool(saved.miniArtTransition) !== undefined && { miniArtTransition: bool(saved.miniArtTransition) }),
        });
        const artworkMode = str(saved.artworkMode);
        if (bool(saved.artworkModeDefaultV2) !== true) {
          // Pre-v2 config: animated is the default (Krishna, 25 Dec); a
          // saved 'static' from before is not treated as a choice. The
          // next write stamps the marker, after which Static is respected.
          useArtworkMode.getState().setMode('animated');
        } else if (artworkMode === 'animated' || artworkMode === 'static') {
          useArtworkMode.getState().setMode(artworkMode as ArtworkMode);
        }
      },
      subscribe: (onChange) => {
        const unsubUi = useUi.subscribe(onChange);
        const unsubArt = useArtworkMode.subscribe(onChange);
        return () => {
          unsubUi();
          unsubArt();
        };
      },
    },
    {
      key: 'apple',
      read: () => {
        const s = useAppleSettings.getState();
        return { artistArt: s.artistArt, motion: s.motion, motionQuality: s.motionQuality };
      },
      hydrate: (saved) =>
        useAppleSettings.getState().hydrate({
          ...(bool(saved.artistArt) !== undefined && { artistArt: bool(saved.artistArt) }),
          ...(bool(saved.motion) !== undefined && { motion: bool(saved.motion) }),
          ...(isMotionQuality(saved.motionQuality) && { motionQuality: saved.motionQuality }),
        }),
      subscribe: (onChange) => useAppleSettings.subscribe(onChange),
    },
    {
      key: 'spotify',
      read: () => ({ canvas: useSpotifySettings.getState().canvas }),
      hydrate: (saved) => {
        const canvas = bool(saved.canvas);
        if (canvas !== undefined) useSpotifySettings.getState().hydrate({ canvas });
      },
      subscribe: (onChange) => useSpotifySettings.subscribe(onChange),
    },
    {
      key: 'signature',
      read: () => {
        const s = useArtistSignatureSettings.getState();
        return { enabled: s.enabled, apiUrl: s.apiUrl };
      },
      hydrate: (saved) =>
        useArtistSignatureSettings.getState().hydrate({
          ...(bool(saved.enabled) !== undefined && { enabled: bool(saved.enabled) }),
          ...(str(saved.apiUrl) !== undefined && { apiUrl: str(saved.apiUrl) }),
        }),
      subscribe: (onChange) => useArtistSignatureSettings.subscribe(onChange),
    },
    {
      key: 'lyrics',
      read: () => {
        const s = useLyricsSettings.getState();
        return {
          order: s.order,
          disabled: s.disabled,
          preferSyllables: s.preferSyllables,
          offsetMs: s.offsetMs,
          overlayShadow: s.overlayShadow,
          lyricStyle: s.lyricStyle,
          lyricScale: s.lyricScale,
          lyricColorMode: s.lyricColorMode,
          lyricCustomColor: s.lyricCustomColor,
          lyricPosition: s.lyricPosition,
          ambientEnabled: s.ambientEnabled,
          ambientIntensity: s.ambientIntensity,
          ambientMode: s.ambientMode,
          ambientColorMode: s.ambientColorMode,
          ambientMotionArtwork: s.ambientMotionArtwork,
        };
      },
      hydrate: (saved) =>
        useLyricsSettings.getState().hydrate({
          ...(Array.isArray(saved.order) && {
            order: orderedSources(saved.order.filter((id): id is LyricsSourceId => typeof id === 'string')),
          }),
          ...(Array.isArray(saved.disabled) && {
            disabled: saved.disabled.filter((id): id is LyricsSourceId => typeof id === 'string'),
          }),
          ...(bool(saved.preferSyllables) !== undefined && { preferSyllables: bool(saved.preferSyllables) }),
          ...(num(saved.offsetMs) !== undefined && { offsetMs: num(saved.offsetMs) }),
          ...(bool(saved.overlayShadow) !== undefined && { overlayShadow: bool(saved.overlayShadow) }),
          ...(typeof saved.lyricStyle === 'string' && { lyricStyle: saved.lyricStyle as never }),
          ...(num(saved.lyricScale) !== undefined && { lyricScale: num(saved.lyricScale) }),
          ...(typeof saved.lyricColorMode === 'string' && { lyricColorMode: saved.lyricColorMode as never }),
          ...(typeof saved.lyricCustomColor === 'string' && { lyricCustomColor: saved.lyricCustomColor }),
          ...(typeof saved.lyricPosition === 'string' && { lyricPosition: saved.lyricPosition as never }),
          ...(bool(saved.ambientEnabled) !== undefined && { ambientEnabled: bool(saved.ambientEnabled) }),
          ...(num(saved.ambientIntensity) !== undefined && { ambientIntensity: num(saved.ambientIntensity) }),
          ...(typeof saved.ambientMode === 'string' && { ambientMode: saved.ambientMode as never }),
          ...(typeof saved.ambientColorMode === 'string' && { ambientColorMode: saved.ambientColorMode as never }),
          ...(bool(saved.ambientMotionArtwork) !== undefined && { ambientMotionArtwork: bool(saved.ambientMotionArtwork) }),
        }),
      subscribe: (onChange) => useLyricsSettings.subscribe(onChange),
    },
    {
      key: 'downloads',
      read: () => ({ ...useDownloadSettings.getState() }),
      hydrate: (saved) => {
        const quality = str(saved.quality);
        setDownloadSettings({
          ...(quality === 'auto' || quality === 'lossless' || quality === 'high' || quality === 'standard'
            ? { quality: quality as DownloadQuality }
            : {}),
          ...(bool(saved.downloadLyrics) !== undefined && { downloadLyrics: bool(saved.downloadLyrics) }),
          ...(bool(saved.downloadAnimatedArt) !== undefined && {
            downloadAnimatedArt: bool(saved.downloadAnimatedArt),
          }),
        });
      },
      subscribe: (onChange) => useDownloadSettings.subscribe(onChange),
    },
    {
      key: 'addons',
      read: () => {
        const s = useAddons.getState();
        return {
          playFromAddons: s.playFromAddons,
          directSourceStream: s.directSourceStream,
          lengthSlackSec: s.lengthSlackSec,
          playbackSource: s.playbackSource,
        };
      },
      hydrate: (saved) => {
        const s = useAddons.getState();
        const playFromAddons = bool(saved.playFromAddons);
        if (playFromAddons !== undefined) s.setPlayFromAddons(playFromAddons);
        const directSourceStream = bool(saved.directSourceStream);
        if (directSourceStream !== undefined) s.setDirectSourceStream(directSourceStream);
        const lengthSlackSec = num(saved.lengthSlackSec);
        if (lengthSlackSec !== undefined) s.setLengthSlackSec(lengthSlackSec);
        const playbackSource = str(saved.playbackSource);
        if (
          playbackSource === 'auto' ||
          playbackSource === 'monochrome' ||
          playbackSource === 'tidal' ||
          playbackSource === 'qobuz'
        ) {
          s.setPlaybackSource(playbackSource as PlaybackSource);
        }
      },
      subscribe: (onChange) => useAddons.subscribe(onChange),
    },
    {
      key: 'discord',
      read: () => {
        const s = useDiscordOptions.getState();
        return { options: s.options, showAudioQuality: s.showAudioQuality };
      },
      hydrate: (saved) => {
        const options = asObj(saved.options);
        if (options) {
          const activityType = str(options.activityType);
          const status = str(options.status);
          useDiscordOptions.getState().set({
            ...(activityType === 'listening' ||
            activityType === 'playing' ||
            activityType === 'watching' ||
            activityType === 'competing'
              ? { activityType }
              : {}),
            ...(status === 'online' || status === 'idle' || status === 'dnd' || status === 'invisible'
              ? { status }
              : {}),
            ...(bool(options.useDetails) !== undefined && { useDetails: bool(options.useDetails) }),
            ...(str(options.activityName) !== undefined && { activityName: str(options.activityName) }),
            ...(str(options.button1Text) !== undefined && { button1Text: str(options.button1Text) }),
            ...(bool(options.button1Visible) !== undefined && { button1Visible: bool(options.button1Visible) }),
            ...(str(options.button2Text) !== undefined && { button2Text: str(options.button2Text) }),
            ...(bool(options.button2Visible) !== undefined && { button2Visible: bool(options.button2Visible) }),
          });
        }
        const showAudioQuality = bool(saved.showAudioQuality);
        if (showAudioQuality !== undefined) useDiscordOptions.getState().setShowAudioQuality(showAudioQuality);
      },
      subscribe: (onChange) => useDiscordOptions.subscribe(onChange),
    },
  ];
}

export function startConfigSync(): (() => void) | undefined {
  if (!desktop?.config) return;
  const cfg = desktop.config;
  let cancelled = false;
  let loaded = false;

  const wired = sections().map((section) => {
    let dirty = false;
    let lastPushed = '';
    // Stores like the player's change constantly for non-settings reasons;
    // only a change in this section's own values counts as a user edit
    // that should win over the saved config.
    const initial = JSON.stringify(section.read());
    const push = () => {
      const value = section.read();
      const serialized = JSON.stringify(value);
      if (serialized === lastPushed) return;
      lastPushed = serialized;
      void cfg.set({ [section.key]: value });
    };
    const unsubscribe = section.subscribe(() => {
      if (JSON.stringify(section.read()) !== initial) dirty = true;
      if (loaded) push();
    });
    return {
      section,
      push,
      unsubscribe,
      get dirty() {
        return dirty;
      },
    };
  });

  void cfg
    .get()
    .then((saved) => {
      if (cancelled) return;
      const root = asObj(saved) ?? {};
      for (const entry of wired) {
        const savedSection = asObj(root[entry.section.key]);
        if (!entry.dirty && savedSection) entry.section.hydrate(savedSection);
      }
      loaded = true;
      // One push per section after hydration: fills in sections the file
      // didn't have, and records a control changed while loading.
      for (const entry of wired) entry.push();
    })
    .catch(() => {
      if (cancelled) return;
      loaded = true;
      for (const entry of wired) entry.push();
    });

  return () => {
    cancelled = true;
    for (const entry of wired) entry.unsubscribe();
  };
}
