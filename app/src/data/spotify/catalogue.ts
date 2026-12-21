import { create } from 'zustand';
import type { SpotifyCatalogEntry, SpotifyTrack } from '@wavr/shared/bridge';
import type { MusicItem } from '@/data/music/types';
import { useSpotifySignedIn } from '@/extension/useSpotifyAuth';

/**
 * "Spotify is the catalogue" (Android AppSettings.spotifyPrimaryCatalog,
 * default ON): Home, Search and Library come from Spotify; playback still
 * matches each Spotify row to its YouTube Music song, and Convert plays
 * the official video. Off = the old YouTube Music catalogue.
 */
const KEY = 'wavr:spotify-catalogue';
interface CatalogueState { on: boolean; setOn: (on: boolean) => void; }
export const useSpotifyCatalogue = create<CatalogueState>()((set) => ({
  on: localStorage.getItem(KEY) !== '0',
  setOn: (on) => { localStorage.setItem(KEY, on ? '1' : '0'); set({ on }); },
}));

/** Catalogue is only in force signed in, like Android (toggle && sp_dc). */
export function useCatalogueActive(): boolean {
  const on = useSpotifyCatalogue((s) => s.on);
  const signedIn = useSpotifySignedIn();
  return on && signedIn;
}

export function entryToItem(e: SpotifyCatalogEntry): MusicItem {
  return {
    kind: e.kind === 'playlist' ? 'spotify-playlist' : e.kind === 'album' ? 'spotify-album' : e.kind === 'artist' ? 'spotify-artist' : 'song',
    id: e.kind === 'track' ? `spotify:${e.id}` : e.id,
    title: e.title,
    subtitle: e.subtitle ?? '',
    artists: e.subtitle ? e.subtitle.split(', ').map((name) => ({ name, id: null })) : [],
    album: null, thumbnail: e.imageUrl, wide: false, durationSec: null, explicit: false,
  };
}

/**
 * A catalogue track entry as a matchable Spotify track (Home shelves carry
 * entries, not full tracks: no album/duration, the subtitle is the artist).
 * Null for non-tracks. Home used to drop track entries outright, so a
 * track-only shelf (Recently played and friends) vanished; as rows they
 * match to YouTube Music like Search's songs. Never play an entryToItem
 * track directly: its `spotify:<id>` id is not a YouTube videoId.
 */
export function entryToTrack(e: SpotifyCatalogEntry): SpotifyTrack | null {
  if (e.kind !== 'track') return null;
  return { id: e.id, title: e.title, artist: e.subtitle ?? '', album: null, durationMs: 0, imageUrl: e.imageUrl };
}
