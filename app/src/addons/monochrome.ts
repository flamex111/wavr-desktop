import { desktop } from '@/desktop';
import { AddonClient } from './client';
import type { AddonManifest, AddonStream, AddonTrack } from './models';

/**
 * Monochrome lossless as a built-in source (the phone's MonochromeProvider):
 * search + FLAC stream through the desktop main process, which mints the
 * Turnstile playback session and probes the fLaC magic. It races with the
 * user's addons in resolve.ts like any other source.
 */
export const MONOCHROME_ID = 'monochrome';

export class MonochromeClient extends AddonClient {
  constructor() {
    super('https://tracks.monochrome.st');
  }
  override manifest(): Promise<AddonManifest> {
    return Promise.resolve({
      id: MONOCHROME_ID, name: 'Monochrome', version: '1',
      resources: ['search', 'stream'], settings: [],
      downloadsAllowed: true, requiresBitChordAuth: false,
    });
  }
  override async search(query: string): Promise<AddonTrack[]> {
    const rows = (await desktop?.monochrome?.search(query).catch(() => [])) ?? [];
    return rows.flatMap((raw) => {
      const t = raw as Record<string, unknown>;
      if (t.playable === false) return [];
      const id = String(t.trackId ?? t.id ?? '');
      const title = String(t.title ?? '');
      if (!id || !title) return [];
      const artists = Array.isArray(t.artistNames) ? t.artistNames.filter((a) => typeof a === 'string') : [];
      const durationMs = typeof t.duration === 'number' ? t.duration : 0;
      return [{
        id, title, artist: artists.join(', '), album: '',
        durationSec: durationMs > 0 ? Math.round(durationMs / 1000) : null,
        artwork: typeof t.artwork === 'string' && t.artwork ? t.artwork : null,
        format: 'FLAC', audioQuality: 'LOSSLESS', streamURL: null,
        isDolbyAtmos: false, isHiRes: false,
      } satisfies AddonTrack];
    });
  }
  override async stream(trackId: string): Promise<AddonStream> {
    const url = (await desktop?.monochrome?.stream(trackId).catch(() => null)) ?? null;
    return {
      url: url ?? '', format: 'FLAC', qualityText: 'FLAC LOSSLESS',
      statedCodec: 'flac', statedContainer: 'flac', mimeType: 'audio/flac',
      transport: null, isEncrypted: false, sampleRateHz: null, bits: null,
      kbps: null, isDolbyAtmos: false,
      error: url ? null : 'Monochrome session unavailable',
    };
  }
  override clearCompletedTrackCalls(): void {}
  override clear(): void {}
}
