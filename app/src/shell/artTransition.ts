import { useEffect, useRef, useState } from 'react';

/** How long a cover crossfade blend runs on track change. */
export const ART_TRANSITION_MS = 520;

/**
 * The previous cover, kept under the new one while it fades in, so a track
 * change blends instead of cutting. Returns null when there is nothing to
 * blend from: first cover, same cover, the transition switched off, or the
 * blend already finished. The caller renders the returned URL beneath the
 * current cover and fades the current one in over it.
 */
export function usePreviousArtwork(
  artworkUrl: string | null,
  enabled: boolean,
  durationMs: number = ART_TRANSITION_MS,
): string | null {
  const [previous, setPrevious] = useState<string | null>(null);
  const shownRef = useRef<string | null>(artworkUrl);

  useEffect(() => {
    const shown = shownRef.current;
    shownRef.current = artworkUrl;
    if (!enabled || !shown || shown === artworkUrl) {
      setPrevious(null);
      return;
    }
    setPrevious(shown);
    const timer = setTimeout(() => setPrevious(null), durationMs + 80);
    return () => clearTimeout(timer);
  }, [artworkUrl, enabled, durationMs]);

  return enabled ? previous : null;
}
