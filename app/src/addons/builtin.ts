import { getBridge } from '@/extension/bridge';
import { trackLog } from '@/playback/trackLog';
import { AddonClient, AddonUnavailable } from './client';
import type { AddonManifest, AddonStream, AddonTrack } from './models';

/**
 * Built-in JioSaavn and SoundCloud sources, asked after the lossless
 * built-ins in Auto (store.ts). Neither needs an account, a token the user
 * supplies, or any verification step: every request is a plain GET made by
 * the desktop main process through `addon.fetch` (no CORS, no cookies of
 * the user's), and the answers are read here.
 *
 * JioSaavn is the phone's mechanism (data/jiosaavn/JioSaavnService.kt and
 * data/sources/JioSaavnSource.kt): `api.php` search + song details, the
 * `encrypted_media_url` decrypted in the main process
 * (`source.saavnDecrypt`, DES — WebCrypto has no DES, so the page cannot),
 * and the `_320` rendition asked for only when the catalogue says the
 * track has one.
 *
 * SoundCloud is its public web API: the `client_id` the soundcloud.com
 * page itself ships in its scripts, `api-v2` track search, and the
 * progressive transcoding, which is a 128 kbps MP3 — stated as such,
 * never dressed up as more.
 */
export const JIOSAAVN_ID = 'jiosaavn';
export const SOUNDCLOUD_ID = 'soundcloud';

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36';
/** The main process gives a request 45 s; these sources answer in well under this or not at all. */
const CALL_TIMEOUT_MS = 20_000;

interface BridgeAnswer {
  status: number;
  body: string;
}

/** One GET through the main process. A non-2xx is the caller's to read, not an exception here. */
async function bridgeGet(url: string, headers: Record<string, string>): Promise<BridgeAnswer> {
  const bridge = getBridge();
  if (!bridge) throw new AddonUnavailable('Built-in sources need the wavr desktop app');
  const answer = await bridge.call('addon.fetch', { url, headers }, { timeoutMs: CALL_TIMEOUT_MS });
  return { status: answer.status, body: answer.body };
}

async function bridgeJson(url: string, headers: Record<string, string>, label: string): Promise<unknown> {
  const { status, body } = await bridgeGet(url, headers);
  if (status < 200 || status >= 300) throw new AddonUnavailable(`${label} answered HTTP ${status}`);
  try {
    return JSON.parse(body) as unknown;
  } catch {
    throw new AddonUnavailable(`${label} didn’t answer with JSON`);
  }
}

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');

/** JioSaavn spells titles with HTML entities (`&quot;`, `&#039;`); the row should read as the song does. */
function decodeEntities(text: string): string {
  return text
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number(dec)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

/**
 * The shape every built-in client shares with Monochrome/Tidal/Qobuz: a
 * fixed manifest (no auth, downloads allowed, nothing to verify) and
 * answers shared while in flight and kept briefly — search 10 minutes,
 * stream 5 — with empty and failed answers dropped so the next track or
 * an explicit retry asks again instead of replaying a miss.
 */
abstract class BuiltInSourceClient extends AddonClient {
  private readonly searchCache = new Map<string, { at: number; answer: Promise<AddonTrack[]> }>();
  private readonly streamCache = new Map<string, { at: number; answer: Promise<AddonStream> }>();

  protected constructor(
    baseUrl: string,
    private readonly sourceId: string,
    private readonly label: string,
  ) {
    super(baseUrl);
  }

  override manifest(): Promise<AddonManifest> {
    return Promise.resolve({
      id: this.sourceId, name: this.label, version: '1',
      resources: ['search', 'stream'], settings: [],
      downloadsAllowed: true, requiresWavrAuth: false,
    });
  }

  /** Zero rows is a success: the source answered, it just holds nothing for the probe word. */
  override async probeSearch(): Promise<number> {
    return (await this.search('music')).length;
  }

  override search(query: string): Promise<AddonTrack[]> {
    const q = query.trim();
    if (!q) return Promise.resolve([]);
    const held = this.searchCache.get(q);
    if (held && Date.now() - held.at < 10 * 60_000) return held.answer;
    const answer = this.searchNow(q);
    const forget = () => {
      if (this.searchCache.get(q)?.answer === answer) this.searchCache.delete(q);
    };
    void answer.then((rows) => {
      if (!rows.length) forget();
    }, forget);
    if (this.searchCache.size > 200) this.searchCache.clear();
    this.searchCache.set(q, { at: Date.now(), answer });
    return answer;
  }

  protected abstract searchNow(query: string): Promise<AddonTrack[]>;

  override stream(trackId: string): Promise<AddonStream> {
    const held = this.streamCache.get(trackId);
    if (held && Date.now() - held.at < 5 * 60_000) return held.answer;
    const answer = this.streamNow(trackId);
    const forget = () => {
      if (this.streamCache.get(trackId)?.answer === answer) this.streamCache.delete(trackId);
    };
    void answer.then((stream) => {
      if (!stream.url) forget();
    }, forget);
    if (this.streamCache.size > 200) this.streamCache.clear();
    this.streamCache.set(trackId, { at: Date.now(), answer });
    return answer;
  }

  protected abstract streamNow(trackId: string): Promise<AddonStream>;

  override clearCompletedTrackCalls(): void {
    this.searchCache.clear();
    this.streamCache.clear();
  }

  override clear(): void {
    this.clearCompletedTrackCalls();
  }
}

/** A stream answer with no URL and the reason, which resolve.ts logs and steps over. */
function noStream(error: string): AddonStream {
  return {
    url: '', format: '', qualityText: '',
    statedCodec: null, statedContainer: null, mimeType: null,
    transport: null, isEncrypted: false, sampleRateHz: null, bits: null,
    kbps: null, isDolbyAtmos: false, error,
  };
}

// ── JioSaavn ─────────────────────────────────────────────────────────────────

const SAAVN_API = 'https://www.jiosaavn.com/api.php';
/**
 * The phone's request headers, as they stand: a browser UA, an Indian
 * address in the forwarding headers (the catalogue is region-shaped), and
 * the explicit-content cookie so uncensored rows are not hidden.
 */
const SAAVN_HEADERS: Record<string, string> = {
  Accept: 'application/json',
  'User-Agent': BROWSER_UA,
  'X-Forwarded-For': '49.36.0.1',
  'X-Real-IP': '49.36.0.1',
  'Accept-Language': 'en-IN,en;q=0.9',
  Cookie: 'explicit_content=1',
};

/** The lowest rendition worth taking over the fallback stream (JioSaavnSource.MIN_USABLE_KBPS). */
const SAAVN_MIN_USABLE_KBPS = 96;

function saavnUrl(params: Record<string, string>): string {
  const url = new URL(SAAVN_API);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return url.toString();
}

interface SaavnSong {
  id: string;
  title: string;
  artist: string;
  album: string;
  durationSec: number | null;
  artwork: string | null;
  explicit: boolean;
  encryptedMediaUrl: string;
  supports320: boolean;
}

function parseSaavnSong(raw: unknown): SaavnSong | null {
  if (!isObject(raw)) return null;
  const more = isObject(raw.more_info) ? raw.more_info : {};
  const artistMap = isObject(more.artistMap) ? more.artistMap : {};
  const primary = Array.isArray(artistMap.primary_artists) ? artistMap.primary_artists : [];
  const artist = primary
    .filter(isObject)
    .map((a) => decodeEntities(str(a.name)).trim())
    .filter(Boolean)
    .join(', ');
  const duration = Number(str(more.duration));
  const image = str(raw.image).replace(/150x150|50x50/, '500x500').replace(/^http:\/\//, 'https://');
  return {
    id: str(raw.id),
    title: decodeEntities(str(raw.title)).trim(),
    artist: artist || 'Unknown Artist',
    album: decodeEntities(str(more.album)).trim(),
    durationSec: Number.isFinite(duration) && duration > 0 ? Math.trunc(duration) : null,
    artwork: image || null,
    explicit: str(raw.explicit_content) === '1' || str(raw.explicit_content).toLowerCase() === 'true',
    encryptedMediaUrl: str(more.encrypted_media_url),
    // Whether a 320 kbps rendition exists, as "true"/"false" per track.
    supports320: str(more['320kbps']).toLowerCase() === 'true',
  };
}

/**
 * The highest CDN rendition the track really has, and the bitrate it will
 * deliver (selectBestSaavnStream). The decrypted URL normally names the
 * 96 kbps file; rewriting it to `_320` is conditional on the catalogue
 * saying that rendition exists — asking anyway does not produce one, and
 * labelling a 96 kbps stream 320 would let it beat better copies. Query
 * parameters after the extension are kept.
 */
function selectBestSaavnStream(decryptedUrl: string, supports320: boolean): { url: string; kbps: number | null } | null {
  if (!decryptedUrl.trim()) return null;
  const rendition = /_(48|96|160|320)\.(mp4|aac|mp3)(?=[?#]|$)/i.exec(decryptedUrl);
  // An unrecognised URL must not be labelled 320 merely because the
  // catalogue says that rendition exists; no rewrite was actually made.
  if (!rendition) return { url: decryptedUrl, kbps: null };
  const offered = Number(rendition[1]);
  if (!supports320) return { url: decryptedUrl, kbps: offered };
  const at = rendition.index;
  return { url: `${decryptedUrl.slice(0, at)}_320.${rendition[2]}${decryptedUrl.slice(at + rendition[0].length)}`, kbps: 320 };
}

export class JioSaavnClient extends BuiltInSourceClient {
  constructor() {
    super('https://www.jiosaavn.com', JIOSAAVN_ID, 'JioSaavn');
  }

  protected override async searchNow(query: string): Promise<AddonTrack[]> {
    const answer = await bridgeJson(
      saavnUrl({
        __call: 'search.getResults', _format: 'json', _marker: '0',
        api_version: '4', ctx: 'android', q: query, p: '1', n: '10',
      }),
      SAAVN_HEADERS,
      'JioSaavn',
    );
    const results = isObject(answer) && Array.isArray(answer.results) ? answer.results : [];
    const songs = results.flatMap((raw) => {
      const song = parseSaavnSong(raw);
      return song && song.id && song.title ? [song] : [];
    });
    // Uncensored rows ahead of their clean duplicates (prioritizeExplicit).
    songs.sort((a, b) => Number(b.explicit) - Number(a.explicit));
    return songs.map((song) => ({
      id: song.id,
      title: song.title,
      artist: song.artist,
      album: song.album,
      durationSec: song.durationSec,
      artwork: song.artwork,
      // The codec inside the mp4 container is AAC. The bitrate is only
      // stated when the catalogue says a 320 rendition exists; otherwise
      // the stream answer states what it really delivers.
      format: 'AAC',
      audioQuality: song.supports320 ? '320kbps' : '',
      streamURL: null,
      isDolbyAtmos: false,
      isHiRes: false,
    }));
  }

  protected override async streamNow(trackId: string): Promise<AddonStream> {
    const answer = await bridgeJson(
      saavnUrl({
        __call: 'song.getDetails', _format: 'json', _marker: '0',
        api_version: '4', ctx: 'android', pids: trackId,
      }),
      SAAVN_HEADERS,
      'JioSaavn',
    );
    // `song.getDetails` answers with a map keyed by the id asked for —
    // `{"5xceLLNe":{…}}` — not the `{"songs":[…]}` envelope search uses.
    // Both shapes are read so neither endpoint changing its mind breaks
    // the other (the phone reads both for the same reason).
    const root = isObject(answer) ? answer : {};
    const element =
      (Array.isArray(root.songs) ? root.songs[0] : undefined) ??
      root[trackId] ??
      Object.values(root).find(isObject);
    const song = parseSaavnSong(element);
    if (!song?.encryptedMediaUrl) return noStream('JioSaavn held no stream for this track');

    const bridge = getBridge();
    if (!bridge) throw new AddonUnavailable('Built-in sources need the wavr desktop app');
    const { url: decrypted } = await bridge.call(
      'source.saavnDecrypt',
      { encrypted: song.encryptedMediaUrl },
      { timeoutMs: CALL_TIMEOUT_MS },
    );
    const best = selectBestSaavnStream(decrypted, song.supports320);
    if (!best) return noStream('JioSaavn held no stream for this track');
    // A rendition this thin is worse than the fallback it would replace:
    // a miss lets the resolver step over JioSaavn to the next source.
    if (best.kbps !== null && best.kbps <= SAAVN_MIN_USABLE_KBPS) {
      trackLog.d(`JioSaavn only offered ${best.kbps}kbps for ${trackId}; not worth playing`);
      return noStream(`JioSaavn only offered ${best.kbps} kbps for this track`);
    }
    return {
      url: best.url,
      format: 'AAC',
      qualityText: best.kbps ? `AAC ${best.kbps}kbps` : 'AAC',
      statedCodec: 'aac',
      statedContainer: 'mp4',
      mimeType: 'audio/mp4',
      transport: null,
      isEncrypted: false,
      sampleRateHz: null,
      bits: null,
      kbps: best.kbps,
      isDolbyAtmos: false,
      error: null,
    };
  }
}

// ── SoundCloud ───────────────────────────────────────────────────────────────

const SOUNDCLOUD_PAGE = 'https://soundcloud.com/';
const SOUNDCLOUD_API = 'https://api-v2.soundcloud.com';
const SOUNDCLOUD_HEADERS: Record<string, string> = {
  Accept: 'application/json',
  'User-Agent': BROWSER_UA,
  Referer: 'https://soundcloud.com/',
};
/** The progressive transcoding is a 128 kbps MP3; stated plainly wherever quality is shown. */
const SOUNDCLOUD_KBPS = 128;
/** A scraped client_id is the web player's own and rotates rarely; a 401/403 drops it sooner. */
const CLIENT_ID_TTL_MS = 6 * 60 * 60_000;
/** Bundles tried per scrape, newest last on the page first; the id lives in one of the app bundles. */
const MAX_SCRAPE_SCRIPTS = 16;

const CLIENT_ID_PATTERNS = [
  /client_id\s*[:=]\s*["']([A-Za-z0-9_-]{16,})["']/,
  /["']client_id["']\s*:\s*["']([A-Za-z0-9_-]{16,})["']/,
  /client_id=([A-Za-z0-9_-]{16,})/,
];

function findClientId(text: string): string | null {
  for (const pattern of CLIENT_ID_PATTERNS) {
    const found = pattern.exec(text)?.[1];
    if (found) return found;
  }
  return null;
}

interface Transcoding {
  url: string;
  protocol: string;
  mimeType: string;
}

function transcodingsOf(raw: unknown): Transcoding[] {
  const media = isObject(raw) && isObject(raw.media) ? raw.media : {};
  const list = Array.isArray(media.transcodings) ? media.transcodings : [];
  return list.filter(isObject).flatMap((t) => {
    const format = isObject(t.format) ? t.format : {};
    const url = str(t.url);
    return url ? [{ url, protocol: str(format.protocol), mimeType: str(format.mime_type) }] : [];
  });
}

const progressiveOf = (raw: unknown): Transcoding | null =>
  transcodingsOf(raw).find((t) => t.protocol === 'progressive') ?? null;

export class SoundCloudClient extends BuiltInSourceClient {
  private clientId: { value: string; at: number } | null = null;
  private clientIdInFlight: Promise<string> | null = null;
  /** Progressive transcoding URLs seen in search rows, by track id; a cold stream asks api-v2 instead. */
  private readonly transcodings = new Map<string, string>();

  constructor() {
    super('https://soundcloud.com', SOUNDCLOUD_ID, 'SoundCloud');
  }

  override clear(): void {
    super.clear();
    this.transcodings.clear();
    // The client_id is kept: clearing lookups for a retry should not pay
    // a fresh scrape of the whole page. A refused id drops itself below.
  }

  /**
   * The web player's client_id, scraped from soundcloud.com and the
   * scripts it loads — the same id every visitor's browser sends, so
   * there is nothing for the user to supply or verify.
   */
  private async scrapeClientId(): Promise<string> {
    const page = await bridgeGet(SOUNDCLOUD_PAGE, {
      Accept: 'text/html',
      'User-Agent': BROWSER_UA,
      'Accept-Language': 'en-US,en;q=0.9',
    });
    if (page.status < 200 || page.status >= 300) {
      throw new AddonUnavailable(`SoundCloud answered HTTP ${page.status}`);
    }
    const inPage = findClientId(page.body);
    if (inPage) return inPage;
    const scripts = [...page.body.matchAll(/<script[^>]+src=["']([^"']+\.js[^"']*)["']/gi)]
      .map((m) => {
        try {
          return new URL(m[1]!, SOUNDCLOUD_PAGE).toString();
        } catch {
          return null;
        }
      })
      .filter((src): src is string => !!src);
    // The app bundles load last; the id is in one of them, not the
    // vendor chunks that load first.
    for (const src of scripts.reverse().slice(0, MAX_SCRAPE_SCRIPTS)) {
      const bundle = await bridgeGet(src, { Accept: '*/*', 'User-Agent': BROWSER_UA }).catch(() => null);
      if (!bundle || bundle.status < 200 || bundle.status >= 300) continue;
      const found = findClientId(bundle.body);
      if (found) return found;
    }
    throw new AddonUnavailable('SoundCloud didn’t hand over a client id');
  }

  private async currentClientId(): Promise<string> {
    if (this.clientId && Date.now() - this.clientId.at < CLIENT_ID_TTL_MS) return this.clientId.value;
    this.clientIdInFlight ??= this.scrapeClientId().then(
      (value) => {
        this.clientId = { value, at: Date.now() };
        this.clientIdInFlight = null;
        return value;
      },
      (error: unknown) => {
        this.clientIdInFlight = null;
        throw error;
      },
    );
    return this.clientIdInFlight;
  }

  /**
   * One api-v2 GET with the scraped client_id. A 401/403 usually means
   * the id rotated: drop it, scrape a fresh one, and ask once more —
   * silently, as the web player itself would on its next page load.
   */
  private async apiGet(path: string, params: Record<string, string>): Promise<unknown> {
    for (let attempt = 0; ; attempt++) {
      const clientId = await this.currentClientId();
      const url = new URL(`${SOUNDCLOUD_API}${path}`);
      for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
      url.searchParams.set('client_id', clientId);
      const { status, body } = await bridgeGet(url.toString(), SOUNDCLOUD_HEADERS);
      if ((status === 401 || status === 403) && attempt === 0) {
        if (this.clientId?.value === clientId) this.clientId = null;
        continue;
      }
      if (status < 200 || status >= 300) throw new AddonUnavailable(`SoundCloud answered HTTP ${status}`);
      try {
        return JSON.parse(body) as unknown;
      } catch {
        throw new AddonUnavailable('SoundCloud didn’t answer with JSON');
      }
    }
  }

  protected override async searchNow(query: string): Promise<AddonTrack[]> {
    const answer = await this.apiGet('/search/tracks', {
      q: query, limit: '20', offset: '0', linked_partitioning: '1', app_locale: 'en',
    });
    const collection = isObject(answer) && Array.isArray(answer.collection) ? answer.collection : [];
    return collection.flatMap((raw) => {
      if (!isObject(raw) || raw.streamable === false) return [];
      const id = str(raw.id);
      const title = str(raw.title).trim();
      // Only a progressive transcoding plays here; a track with nothing
      // but HLS (or a snipped preview) is left out rather than offered
      // and then refused at stream time.
      const progressive = progressiveOf(raw);
      if (!id || !title || !progressive) return [];
      if (this.transcodings.size > 512) this.transcodings.clear();
      this.transcodings.set(id, progressive.url);
      const user = isObject(raw.user) ? raw.user : {};
      const durationMs = typeof raw.duration === 'number' ? raw.duration : Number(str(raw.duration));
      const artwork = str(raw.artwork_url).replace('-large.', '-t500x500.');
      return [{
        id,
        title,
        artist: str(user.username).trim(),
        album: '',
        durationSec: Number.isFinite(durationMs) && durationMs > 0 ? Math.round(durationMs / 1000) : null,
        artwork: artwork || null,
        format: 'MP3',
        audioQuality: `${SOUNDCLOUD_KBPS}kbps`,
        streamURL: null,
        isDolbyAtmos: false,
        isHiRes: false,
      } satisfies AddonTrack];
    });
  }

  protected override async streamNow(trackId: string): Promise<AddonStream> {
    let transcodingUrl = this.transcodings.get(trackId) ?? null;
    if (!transcodingUrl) {
      // A row picked after a restart, or from a queue: ask api-v2 for the
      // track itself and read its transcodings afresh.
      const track = await this.apiGet(`/tracks/${encodeURIComponent(trackId)}`, {});
      transcodingUrl = progressiveOf(track)?.url ?? null;
      if (transcodingUrl) this.transcodings.set(trackId, transcodingUrl);
    }
    if (!transcodingUrl) return noStream('SoundCloud has no progressive stream for this track');

    // Resolving the transcoding URL with the client_id answers with the
    // CDN address of the 128 kbps MP3 itself.
    for (let attempt = 0; ; attempt++) {
      const clientId = await this.currentClientId();
      const url = new URL(transcodingUrl);
      url.searchParams.set('client_id', clientId);
      const { status, body } = await bridgeGet(url.toString(), SOUNDCLOUD_HEADERS);
      if ((status === 401 || status === 403) && attempt === 0) {
        if (this.clientId?.value === clientId) this.clientId = null;
        continue;
      }
      if (status < 200 || status >= 300) return noStream(`SoundCloud answered HTTP ${status}`);
      let resolved: unknown;
      try {
        resolved = JSON.parse(body) as unknown;
      } catch {
        return noStream('SoundCloud didn’t answer with JSON');
      }
      const streamUrl = isObject(resolved) ? str(resolved.url) : '';
      if (!streamUrl) return noStream('SoundCloud held no stream for this track');
      return {
        url: streamUrl,
        format: 'MP3',
        qualityText: `MP3 ${SOUNDCLOUD_KBPS}kbps`,
        statedCodec: 'mp3',
        statedContainer: 'mp3',
        mimeType: 'audio/mpeg',
        transport: null,
        isEncrypted: false,
        sampleRateHz: null,
        bits: null,
        kbps: SOUNDCLOUD_KBPS,
        isDolbyAtmos: false,
        error: null,
      };
    }
  }
}
