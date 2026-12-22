import { useEffect } from 'react';
import { AudioWaveform } from 'lucide-react';
import { Select } from '@/components/Select';
import { ensureAddonsLoaded, PLAYBACK_SOURCES, useAddons, type PlaybackSource } from '@/addons/store';
import { settingsUi } from './settingsStyles';

/**
 * Playback Source (Settings › Playback and Addons): which lossless source a
 * song is upgraded from. Monochrome is built in; Tidal/Qobuz come through an
 * addon that serves them, so the detail says so instead of promising a
 * built-in that does not exist.
 */
export function PlaybackSourceRow() {
  const playbackSource = useAddons((s) => s.playbackSource);
  const setPlaybackSource = useAddons((s) => s.setPlaybackSource);
  const playFromAddons = useAddons((s) => s.playFromAddons);
  const ownAddons = useAddons((s) => s.sources.filter((source) => source.enabled).length);
  useEffect(() => void ensureAddonsLoaded(), []);

  const detail =
    playbackSource === 'auto'
      ? 'Every enabled addon is asked, then built-in Monochrome. YouTube Music plays the rest.'
      : playbackSource === 'monochrome'
        ? 'Only built-in Monochrome lossless is asked. Your addons are skipped.'
        : ownAddons
          ? `Only ${playbackSource === 'tidal' ? 'Tidal' : 'Qobuz'} is asked, through your addon. Monochrome is skipped.`
          : `${playbackSource === 'tidal' ? 'Tidal' : 'Qobuz'} needs an addon that serves it (Settings › Addons). Until one is added, YouTube Music plays.`;

  return (
    <label className={`${settingsUi.controlRow} ${playFromAddons ? '' : 'opacity-50'}`}>
      <span className={settingsUi.rowIcon} aria-hidden="true">
        <AudioWaveform size={18} />
      </span>
      <span className={settingsUi.rowText}>
        <span>Sources — Monochrome / Tidal / Qobuz</span>
        <span className={settingsUi.rowDetail}>{playFromAddons ? detail : 'Off while Play From Addons is off (Settings › Addons).'}</span>
      </span>
      <Select<PlaybackSource>
        label="Playback Source"
        value={playbackSource}
        options={PLAYBACK_SOURCES}
        onChange={setPlaybackSource}
      />
    </label>
  );
}
