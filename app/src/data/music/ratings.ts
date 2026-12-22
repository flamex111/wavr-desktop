import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { Track } from './types';

/**
 * The user's own 1-5 star rating per song, kept on this device.
 *
 * There was no 5-star rating in the desktop app at all: the only star was
 * FavoriteButton / Like, backed by YouTube Music's like and gated on a
 * YouTube sign-in (`useSignedIn`) that the desktop app deliberately does
 * not have (Spotify is its only login) — so no star ever showed. This
 * rating needs no account and works for Spotify-catalogue rows too.
 * Keyed by Spotify id when the row carries one (stable across the
 * YouTube match), else by videoId.
 */
export type StarRating = 1 | 2 | 3 | 4 | 5;

export function ratingKey(track: Pick<Track, 'videoId' | 'spotifyId'>): string {
  return track.spotifyId ? `spotify:${track.spotifyId}` : track.videoId;
}

interface RatingsState {
  ratings: Record<string, StarRating>;
  /** Set 1-5, or 0/null to clear. Tapping the current rating clears it (TrackMenu). */
  setRating: (key: string, rating: StarRating | 0 | null) => void;
}

export const useRatings = create<RatingsState>()(
  persist(
    (set) => ({
      ratings: {},
      setRating: (key, rating) =>
        set((s) => {
          const ratings = { ...s.ratings };
          if (!rating) delete ratings[key];
          else ratings[key] = rating;
          return { ratings };
        }),
    }),
    { name: 'wavr:star-ratings', version: 1 },
  ),
);

/** This track's rating, 0 when unrated. */
export function useTrackRating(track: Pick<Track, 'videoId' | 'spotifyId'>): number {
  const key = ratingKey(track);
  return useRatings((s) => s.ratings[key] ?? 0);
}
