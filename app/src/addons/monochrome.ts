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
  /** Answers shared while in flight and kept briefly, as the Tidal/Qobuz clients keep theirs: a repeat track must not pay search+stream again while opus races it. */
  private readonly searchCache = new Map<string, { at: number; answer: Promise<AddonTrack[]> }>();
  private readonly streamCache = new Map<string, { at: number; answer: Promise<AddonStream> }>();

  constructor() {
    super('https://tracks.monochrome.st');
  }
  override manifest(): Promise<AddonManifest> {
    return Promise.resolve({
      id: MONOCHROME_ID, name: 'Monochrome', version: '1',
      resources: ['search', 'stream'], settings: [],
      downloadsAllowed: true, requiresWavrAuth: false,
    });
  }
  override search(query: string): Promise<AddonTrack[]> {
    const held = this.searchCache.get(query);
    if (held && Date.now() - held.at < 10 * 60_000) return held.answer;
    const answer = this.searchNow(query);
    void answer.then((rows) => {
      if (!rows.length && this.searchCache.get(query)?.answer === answer) this.searchCache.delete(query);
    });
    this.searchCache.set(query, { at: Date.now(), answer });
    return answer;
  }

  private async searchNow(query: string): Promise<AddonTrack[]> {
    // Errors propagate: resolve.ts logs "Monochrome: search failed: <reason>".
    // Swallowing them into [] read as "Monochrome hasn't got the song".
    const rows = (await desktop?.monochrome?.search(query)) ?? [];
    return rows.flatMap((raw) => {
      const t = raw as Record<string, unknown>;
      if (t.playable === false) return [];
      const id = String(t.trackId ?? t.id ?? '');
      const title = String(t.title ?? '');
      if (!id || !title) return [];
      const artists = artistNamesOf(t);
      // Duration may arrive in seconds or milliseconds; reading seconds
      // as ms would make every row 0s long, and the strict same-runtime
      // match would then filter Monochrome out of every song.
      const rawDuration = typeof t.duration === 'number' ? t.duration : typeof t.durationSec === 'number' ? t.durationSec : 0;
      const durationSec = rawDuration > 3_600 ? Math.round(rawDuration / 1000) : Math.round(rawDuration);
      return [{
        id, title, artist: artists.join(', '), album: typeof t.album === 'string' ? t.album : '',
        durationSec: durationSec > 0 ? durationSec : null,
        artwork: typeof t.artwork === 'string' && t.artwork ? t.artwork : null,
        format: 'FLAC', audioQuality: 'LOSSLESS', streamURL: null,
        isDolbyAtmos: false, isHiRes: false,
      } satisfies AddonTrack];
    });
  }
  override stream(trackId: string): Promise<AddonStream> {
    const held = this.streamCache.get(trackId);
    if (held && Date.now() - held.at < 5 * 60_000) return held.answer;
    const answer = this.streamNow(trackId);
    void answer.then((stream) => {
      if (!stream.url && this.streamCache.get(trackId)?.answer === answer) this.streamCache.delete(trackId);
    });
    this.streamCache.set(trackId, { at: Date.now(), answer });
    return answer;
  }

  private async streamNow(trackId: string): Promise<AddonStream> {
    // The main process names the failure (verification closed, HTTP status,
    // not FLAC); carry its words instead of a generic "unavailable".
    let url: string | null = null;
    let error: string | null = null;
    try {
      url = (await desktop?.monochrome?.stream(trackId)) ?? null;
      if (!url) error = 'Monochrome session unavailable';
    } catch (e) {
      error = e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : String(e);
    }
    return {
      url: url ?? '', format: 'FLAC', qualityText: 'FLAC LOSSLESS',
      statedCodec: 'flac', statedContainer: 'flac', mimeType: 'audio/flac',
      transport: null, isEncrypted: false, sampleRateHz: null, bits: null,
      kbps: null, isDolbyAtmos: false,
      error: url ? null : error,
    };
  }
  override clearCompletedTrackCalls(): void {
    this.searchCache.clear();
    this.streamCache.clear();
  }
  override clear(): void {
    this.clearCompletedTrackCalls();
  }
}

/** Credited artists in whichever shape the search row carries them. */
function artistNamesOf(t: Record<string, unknown>): string[] {
  const fromList = (value: unknown): string[] =>
    Array.isArray(value)
      ? value.flatMap((a) =>
          typeof a === 'string'
            ? [a]
            : a && typeof a === 'object' && typeof (a as Record<string, unknown>).name === 'string'
              ? [String((a as Record<string, unknown>).name)]
              : [],
        )
      : [];
  const names = [...fromList(t.artistNames), ...fromList(t.artists)];
  if (!names.length && typeof t.artist === 'string' && t.artist) names.push(t.artist);
  return [...new Set(names.filter(Boolean))];
}
