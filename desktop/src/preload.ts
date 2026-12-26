import { contextBridge, ipcRenderer } from 'electron';
import {
  BRIDGE_CHANNEL,
  errorResponse,
  isBridgeRequest,
  type BridgeEvent,
  type BridgeEventMessage,
} from '@wavr/shared/bridge';

/**
 * The desktop app's half of the bridge's relay transport, the one the
 * Firefox extension's content script (extension/entrypoints/relay.content.ts)
 * provides: the page's window messages go to the main process over IPC, and
 * the answers and pushes come back as window messages. The page's own code
 * (detectExtension, relayBridge) is unchanged.
 *
 * It runs in an isolated world, so the page can't reach ipcRenderer.
 */

/**
 * Tells the site it's the desktop app (app/src/config.ts), so it doesn't
 * ask for the extension, and gives its Settings page the app's own settings
 * (app/src/desktop.ts).
 */
contextBridge.exposeInMainWorld('wavrDesktop', {
  platform: process.platform,
  deviceHeading: () => ipcRenderer.invoke('wavr-desktop:device-heading'),
  settings: {
    get: () => ipcRenderer.invoke('wavr-desktop:settings'),
    set: (change: unknown) => ipcRenderer.invoke('wavr-desktop:set-settings', change),
  },
  paths: {
    root: () => ipcRenderer.invoke('wavr-app:get-root'),
  },
  downloads: {
    save: (name: string, extension: string, bytes: Uint8Array) =>
      ipcRenderer.invoke('wavr-downloads:save', name, extension, bytes),
    saveLyrics: (name: string, extension: string, content: string) =>
      ipcRenderer.invoke('wavr-downloads:save-lyrics', name, extension, content),
    readLyrics: (path: string) => ipcRenderer.invoke('wavr-downloads:read-lyrics', path),
    saveAnimatedArt: (name: string, extension: string, bytes: Uint8Array) =>
      ipcRenderer.invoke('wavr-downloads:save-animated-art', name, extension, bytes),
    findAnimatedArt: (query: { songPath?: string | null; title?: string | null; artist?: string | null; album?: string | null }) =>
      ipcRenderer.invoke('wavr-downloads:find-animated-art', query),
    exists: (path: string) => ipcRenderer.invoke('wavr-downloads:exists', path),
    list: () => ipcRenderer.invoke('wavr-downloads:list'),
    remove: (path: string) => ipcRenderer.invoke('wavr-downloads:remove', path),
    reveal: (path: string | null) => ipcRenderer.invoke('wavr-downloads:reveal', path),
  },
  config: {
    get: () => ipcRenderer.invoke('wavr-config:get'),
    set: (patch: unknown) => ipcRenderer.invoke('wavr-config:set', patch),
  },
  playback: {
    get: () => ipcRenderer.invoke('wavr-playback:get'),
    set: (state: unknown) => ipcRenderer.invoke('wavr-playback:set', state),
    saveNow: (state: unknown) => ipcRenderer.send('wavr-playback:save-now', state),
    updateThumbar: (state: {
      hasTrack: boolean;
      playing: boolean;
      hasNext: boolean;
      shuffle: boolean;
      repeat: 'off' | 'all' | 'one';
    }) => ipcRenderer.send('wavr-playback:thumbar', state),
    onThumbarAction: (callback: (action: 'toggleShuffle' | 'previous' | 'togglePlay' | 'next' | 'cycleRepeat') => void) => {
      const handler = (_event: unknown, action: 'toggleShuffle' | 'previous' | 'togglePlay' | 'next' | 'cycleRepeat') =>
        callback(action);
      ipcRenderer.on('wavr-playback:thumbar-action', handler);
      return () => ipcRenderer.removeListener('wavr-playback:thumbar-action', handler);
    },
    updateTray: (state: {
      hasTrack: boolean;
      playing: boolean;
      hasNext: boolean;
      shuffle: boolean;
      repeat: 'off' | 'all' | 'one';
      muted: boolean;
      canRate: boolean;
      canRadio?: boolean;
      radioActive?: boolean;
      liked: boolean;
      title: string | null;
      artist: string | null;
      artworkUrl: string | null;
      lyricLine: string | null;
      lyricNext: string | null;
      /** The current line's words with timings, for word-by-word highlighting. */
      lyricWords?: { text: string; startMs: number; endMs: number }[] | null;
      /** Song position (ms) when this state was taken; the mini window clocks from here. */
      lyricPositionMs?: number | null;
      lyricPlaying?: boolean;
      positionMs?: number | null;
      durationMs?: number | null;
      lyricSentAt?: number | null;
    }) => ipcRenderer.send('wavr-playback:tray', state),
    onTrayAction: (
      callback: (
        action:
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
          | 'openSong',
      ) => void,
    ) => {
      const handler = (
        _event: unknown,
        action:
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
          | 'openSong',
      ) => callback(action);
      ipcRenderer.on('wavr-playback:tray-action', handler);
      return () => ipcRenderer.removeListener('wavr-playback:tray-action', handler);
    },
    onTraySeek: (callback: (fraction: number) => void) => {
      const handler = (_event: unknown, fraction: number) => callback(fraction);
      ipcRenderer.on('wavr-playback:tray-seek', handler);
      return () => ipcRenderer.removeListener('wavr-playback:tray-seek', handler);
    },
    onTrayRpc: (
      callback: (request: { id: number; type: 'getPlaylists' } | { id: number; type: 'addToPlaylist'; playlistId: string }) => void,
    ) => {
      const handler = (
        _event: unknown,
        request: { id: number; type: 'getPlaylists' } | { id: number; type: 'addToPlaylist'; playlistId: string },
      ) => callback(request);
      ipcRenderer.on('wavr-playback:tray-rpc', handler);
      return () => ipcRenderer.removeListener('wavr-playback:tray-rpc', handler);
    },
    sendTrayRpcResult: (result: {
      id: number;
      ok: boolean;
      playlists?: { playlistId: string; title: string }[];
      error?: string;
    }) => ipcRenderer.send('wavr-playback:tray-rpc-result', result),
  },
  connect: {
    snapshot: () => ipcRenderer.invoke('wavr-connect:snapshot'),
    set: (change: unknown) => ipcRenderer.invoke('wavr-connect:set', change),
    pair: (id: string) => ipcRenderer.invoke('wavr-connect:pair', id),
    cancelPairing: () => ipcRenderer.invoke('wavr-connect:cancel-pairing'),
    forget: (id: string) => ipcRenderer.invoke('wavr-connect:forget', id),
    rescan: () => ipcRenderer.invoke('wavr-connect:rescan'),
    send: (id: string, message: unknown) => ipcRenderer.invoke('wavr-connect:send', id, message),
    onEvent: (callback: (event: unknown) => void) => {
      const handler = (_event: unknown, value: unknown) => callback(value);
      ipcRenderer.on('wavr-connect:event', handler);
      return () => ipcRenderer.removeListener('wavr-connect:event', handler);
    },
  },
  updates: {
    snapshot: () => ipcRenderer.invoke('wavr-update:snapshot'),
    check: () => ipcRenderer.invoke('wavr-update:check'),
    download: () => ipcRenderer.invoke('wavr-update:download'),
    cancel: () => ipcRenderer.invoke('wavr-update:cancel'),
    install: () => ipcRenderer.invoke('wavr-update:install'),
    openRelease: () => ipcRenderer.invoke('wavr-update:open-release'),
    notes: () => ipcRenderer.invoke('wavr-update:notes'),
    onChange: (callback: (snapshot: unknown) => void) => {
      const handler = (_event: unknown, value: unknown) => callback(value);
      ipcRenderer.on('wavr-update:event', handler);
      return () => ipcRenderer.removeListener('wavr-update:event', handler);
    },
  },
  windowControls: {
    minimize: () => ipcRenderer.send('window:minimize'),
    maximize: () => ipcRenderer.send('window:maximize'),
    close: () => ipcRenderer.send('window:close'),
    // macOS only: its native traffic lights, hidden while the full-screen player covers the window.
    setVisible: (on: boolean) => ipcRenderer.send('window:set-buttons-visible', on),
  },
  window: {
    state: () => ipcRenderer.invoke('wavr-window:state'),
    setFullScreen: (on: boolean) => ipcRenderer.invoke('wavr-window:set-fullscreen', on),
    onStateChange: (callback: (state: { maximized: boolean; fullscreen: boolean; minimized?: boolean }) => void) => {
      const handler = (_event: unknown, value: { maximized: boolean; fullscreen: boolean; minimized?: boolean }) => callback(value);
      ipcRenderer.on('wavr-desktop:window-state', handler);
      return () => ipcRenderer.removeListener('wavr-desktop:window-state', handler);
    },
  },
  openExternal: (url: string) => ipcRenderer.send('wavr-desktop:open-external', url),
  // Discord presence outcome for Copy log (desktop/src/main.ts).
  discordStatus: () => ipcRenderer.invoke('wavr-discord:status'),
  monochrome: {
    search: (query: string) => ipcRenderer.invoke('wavr-monochrome:search', query),
    stream: (trackId: string) => ipcRenderer.invoke('wavr-monochrome:stream', trackId),
    verify: () => ipcRenderer.invoke('wavr-monochrome:verify'),
  },
  // Built-in Tidal/Qobuz lossless (lossless.ts): search/stream through the
  // broker session the main process holds, plus its one-time verification.
  lossless: {
    search: (provider: string, query: string) => ipcRenderer.invoke('wavr-lossless:search', provider, query),
    stream: (provider: string, trackId: string) => ipcRenderer.invoke('wavr-lossless:stream', provider, trackId),
    status: () => ipcRenderer.invoke('wavr-lossless:status'),
    verify: (provider: string) => ipcRenderer.invoke('wavr-lossless:verify', provider),
  },
  // Spotify play-count mirror (spotifyPlayMirror.ts): the renderer reports
  // the current track's Spotify URI, play/pause and seeks; the main
  // process plays the same track muted in a hidden Spotify window.
  spotifyMirror: {
    track: (track: { uri: string | null; playing: boolean; positionMs: number } | null) =>
      ipcRenderer.send('wavr-spotify-mirror:track', track),
    playState: (state: { playing: boolean; positionMs: number }) =>
      ipcRenderer.send('wavr-spotify-mirror:play-state', state),
    seek: (state: { positionMs: number }) => ipcRenderer.send('wavr-spotify-mirror:seek', state),
    stop: () => ipcRenderer.send('wavr-spotify-mirror:stop'),
    state: () => ipcRenderer.invoke('wavr-spotify-mirror:state'),
    setEnabled: (enabled: boolean) => ipcRenderer.invoke('wavr-spotify-mirror:set-enabled', enabled),
  },
  // Spotify Catchup (spotifyCatchup.ts): missed plays queue + toggles.
  spotifyCatchup: {
    state: () => ipcRenderer.invoke('wavr-spotify-catchup:state'),
    setEnabled: (enabled: boolean) => ipcRenderer.invoke('wavr-spotify-catchup:set-enabled', enabled),
    setMobileData: (enabled: boolean) => ipcRenderer.invoke('wavr-spotify-catchup:set-mobile-data', enabled),
    setLeaveOutAds: (enabled: boolean) => ipcRenderer.invoke('wavr-spotify-catchup:set-leave-out-ads', enabled),
    now: () => ipcRenderer.invoke('wavr-spotify-catchup:now'),
    remove: (id: string) => ipcRenderer.invoke('wavr-spotify-catchup:remove', id),
    removeAll: () => ipcRenderer.invoke('wavr-spotify-catchup:remove-all'),
    setMetered: (metered: boolean) => ipcRenderer.send('wavr-spotify-catchup:metered', metered),
  },
  // Bit-Perfect (WASAPI Exclusive) is Windows-only: elsewhere the page sees no bridge and keeps shared output.
  exclusiveAudio: process.platform !== 'win32' ? undefined : {
    supported: () => ipcRenderer.invoke('wavr-exclusive:supported'),
    capabilities: () => ipcRenderer.invoke('wavr-exclusive:capabilities'),
    listDevices: () => ipcRenderer.invoke('wavr-exclusive:devices'),
    state: () => ipcRenderer.invoke('wavr-exclusive:state'),
    start: (options: unknown) => ipcRenderer.invoke('wavr-exclusive:start', options),
    pause: () => ipcRenderer.invoke('wavr-exclusive:pause'),
    resume: () => ipcRenderer.invoke('wavr-exclusive:resume'),
    seek: (sec: number) => ipcRenderer.invoke('wavr-exclusive:seek', sec),
    stop: () => ipcRenderer.invoke('wavr-exclusive:stop'),
    onStateChange: (callback: (state: unknown) => void) => {
      const handler = (_event: unknown, state: unknown) => callback(state);
      ipcRenderer.on('wavr-exclusive:state', handler);
      return () => ipcRenderer.removeListener('wavr-exclusive:state', handler);
    },
  },
});

window.addEventListener('message', (event: MessageEvent) => {
  if (event.source !== window || event.origin !== location.origin) return;
  if (!isBridgeRequest(event.data)) return;
  const request = event.data;
  ipcRenderer
    .invoke('wavr-bridge:call', request)
    .then((response: unknown) => {
      if (response) window.postMessage(response, location.origin);
    })
    .catch((error: unknown) => window.postMessage(errorResponse(request.id, 'internal', String(error)), location.origin));
});

ipcRenderer.on('wavr-bridge:event', (_event, payload: BridgeEvent) => {
  const message: BridgeEventMessage = { channel: BRIDGE_CHANNEL, direction: 'event', payload };
  window.postMessage(message, location.origin);
});
