import { useMutation, useQuery } from '@tanstack/react-query';
import type { ConnectEvent, ConnectSnapshot, SessionMessage } from '@wavr/shared/connect';
import type { Track } from '@/data/music/types';
import type { QueueSource } from '@/playback/queue/timeline';
import { queryClient } from '@/lib/queryClient';

/**
 * The desktop app's own API (desktop/src/preload.ts), present only when
 * the site runs there. The bridge itself goes through window messages, as
 * with the extension; this is just the app's window behaviour.
 */
export interface DesktopSettings {
  /** Closing the window keeps wavr running in the system tray (the menu bar on macOS). */
  closeToTray: boolean;
  /** Show the floating mini player card when wavr is minimized. */
  miniPlayerEnabled?: boolean;
  /** Mini player frosted blur intensity in px (0–36). */
  miniBlur?: number;
  /** Mini player part 2: the separate transparent floating lyrics section. */
  miniLyrics?: boolean;
  /** Mini player shows only synced lyrics, no song card. */
  miniLyricsOnly?: boolean;
  /** Place lock: the mini player card and lyrics section cannot be dragged. */
  miniPlaceLocked?: boolean;
  /** Experimental Windows WASAPI Exclusive direct pass-through for external DACs / speakers. */
  bitPerfectAudio?: boolean;
  /** Specific WASAPI endpoint id, or null for automatic external output selection. */
  bitPerfectDeviceId?: string | null;
  /** When auto-selecting, only engage exclusive mode if an external DAC / speaker / headphone is active. */
  bitPerfectAutoExternalOnly?: boolean;
}

/** Bit-Perfect is Windows-only (WASAPI Exclusive). */
export type ExclusiveBackend = 'wasapi' | 'none';

export interface ExclusiveCapabilities {
  platform: string;
  osName: string;
  backend: ExclusiveBackend;
  backendLabel: string;
  decoderLabel: string;
  supported: boolean;
  reason?: string;
}

export interface ExclusiveOutputDevice {
  id: string;
  name: string;
  kind: string;
  enumerator: string;
  isDefault: boolean;
  isExternal: boolean;
  isBluetooth?: boolean;
  defaultSampleRateHz: number;
  defaultChannels: number;
  defaultBitDepth: number;
}

/** Returns true for Bluetooth audio endpoints, which always re-encode and cannot carry bit-perfect PCM. */
export function isBluetoothOutputDevice(
  device: Pick<ExclusiveOutputDevice, 'name' | 'enumerator' | 'isBluetooth'>,
): boolean {
  if (device.isBluetooth) return true;
  const enumerator = device.enumerator ?? '';
  const name = device.name ?? '';
  return /^bth/i.test(enumerator) || /bluetooth/i.test(enumerator) || /\bbluetooth\b/i.test(name) || /hands-free ag/i.test(name);
}

/** Excludes built-in/laptop speakers and Bluetooth devices from Bit-Perfect mode. */
export function isBitPerfectEligibleDevice(
  device: Pick<ExclusiveOutputDevice, 'name' | 'enumerator' | 'isExternal' | 'isBluetooth'>,
): boolean {
  return Boolean(device.isExternal) && !isBluetoothOutputDevice(device);
}

export interface ExclusiveAudioState {
  active: boolean;
  paused: boolean;
  ended: boolean;
  deviceLost: boolean;
  clockFlowing?: boolean;
  deviceId: string;
  deviceName: string;
  currentTimeSec: number;
  durationSec: number;
  sourceSampleRateHz: number;
  sourceBitDepth: number;
  sourceChannels: number;
  outputSampleRateHz: number;
  outputBitDepth: number;
  outputContainerBits: number;
  bufferFrames: number;
  latencyMs: number;
  error: string;
}

export interface ExclusiveStartResult {
  ok: boolean;
  error: string;
  fallbackReason?: string;
  state: ExclusiveAudioState;
}

export interface SavedPlayback {
  accountId: string | null;
  track: Track;
  aliasVideoIds?: string[];
  recentVideoIds?: string[];
  positionSec: number;
  durationSec: number;
  source: QueueSource | null;
  lastYtVideoId?: string | null;
  savedAt: number;
}

interface WindowControls {
  minimize(): void;
  maximize(): void;
  close(): void;
  /** macOS only: shows or hides the native traffic lights (an older shell may lack it). */
  setVisible?(on: boolean): void;
}

interface DesktopWindow {
  state(): Promise<{ maximized: boolean; fullscreen: boolean; minimized?: boolean }>;
  setFullScreen(on: boolean): Promise<boolean>;
  onStateChange?(callback: (state: { maximized: boolean; fullscreen: boolean; minimized?: boolean }) => void): () => void;
}

export type ThumbarAction = 'toggleShuffle' | 'previous' | 'togglePlay' | 'next' | 'cycleRepeat';
export type TrayAction =
  | 'togglePlay'
  | 'previous'
  | 'next'
  | 'toggleShuffle'
  | 'cycleRepeat'
  | 'repeatOff'
  | 'repeatAll'
  | 'repeatOne'
  | 'toggleMute'
  | 'toggleLike'
  | 'startRadio'
  | 'openArtist'
  | 'openSong';

export interface ThumbarState {
  hasTrack: boolean;
  playing: boolean;
  hasNext: boolean;
  shuffle: boolean;
  repeat: 'off' | 'all' | 'one';
}

export interface TrayState extends ThumbarState {
  muted: boolean;
  canRate: boolean;
  canRadio?: boolean;
  radioActive?: boolean;
  liked: boolean;
  title: string | null;
  artist: string | null;
  artworkUrl: string | null;
  /** Synced lyric being sung now / next, for the floating lyrics section. */
  lyricLine: string | null;
  lyricNext: string | null;
  /** The current line's words with timings, for word-by-word highlighting. */
  lyricWords?: { text: string; startMs: number; endMs: number }[] | null;
  /** Song position (ms) when this state was taken; the mini window clocks from here. */
  lyricPositionMs?: number | null;
  lyricPlaying?: boolean;
  /** Playback progress position (ms) and total duration (ms) for the mini-player seek bar. */
  positionMs?: number | null;
  durationMs?: number | null;
  lyricSentAt?: number | null;
  /** Mini-player cover crossfade on track change (Appearance setting). */
  miniArtTransition?: boolean;
  /** Text shadow behind the floating lyrics overlay (Desktop setting). */
  lyricShadow?: boolean;
  lyricStyle?: string;
  lyricScale?: number;
  lyricColorMode?: string;
  lyricCustomColor?: string;
  lyricPosition?: string;
  ambientEnabled?: boolean;
  ambientIntensity?: number;
}

export interface TrayPlaylistOption {
  playlistId: string;
  title: string;
}

export type TrayRpcRequest =
  | { id: number; type: 'getPlaylists' }
  | { id: number; type: 'addToPlaylist'; playlistId: string };

export type TrayRpcResult = {
  id: number;
  ok: boolean;
  playlists?: TrayPlaylistOption[];
  error?: string;
};

export interface ListedDownloadFile {
  path: string;
  fileName: string;
  stem: string;
  ext: string;
  sizeBytes: number;
  mtimeMs: number;
  lyricsExt: 'ttml' | 'lrc' | null;
  animatedArtExt: string | null;
  title?: string | null;
  artist?: string | null;
  album?: string | null;
  durationSec?: number;
  hasCover?: boolean;
  coverUrl?: string | null;
}

interface DesktopApi {
  platform: string;
  deviceHeading?: () => Promise<string | null>;
  settings: {
    get(): Promise<DesktopSettings>;
    set(change: Partial<DesktopSettings>): Promise<DesktopSettings>;
  };
  paths?: {
    root(): Promise<string>;
  };
  downloads?: {
    /** Saves into Music/wavr/songs; the full path, or null when refused. */
    save(name: string, extension: string, bytes: Uint8Array): Promise<string | null>;
    /** Saves lyrics (`.ttml` or `.lrc`) into Music/wavr/lyrics; the full path, or null when refused. */
    saveLyrics?(name: string, extension: 'ttml' | 'lrc', content: string): Promise<string | null>;
    /** Reads sidecar lyrics (`.ttml` or `.lrc`) saved in Music/wavr/lyrics for a downloaded track path. */
    readLyrics?(path: string): Promise<{ ext: 'ttml' | 'lrc'; content: string } | null>;
    /** Saves animated cover art (`.mp4` / `.ts`) into Music/wavr/thumbnails; the full path, or null when refused. */
    saveAnimatedArt?(name: string, extension: string, bytes: Uint8Array): Promise<string | null>;
    /** Looks up saved animated art in Music/wavr/thumbnails by song path, album, or title/artist. */
    findAnimatedArt?(query: {
      songPath?: string | null;
      title?: string | null;
      artist?: string | null;
      album?: string | null;
    }): Promise<{ fileName: string; ext: string; url: string } | null>;
    /** Whether a saved song file still exists on disk. */
    exists?(path: string): Promise<boolean>;
    /** Lists saved songs on disk inside Music/wavr/songs. */
    list?(): Promise<ListedDownloadFile[]>;
    /** Removes a saved song file (and matching sidecar lyrics) from disk. */
    remove?(path: string): Promise<boolean>;
    /** Shows a saved file in the file manager (the songs folder, given null). */
    reveal(path: string | null): Promise<boolean>;
  };
  config?: {
    get(): Promise<Record<string, unknown>>;
    set(patch: Record<string, unknown>): Promise<Record<string, unknown>>;
  };
  playback?: {
    get(): Promise<SavedPlayback | null>;
    set(state: SavedPlayback): Promise<SavedPlayback | null>;
    saveNow(state: SavedPlayback): void;
    updateThumbar?(state: ThumbarState): void;
    onThumbarAction?(callback: (action: ThumbarAction) => void): () => void;
    updateTray?(state: TrayState): void;
    onTrayAction?(callback: (action: TrayAction) => void): () => void;
    onTraySeek?(callback: (fraction: number) => void): () => void;
    onTrayRpc?(callback: (request: TrayRpcRequest) => void): () => void;
    sendTrayRpcResult?(result: TrayRpcResult): void;
  };
  windowControls?: WindowControls;
  window?: DesktopWindow;
  openExternal?(url: string): void;
  companion?: {
    getDevice(): Promise<{ serial: string; model: string } | null>;
    connect(serial: string): Promise<{ ok: boolean; error?: string }>;
    onDevice(callback: (device: { serial: string; model: string } | null) => void): () => void;
  };
  /** Discord presence outcome for Copy log (desktop/src/main.ts). */
  discordStatus?(): Promise<DiscordDesktopStatus | null>;
  monochrome?: {
    search(query: string): Promise<unknown[]>;
    stream(trackId: string): Promise<string | null>;
    verify(): Promise<{ ok: boolean; error?: string }>;
  };
  /** Built-in Tidal/Qobuz lossless (desktop/src/lossless.ts): the broker session stays in the main process. */
  lossless?: {
    search(provider: LosslessProviderId, query: string): Promise<LosslessSearchResult>;
    stream(provider: LosslessProviderId, trackId: string): Promise<LosslessStreamResult>;
    status(): Promise<LosslessStatus | null>;
    verify(provider: LosslessProviderId): Promise<LosslessStatus | null>;
  };
  /** Spotify play-count mirror (desktop/src/spotifyPlayMirror.ts). */
  spotifyMirror?: {
    track(
      track: {
        uri: string | null;
        playing: boolean;
        positionMs: number;
        title?: string;
        artist?: string;
        durationMs?: number;
      } | null,
    ): void;
    playState(state: { playing: boolean; positionMs: number }): void;
    seek(state: { positionMs: number }): void;
    stop(): void;
    state(): Promise<SpotifyMirrorSnapshot | null>;
    setEnabled(enabled: boolean): Promise<SpotifyMirrorSnapshot | null>;
  };
  /** Spotify Catchup (desktop/src/spotifyCatchup.ts). */
  spotifyCatchup?: {
    state(): Promise<SpotifyCatchupSnapshot | null>;
    setEnabled(enabled: boolean): Promise<SpotifyCatchupSnapshot | null>;
    setMobileData(enabled: boolean): Promise<SpotifyCatchupSnapshot | null>;
    setLeaveOutAds(enabled: boolean): Promise<SpotifyCatchupSnapshot | null>;
    now(): Promise<SpotifyCatchupSnapshot | null>;
    remove(id: string): Promise<SpotifyCatchupSnapshot | null>;
    removeAll(): Promise<SpotifyCatchupSnapshot | null>;
    setMetered(metered: boolean): void;
  };
  exclusiveAudio?: {
    supported(): Promise<boolean>;
    capabilities?(): Promise<ExclusiveCapabilities | null>;
    listDevices(): Promise<ExclusiveOutputDevice[]>;
    state(): Promise<ExclusiveAudioState | null>;
    start(options: {
      path?: string;
      url?: string;
      bytes?: Uint8Array;
      deviceId?: string | null;
      autoExternalOnly?: boolean;
      startSec?: number;
      paused?: boolean;
    }): Promise<ExclusiveStartResult | null>;
    pause(): Promise<void>;
    resume(): Promise<void>;
    seek(sec: number): Promise<void>;
    stop(): Promise<void>;
    onStateChange(callback: (state: ExclusiveAudioState) => void): () => void;
  };
  /** Software updates from the app's GitHub releases (desktop/src/updates.ts). */
  updates?: {
    snapshot(): Promise<UpdateSnapshot | null>;
    check(): Promise<UpdateSnapshot | null>;
    download(): Promise<void>;
    cancel(): Promise<void>;
    install(): Promise<boolean>;
    openRelease(): Promise<void>;
    /** The running version's own release notes (GitHub), for the version number's "What's new". */
    notes?(): Promise<{ version: string; notes: string | null; releaseUrl: string | null } | null>;
    onChange(callback: (snapshot: UpdateSnapshot) => void): () => void;
  };
  /** wavr Connect: phones running wavr on this network (desktop/src/connect). */
  connect?: {
    snapshot(): Promise<ConnectSnapshot | null>;
    set(change: { enabled?: boolean; name?: string | null; form?: 'laptop' | 'desktop' }): Promise<ConnectSnapshot | null>;
    pair(id: string): Promise<void>;
    cancelPairing(): Promise<void>;
    forget(id: string): Promise<void>;
    rescan(): Promise<void>;
    send(id: string, message: SessionMessage): Promise<boolean>;
    onEvent(callback: (event: ConnectEvent) => void): () => void;
  };
}

/** A release of flamex111/wavr-desktop newer than this app (desktop/src/updateRelease.ts). */
export interface AvailableUpdate {
  version: string;
  releaseUrl: string;
  notes: string | null;
  asset: { name: string; url: string; size: number | null; sha256: string | null } | null;
}

export type UpdateDownload =
  | { state: 'idle' }
  | { state: 'downloading'; fraction: number | null }
  | { state: 'ready' }
  | { state: 'failed'; message: string };

/** Where software updates stand (desktop/src/updates.ts). */
export interface UpdateSnapshot {
  currentVersion: string;
  available: AvailableUpdate | null;
  download: UpdateDownload;
  /** How Install works here: nsis (Windows), dmg (macOS), appimage or deb (Linux). */
  installKind: 'nsis' | 'dmg' | 'appimage' | 'deb';
}

/** Where the Spotify play-count mirror stands (desktop/src/spotifyPlayMirror.ts). */
export interface SpotifyMirrorSnapshot {
  enabled: boolean;
  status: 'off' | 'needs-login' | 'idle' | 'loading' | 'counting' | 'paused' | 'error';
  uri: string | null;
  landed: boolean;
  ad: boolean;
  lastError: string | null;
  /** Why it has not landed (desktop/src/spotifyPlayMirror.ts); older builds omit it. */
  reason?: string | null;
  drmSupported?: boolean | null;
  spDcPresent?: boolean | null;
  spKeyPresent?: boolean | null;
  pageReady?: boolean;
  deviceRegistered?: boolean;
  starts?: number;
  pageUri?: string | null;
  pagePaused?: boolean | null;
  pageActive?: boolean | null;
}

/** Built-in lossless providers (desktop/src/lossless.ts). */
export type LosslessProviderId = 'tidal' | 'qobuz';

export interface LosslessTrackRow {
  id: string;
  title: string;
  artist: string;
  album: string | null;
  durationSec: number | null;
  artwork: string | null;
  explicit: boolean;
}

export interface LosslessSearchResult {
  tracks: LosslessTrackRow[];
  error: string | null;
  needsVerify: boolean;
}

export interface LosslessStreamResult {
  url: string | null;
  transport: 'dash' | null;
  codec: string | null;
  sampleRateHz: number | null;
  bitDepth: number | null;
  error: string | null;
  needsVerify: boolean;
}

export interface LosslessProviderStatus {
  verified: boolean;
  captchaRequired: boolean;
  expiresAtMs: number | null;
}

export type LosslessStatus = Record<LosslessProviderId, LosslessProviderStatus>;

/** Where Discord presence stands on desktop (desktop/src/main.ts). */
export interface DiscordDesktopStatus {
  localRpcConnected: boolean;
  gatewayCard: boolean;
  lastPresence: {
    route: 'local-rpc' | 'gateway' | 'off' | 'cleared' | 'none' | 'spotify';
    track: string | null;
    at: string;
  } | null;
}

export const desktop: DesktopApi | null =
  typeof window !== 'undefined' ? ((window as { wavrDesktop?: DesktopApi }).wavrDesktop ?? null) : null;

let cachedDeviceHeading: { api: DesktopApi; heading: string } | null = null;

/** Fetches and caches the desktop OS/version log heading from the Electron main process. */
export async function warmDesktopLogHeading(api: DesktopApi | null = desktop): Promise<string | null> {
  if (!api?.deviceHeading) return null;
  const heading = await api.deviceHeading().catch(() => null);
  if (heading) cachedDeviceHeading = { api, heading };
  return heading;
}

if (desktop?.deviceHeading) {
  void warmDesktopLogHeading(desktop);
}

/** Returns `[WAVR DESKTOP ...]` for copied logs on desktop, or null in plain web browsers. */
export function getDesktopLogHeading(api: DesktopApi | null = desktop): string | null {
  if (!api) return null;
  if (cachedDeviceHeading?.api === api) return cachedDeviceHeading.heading;
  const os =
    api.platform === 'win32'
      ? 'Windows'
      : api.platform === 'darwin'
        ? 'macOS'
        : api.platform === 'linux'
          ? 'Linux'
          : api.platform;
  return `[WAVR DESKTOP ${os}]`;
}

/** Resets cached heading; intended for unit tests. */
export function resetDesktopLogHeadingForTests(): void {
  cachedDeviceHeading = null;
}

export const desktopSettingsKey = ['desktop', 'settings'] as const;
const settingsKey = desktopSettingsKey;
const exclusiveSupportedKey = ['desktop', 'exclusiveSupported'] as const;
const exclusiveCapabilitiesKey = ['desktop', 'exclusiveCapabilities'] as const;
export const exclusiveDevicesKey = ['desktop', 'exclusiveDevices'] as const;

/**
 * Bit-Perfect is hidden for now: Settings → Playback leaves out its section,
 * and the app reads the setting as off everywhere, so nobody is left with it
 * switched on and no way to switch it off. The saved choice is kept in the
 * desktop settings file; set this back to false to bring it all back.
 */
export const BIT_PERFECT_HIDDEN = true;

function withHiddenFeatures(settings: DesktopSettings | null): DesktopSettings | null {
  return settings && BIT_PERFECT_HIDDEN ? { ...settings, bitPerfectAudio: false } : settings;
}

const fetchDesktopSettings = async () => withHiddenFeatures(await desktop!.settings.get());

export function useDesktopSettings() {
  return useQuery({ queryKey: settingsKey, queryFn: fetchDesktopSettings, enabled: !!desktop, staleTime: Infinity });
}

export function getCachedDesktopSettings(): DesktopSettings | null {
  return queryClient.getQueryData<DesktopSettings>(settingsKey) ?? null;
}

export async function loadDesktopSettings(): Promise<DesktopSettings | null> {
  if (!desktop?.settings) return null;
  if (desktop.exclusiveAudio?.capabilities) {
    void queryClient
      .ensureQueryData({
        queryKey: exclusiveCapabilitiesKey,
        queryFn: async () => (await desktop!.exclusiveAudio!.capabilities!()) ?? fallbackExclusiveCapabilities(),
        staleTime: Infinity,
      })
      .catch(() => {});
  }
  const cached = getCachedDesktopSettings();
  if (cached) return cached;
  return queryClient.ensureQueryData({ queryKey: settingsKey, queryFn: fetchDesktopSettings, staleTime: Infinity }).catch(() => null);
}

export function useExclusiveSupported() {
  return useQuery({
    queryKey: exclusiveSupportedKey,
    queryFn: () => desktop!.exclusiveAudio!.supported(),
    enabled: Boolean(desktop?.exclusiveAudio),
    staleTime: Infinity,
  });
}

export function fallbackExclusiveCapabilities(platform = desktop?.platform ?? null): ExclusiveCapabilities {
  switch (platform) {
    case 'win32':
      return {
        platform: 'win32',
        osName: 'Windows',
        backend: 'wasapi',
        backendLabel: 'WASAPI Exclusive',
        decoderLabel: 'Windows Media Foundation (Native)',
        supported: false,
      };
    default:
      return {
        platform: platform ?? 'unknown',
        osName: platform ?? 'Desktop',
        backend: 'none',
        backendLabel: 'Native Exclusive Audio',
        decoderLabel: 'Chromium Media Engine',
        supported: false,
      };
  }
}

export function useExclusiveCapabilities() {
  return useQuery({
    queryKey: exclusiveCapabilitiesKey,
    queryFn: async () => (await desktop!.exclusiveAudio!.capabilities?.()) ?? fallbackExclusiveCapabilities(),
    enabled: Boolean(desktop?.exclusiveAudio),
    staleTime: Infinity,
  });
}

export function getCachedExclusiveCapabilities(): ExclusiveCapabilities {
  return queryClient.getQueryData<ExclusiveCapabilities>(exclusiveCapabilitiesKey) ?? fallbackExclusiveCapabilities();
}

export function useExclusiveDevices(enabled = true) {
  return useQuery({
    queryKey: exclusiveDevicesKey,
    queryFn: () => desktop!.exclusiveAudio!.listDevices(),
    enabled: Boolean(desktop?.exclusiveAudio) && enabled,
    refetchInterval: 4000,
  });
}

/** True when Bit-Perfect is enabled and at least one eligible external DAC/output is active or selected, bypassing OS mixing/Crossfade/Automix. */
export function isBitPerfectBypassActive({
  bitPerfectAudio,
  supported,
  exclusiveActive,
  deviceId,
  devices,
}: {
  bitPerfectAudio: boolean;
  supported: boolean;
  exclusiveActive: boolean;
  deviceId: string | null | undefined;
  devices: readonly ExclusiveOutputDevice[];
}): boolean {
  if (!bitPerfectAudio || !supported) return false;
  if (exclusiveActive) return true;
  const eligible = devices.filter(isBitPerfectEligibleDevice);
  return deviceId ? eligible.some((d) => d.id === deviceId) : eligible.length > 0;
}

export function useBitPerfectBypass(exclusiveActive: boolean): boolean {
  const settings = useDesktopSettings();
  const capabilities = useExclusiveCapabilities();
  const exclusiveSupported = useExclusiveSupported();
  const supported = Boolean(
    desktop?.exclusiveAudio &&
      (capabilities.data?.backend ?? 'none') !== 'none' &&
      exclusiveSupported.data,
  );
  const devices = useExclusiveDevices(supported && Boolean(settings.data?.bitPerfectAudio));
  return isBitPerfectBypassActive({
    bitPerfectAudio: Boolean(settings.data?.bitPerfectAudio),
    supported,
    exclusiveActive,
    deviceId: settings.data?.bitPerfectDeviceId ?? null,
    devices: devices.data ?? [],
  });
}

export function useSetDesktopSettings() {
  return useMutation({
    mutationFn: (change: Partial<DesktopSettings>) => desktop!.settings.set(change),
    onMutate: (change) => {
      const before = queryClient.getQueryData<DesktopSettings>(settingsKey);
      if (before) queryClient.setQueryData(settingsKey, { ...before, ...change });
      return before;
    },
    onSuccess: (settings) => queryClient.setQueryData(settingsKey, withHiddenFeatures(settings)),
    onError: (_error, _change, before) => before && queryClient.setQueryData(settingsKey, before),
  });
}

export interface SpotifyCatchupEntry {
  id: string;
  track: string;
  title: string;
  artist: string;
  startedAt: number;
  durationMs: number;
  segments: { startMs: number; endMs: number }[];
  reason: string;
  attempts: number;
}

export interface SpotifyCatchupSnapshot {
  enabled: boolean;
  mobileData: boolean;
  leaveOutAds: boolean;
  pending: SpotifyCatchupEntry[];
  recent: {
    id: string;
    track: string;
    title: string;
    artist: string;
    listenedMs: number;
    sentMs: number;
    doneAt: number;
    outcome: 'sent' | 'partial' | 'unavailable';
  }[];
  sentCount: number;
  running: { title: string; artist: string; heardMs: number; targetMs: number; number: number; total: number } | null;
  blocker: string | null;
}
