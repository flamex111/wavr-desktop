import { contextBridge, ipcRenderer } from 'electron';

export type TrayPopupAction =
  | 'togglePlay'
  | 'previous'
  | 'next'
  | 'toggleShuffle'
  | 'cycleRepeat'
  | 'toggleMute'
  | 'toggleLike'
  | 'startRadio'
  | 'openArtist'
  | 'openSong'
  | 'show'
  | 'hide'
  | 'quit';

contextBridge.exposeInMainWorld('wavrTray', {
  getState: () => ipcRenderer.invoke('wavr-tray:get-state'),
  onState: (callback: (state: unknown) => void) => {
    const handler = (_event: unknown, state: unknown) => callback(state);
    ipcRenderer.on('wavr-tray:state', handler);
    return () => ipcRenderer.removeListener('wavr-tray:state', handler);
  },
  onReset: (callback: () => void) => {
    const handler = () => callback();
    ipcRenderer.on('wavr-tray:reset', handler);
    return () => ipcRenderer.removeListener('wavr-tray:reset', handler);
  },
  getPlaylists: () => ipcRenderer.invoke('wavr-tray:get-playlists'),
  addToPlaylist: (playlistId: string) => ipcRenderer.invoke('wavr-tray:add-to-playlist', playlistId),
  sendAction: (action: TrayPopupAction) => ipcRenderer.send('wavr-tray:action', action),
  seek: (fraction: number) => ipcRenderer.send('wavr-tray:seek', fraction),
  resize: (height: number) => ipcRenderer.send('wavr-tray:resize', height),
  dismiss: () => ipcRenderer.send('wavr-tray:dismiss'),
  togglePlaceLock: () => ipcRenderer.send('wavr-tray:toggle-place-lock'),
  toggleLyrics: () => ipcRenderer.send('wavr-tray:toggle-lyrics'),
});
