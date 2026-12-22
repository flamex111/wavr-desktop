import { useEffect } from 'react';
import { applyDynamicTheme, themeVarsFromTrio } from '@/lib/dynamicTheme';
import { cachedBackdropTrio, loadBackdropTrio } from '@/lib/meshPalette';
import { usePlayer } from '@/state/player';

/**
 * Song plays -> app theme follows the album art (like the phone).
 * Track changes cross-fade the colours; no track returns to the
 * opening ice/silver base theme. Pausing keeps the song's colours.
 */
export function useDynamicAlbumTheme(): void {
  const artworkUrl = usePlayer((s) => s.nowPlaying?.artworkUrl ?? null);
  const hasTrack = usePlayer((s) => s.nowPlaying !== null && s.status !== 'idle' && s.status !== 'error');
  const playing = usePlayer((s) => s.status === 'playing' || s.status === 'buffering');

  // Glass state for the whole UI (tokens.css): playing = translucent blur
  // gloss, idle/paused = black (dark) / white (light) glossy glass.
  useEffect(() => {
    document.documentElement.dataset.playback = playing ? 'playing' : 'idle';
  }, [playing]);

  useEffect(() => {
    const obs = new MutationObserver(() => {
      // Re-apply on Dark/Light toggle so theme actually changes, fast:
      // the 1.6 s cross-fade made the toggle look dead, and an uncached
      // trio left the old theme's inline vars over the new base.
      const darkNow = document.documentElement.dataset.theme === 'dark';
      if (hasTrack && artworkUrl) {
        const c = cachedBackdropTrio(artworkUrl);
        if (c) applyDynamicTheme(themeVarsFromTrio(c, darkNow), 350);
        else {
          applyDynamicTheme(null, 350);
          void loadBackdropTrio(artworkUrl)
            .then((trio) => applyDynamicTheme(themeVarsFromTrio(trio, document.documentElement.dataset.theme === 'dark'), 350))
            .catch(() => undefined);
        }
      } else {
        applyDynamicTheme(null, 350);
      }
    });
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => obs.disconnect();
  }, [artworkUrl, hasTrack]);

  useEffect(() => {
    if (!hasTrack || !artworkUrl) {
      applyDynamicTheme(null);
      return;
    }
    let cancelled = false;
    const dark = document.documentElement.dataset.theme === 'dark';
    const cached = cachedBackdropTrio(artworkUrl);
    if (cached) {
      applyDynamicTheme(themeVarsFromTrio(cached, dark));
      return;
    }
    loadBackdropTrio(artworkUrl)
      .then((trio) => {
        if (!cancelled) applyDynamicTheme(themeVarsFromTrio(trio, dark));
      })
      .catch(() => undefined); // unreadable art: keep current theme
    return () => {
      cancelled = true;
    };
  }, [artworkUrl, hasTrack]);
}
