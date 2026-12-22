import { desktop, type LosslessProviderId, type LosslessStatus } from '@/desktop';
import { AddonClient } from './client';
import type { AddonManifest, AddonStream, AddonTrack } from './models';

/**
 * Built-in Tidal and Qobuz lossless (the phone's LosslessProviders): search
 * and FLAC stream through the desktop main process (desktop/src/lossless.ts),
 * which holds the broker session and its one-time verification. They race
 * with the user's addons and Monochrome in resolve.ts like any other source.
 */
export const TIDAL_ID = 'tidal';
export const QOBUZ_ID = 'qobuz';
export const BUILT_IN_IDS = new Set(['monochrome', TIDAL_ID, QOBUZ_ID]);

abstract class BuiltInLosslessClient extends AddonClient {
  /** Answers shared while in flight and kept briefly, as AddonClient keeps an addon's (search 10 min, stream 5). */
  private readonly searchCache = new Map<string, { at: number; answer: Promise<AddonTrack[]> }>();
  private readonly streamCache = new Map<string, { at: number; answer: Promise<AddonStream> }>();

  protected constructor(
    baseUrl: string,
    private readonly provider: LosslessProviderId,
    private readonly label: string,
    /** The tier the broker is asked for: Tidal LOSSLESS (16/44.1), Qobuz hi-res-max. */
    private readonly quality: string,
    private readonly hiRes: boolean,
  ) {
    super(baseUrl);
  }

  override manifest(): Promise<AddonManifest> {
    return Promise.resolve({
      id: this.provider, name: this.label, version: '1',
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
    const answer = await desktop?.lossless?.search(this.provider, query).catch(() => null);
    return (answer?.tracks ?? []).flatMap((t) => {
      if (!t.id || !t.title) return [];
      return [{
        id: t.id, title: t.title, artist: t.artist, album: t.album ?? '',
        durationSec: t.durationSec,
        artwork: t.artwork,
        format: 'FLAC', audioQuality: this.quality, streamURL: null,
        isDolbyAtmos: false, isHiRes: this.hiRes,
      } satisfies AddonTrack];
    });
  }

  override stream(trackId: string): Promise<AddonStream> {
    const held = this.streamCache.get(trackId);
    if (held && Date.now() - held.at < 5 * 60_000) return held.answer;
    const answer = this.streamNow(trackId);
    // A failed stream (verification, no copy) is not kept: the next track
    // or an explicit retry asks again instead of replaying the refusal.
    void answer.then((stream) => {
      if (!stream.url && this.streamCache.get(trackId)?.answer === answer) this.streamCache.delete(trackId);
    });
    this.streamCache.set(trackId, { at: Date.now(), answer });
    return answer;
  }

  private async streamNow(trackId: string): Promise<AddonStream> {
    const answer = await desktop?.lossless?.stream(this.provider, trackId).catch(() => null);
    const url = answer?.url ?? '';
    const bits = answer?.bitDepth ?? null;
    const rate = answer?.sampleRateHz ?? null;
    return {
      url,
      format: 'FLAC',
      qualityText: `FLAC ${this.quality}${bits ? ` ${bits}-bit` : ''}${rate ? ` ${(rate / 1000).toFixed(1).replace(/\.0$/, '')} kHz` : ''}`,
      statedCodec: answer?.codec ?? 'flac',
      statedContainer: answer?.transport === 'dash' ? null : 'flac',
      mimeType: answer?.transport === 'dash' ? 'application/dash+xml' : 'audio/flac',
      transport: answer?.transport ?? null,
      isEncrypted: false,
      sampleRateHz: rate,
      bits,
      kbps: null,
      isDolbyAtmos: false,
      error: url ? null : (answer?.error ?? `${this.label} session unavailable`),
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

export class TidalClient extends BuiltInLosslessClient {
  constructor() {
    super('https://tidal.com', 'tidal', 'Tidal', 'LOSSLESS', false);
  }
}

export class QobuzClient extends BuiltInLosslessClient {
  constructor() {
    super('https://www.qobuz.com', 'qobuz', 'Qobuz', 'HI_RES_LOSSLESS', true);
  }
}

/** Where the built-in Tidal/Qobuz sessions stand, for Settings › Addons. Null off desktop. */
export async function losslessStatus(): Promise<LosslessStatus | null> {
  return (await desktop?.lossless?.status().catch(() => null)) ?? null;
}

/** Runs the broker's one-time browser check for [provider]; the status once it settles. */
export async function verifyLossless(provider: LosslessProviderId): Promise<LosslessStatus | null> {
  return (await desktop?.lossless?.verify(provider).catch(() => null)) ?? null;
}
