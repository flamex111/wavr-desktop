import { useEffect } from 'react';
import { AudioWaveform } from 'lucide-react';
import { Select } from '@/components/Select';
import { ensureAddonsLoaded, PLAYBACK_SOURCES, useAddons, type PlaybackSource } from '@/addons/store';
import { settingsUi } from './settingsStyles';

/**
 * Playback Source (Settings › Playback and Addons): which lossless source a
 * song is upgraded from. Monochrome, Tidal and Qobuz are all built in;
 * Tidal/Qobuz may ask for a one-time verification in Settings › Addons.
 */
export function PlaybackSourceRow() {
  const playbackSource = useAddons((s) => s.playbackSource);
  const setPlaybackSource = useAddons((s) => s.setPlaybackSource);
  const playFromAddons = useAddons((s) => s.playFromAddons);
  useEffect(() => void ensureAddonsLoaded(), []);

  const detail =
    playbackSource === 'auto'
      ? 'Every enabled source is asked in order — Qobuz, Tidal and Monochrome lossless first. The regular stream plays the rest.'
      : playbackSource === 'monochrome'
        ? 'Only built-in Monochrome lossless is asked. Your addons, Tidal and Qobuz are skipped.'
        : `Built-in ${playbackSource === 'tidal' ? 'Tidal' : 'Qobuz'} lossless is asked first, then your addons that serve it. The other sources are skipped.`;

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
