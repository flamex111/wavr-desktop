// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

let mockHeading: string | null = null;

vi.mock('@/desktop', async () => {
  const actual = await vi.importActual<typeof import('@/desktop')>('@/desktop');
  return {
    ...actual,
    getDesktopLogHeading: () => mockHeading,
  };
});

import { formatCopyLogText, formatStatusLogLines } from './TrackMenu';
import { trackLog, useTrackLog } from '@/playback/trackLog';
import { usePlayer } from '@/state/player';
import type { Track } from '@/data/music/types';

const sampleTrack: Track = {
  videoId: 'vid-log-1',
  title: 'Test Song',
  artists: [{ name: 'Test Artist', id: 'art-1' }],
  album: null,
  durationSec: 180,
  explicit: false,
  thumbnail: null,
  index: null,
  plays: null,
};

describe('formatCopyLogText', () => {
  beforeEach(() => {
    mockHeading = null;
    useTrackLog.getState().clear();
    usePlayer.setState({ nowPlaying: null });
  });

  it('prepends the desktop device heading when running in wavr Desktop', () => {
    mockHeading = '[WAVR DESKTOP Windows-11 (26300) | v1.11.0 | x64]';
    trackLog.i('loading at 0.0s', 'vid-log-1');

    const { text, lineCount } = formatCopyLogText(sampleTrack);
    const lines = text.split('\n');

    expect(lineCount).toBe(1);
    expect(lines[0]).toBe('[WAVR DESKTOP Windows-11 (26300) | v1.11.0 | x64]');
    expect(lines[1]).toBe('Test Song — Test Artist (vid-log-1)');
    expect(lines[2]).toContain('I loading at 0.0s');
  });

  it('status lines say Spotify mirror and Discord state plainly', async () => {
    const lines = await formatStatusLogLines();
    const text = lines.join('\n');
    expect(text).toContain('— Status —');
    expect(text).toContain('Spotify account:');
    expect(text).toContain('Spotify mirror:');
    expect(text).toContain('Discord:');
    expect(text).toContain('Album art:');
  });

  it('keeps the original heading format on web when desktop heading is absent', () => {
    trackLog.i('playing via VISIONOS', 'vid-log-1');

    const { text, lineCount } = formatCopyLogText(sampleTrack);
    const lines = text.split('\n');

    expect(lineCount).toBe(1);
    expect(lines[0]).toBe('Test Song — Test Artist (vid-log-1)');
    expect(lines[1]).toContain('I playing via VISIONOS');
  });
});
