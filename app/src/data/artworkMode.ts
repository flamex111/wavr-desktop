import { create } from 'zustand';
import { persist } from 'zustand/middleware';

/**
 * Album art choice from the player's menu (the phone's animated-clip row):
 * 'animated' shows Apple Music's moving cover first, Spotify Canvas as the
 * fallback; 'static' keeps the still sleeve. This only gates what is shown —
 * the clip lookup still runs, so the menu can honestly say whether an
 * animated clip exists for the song and switching back is instant.
 */
export type ArtworkMode = 'animated' | 'static';

export const useArtworkMode = create<{
  mode: ArtworkMode;
  setMode: (mode: ArtworkMode) => void;
}>()(
  persist(
    (set) => ({
      mode: 'animated',
      setMode: (mode) => set({ mode }),
    }),
    {
      name: 'wavr:artwork-mode',
      version: 2,
      // v1 could persist 'static' from an old default/config sync; animated
      // is the default (Krishna, 25 Dec), so the upgrade lands on animated
      // once and a later explicit Static choice (v2) is respected.
      migrate: () => ({ mode: 'animated' }) as { mode: ArtworkMode; setMode: (mode: ArtworkMode) => void },
    },
  ),
);
