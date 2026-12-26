import { AudioLines, AudioWaveform, Cloud, Monitor, Radio } from 'lucide-react';
import type { ReactNode } from 'react';
import { NOTEBURNER_SOURCE, OFFICIAL_VIDEO_ID, useAddons } from '@/addons/store';
import { Toggle } from './IntegrationSettings';
import { settingsUi } from './settingsStyles';

/**
 * The built-in sources, in the order Auto asks them (Settings › Playback).
 * Each toggle is `sourceEnabled` in the addons store (missing = on), so a
 * source switched off here is never asked. NoteBurner has no backend yet —
 * it is served by a server whose link wavr does not have — so its row is
 * shown disabled with the reason, never as a working toggle.
 */
const SOURCE_ROWS: { id: string; label: string; detail: string; icon: ReactNode }[] = [
  { id: 'qobuz', label: 'Qobuz Hi-Res', detail: 'Built-in hi-res lossless · FLAC', icon: <AudioWaveform size={18} /> },
  { id: 'tidal', label: 'Tidal Hi-Res', detail: 'Built-in hi-res lossless · FLAC', icon: <AudioWaveform size={18} /> },
  { id: 'monochrome', label: 'Monochrome Hi-Res', detail: 'Built-in lossless · FLAC · runs silently; verify once in Settings > Addons if needed', icon: <AudioWaveform size={18} /> },
  // NoteBurner sits between Monochrome and JioSaavn in the list; its row is
  // rendered separately below because it cannot be switched on.
  { id: 'jiosaavn', label: 'JioSaavn', detail: 'Built-in · up to 320 kbps', icon: <Radio size={18} /> },
  {
    id: OFFICIAL_VIDEO_ID,
    label: 'Official video',
    detail: 'The artist’s official music video, when a song has one',
    icon: <Monitor size={18} />,
  },
  { id: 'soundcloud', label: 'SoundCloud', detail: 'Built-in · 128 kbps MP3', icon: <Cloud size={18} /> },
];

export function SourcesSection() {
  const sourceEnabled = useAddons((s) => s.sourceEnabled);
  const setSourceEnabled = useAddons((s) => s.setSourceEnabled);
  const playFromAddons = useAddons((s) => s.playFromAddons);

  const row = ({ id, label, detail, icon }: (typeof SOURCE_ROWS)[number]) => (
    <Toggle
      key={id}
      label={label}
      detail={detail}
      icon={icon}
      checked={sourceEnabled[id] !== false}
      onChange={(on) => setSourceEnabled(id, on)}
    />
  );

  return (
    <>
      <h2 className={settingsUi.sectionHeader}>Sources</h2>
      <section className={settingsUi.group}>
        {SOURCE_ROWS.slice(0, 3).map(row)}
        <Toggle
          label={NOTEBURNER_SOURCE.label}
          detail={`${NOTEBURNER_SOURCE.detail} · Needs a server link — not set up yet`}
          icon={<AudioLines size={18} />}
          checked={false}
          disabled
          onChange={() => undefined}
        />
        {SOURCE_ROWS.slice(3).map(row)}
      </section>
      <p className={settingsUi.footer}>
        In Auto, sources are asked in this order and a source switched off is never asked.
        {playFromAddons ? '' : ' Play From Addons is off (Settings › Addons), so no source is asked right now.'}
      </p>
    </>
  );
}
