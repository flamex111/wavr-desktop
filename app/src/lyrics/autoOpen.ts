import { useEffect } from 'react';
import { usePlayer } from '@/state/player';
import { useUi } from '@/state/ui';

/**
 * Lyrics khud khule: a song starting (or resuming) opens the lyrics panel.
 * This lives with the lyrics, mounted by the side panel host, so it works
 * in the desktop app and on the website alike — it used to ride inside the
 * desktop Spotify-mirror effect, which silently took it away wherever that
 * API was absent. The full-screen player has its own lyrics column, and on
 * a narrow window the panel covers the whole screen, so neither is forced.
 */
export function useLyricsAutoOpen(): void {
  useEffect(() => {
    const open = () => {
      const ui = useUi.getState();
      if (ui.fullScreen || ui.sidePanel === 'lyrics') return;
      if (typeof window !== 'undefined' && window.innerWidth < 640) return;
      ui.setSidePanel('lyrics');
    };
    const { nowPlaying, status } = usePlayer.getState();
    if (nowPlaying && status === 'playing') open();
    return usePlayer.subscribe((state, before) => {
      if (state.nowPlaying?.videoId !== before.nowPlaying?.videoId || state.index !== before.index) {
        if (state.nowPlaying && (state.status === 'playing' || state.status === 'buffering')) open();
      } else if (
        state.nowPlaying &&
        state.status === 'playing' &&
        before.status !== 'playing' &&
        before.status !== 'buffering'
      ) {
        open();
      }
    });
  }, []);
}

