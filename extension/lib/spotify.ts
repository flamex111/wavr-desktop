import type { SpotifyAuthState, SpotifyCatalogEntry, SpotifyHomeShelf, SpotifyPage, SpotifyPlaylist, SpotifySearchResults, SpotifyTrack } from '@wavr/shared/bridge';
import { installSpotifyFetchRule } from './rules';

/**
 * Spotify, wavr's only login, exactly as in the Android app: sign-in happens
 * in-app at accounts.spotify.com/login?continue=open.spotify.com, and the
 * session cookies it leaves (`sp_dc` + `sp_key`) stay in the host's jar —
 * the Electron session on desktop, the browser's in the extension. Tokens
 * minted from them stay here; the page only gets playlists, tracks and
 * canvas URLs, never a cookie or token. Disconnect on desktop clears
 * Spotify's cookies and Spotify storage only (see setConnected).
 *
 * Ports, with what changed:
 * - Tokens: DesktopSpotifyToken (desktop): the web player's `/api/token` with
 *   `sp_dc` sent as a header,
 *   signed with the TOTP it derives from a secret in its own bundle. The
 *   desktop keeps the secret in a table, which had fallen behind (v12; the
 *   live one was v61 on 2026-10-16), so this reads the current secrets the way
 *   SpotifyCanvasQuery.QueryHashes reads query hashes: out of the web player's
 *   scripts, with the table as the fallback. Android mints in a WebView
 *   because a forged token was refused downstream there; from a real browser
 *   the self-minted token reads the library and canvases (measured 2026-10-16).
 * - Queries: SpotifyLibrary.kt (library, playlist, liked songs, cover) and
 *   SpotifyCanvasQuery.kt (canvas). Their hashes are read live as well, with
 *   the Kotlin constants as fallbacks, and looked up again once on
 *   "PersistedQueryNotFound".
 * - Search: api.spotify.com/v1/search (what DesktopSpotifyCanvas used) answers
 *   the web player's token with 429, signed in or not; this asks the web
 *   player's own `searchTracks` query instead.
 */

const WEB_PLAYER = 'https://open.spotify.com';
const CDN = 'https://open.spotifycdn.com/cdn/build/web-player/';
const PATHFINDER = 'https://api-partner.spotify.com/pathfinder/v2/query';
const CLIENT_TOKEN = 'https://clienttoken.spotify.com/v1/clienttoken';
const SPCLIENT = 'https://spclient.wg.spotify.com/';
const DEALER_HOSTS = ['dealer.g2.spotify.com', 'dealer.spotify.com'];

type Operation = 'libraryV3' | 'fetchPlaylist' | 'fetchLibraryTracks' | 'canvas' | 'searchTracks' | 'profileAttributes' | 'searchSuggestions' | 'searchDesktop' | 'searchAlbums' | 'searchArtists' | 'searchPlaylists' | 'home' | 'getAlbum' | 'queryArtistOverview' | 'addToLibrary' | 'removeFromLibrary' | 'areEntitiesInLibrary';

/** The last hashes known to work (SpotifyLibrary.kt, SpotifyCanvasQuery.kt, and Spotishit SpotifyHashProvider.kt). */
const KNOWN_HASHES: Record<Operation, string> = {
  libraryV3: '390c78e5b951029bad359785e69b07b536a509c581cbcd0aded5e5067f187455',
  fetchPlaylist: '21ea11a6ac75a5f3e01fd365d29c18e0a4a8b7dc09f89bbb5d73910190c6acaf',
  fetchLibraryTracks: '087278b20b743578a6262c2b0b4bcd20d879c503cc359a2285baf083ef944240',
  canvas: '575138ab27cd5c1b3e54da54d0a7cc8d85485402de26340c2145f0f6bb5e7a9f',
  searchTracks: 'b02683192a98dde7966b5e6655a79eeb62713eab703eda9902c932818dd52751',
  profileAttributes: '08ffb4730af3746e04a8301396f20875dbbce10c75243803091a9274eacc8ac0',
  // SpotifyCatalog.kt knownHashes (Android catalogue)
  // SpotifyCatalog.kt knownHashes: the light typing operation (Spotishit mechanism)
  searchSuggestions: 'f244254b94c0e824d458ac216e0f8406a73f2f69a9ff52831a2f78fa774ff6ce',
  searchDesktop: '4801118d4a100f756e833d33984436a3899cff359c532f8fd3aaf174b60b3b49',
  searchAlbums: '202cb3305e31e5a0767ba7925f28bd728cf8f8b0217e6da43909056071cd70e9',
  searchArtists: '7bf95d754fdbe32c8b161fbbe54d1ae50974900df4dce4c8f1afcbcad153224d',
  searchPlaylists: 'd520014e748f9ea44f7707d8df1819867ac1205e8b7f3e28f22fe5fc858921b1',
  home: '5fb7da7a03ee2776c0670856609cb85a189a3cecc36cc160b91cde79063b9cf1',
  getAlbum: '11c9cad9cb24c4f9e25ef9456f68621cfd6006a90f679e729c1d2f2fd70dfe16',
  queryArtistOverview: '9f8134ef565e78621f1e1793555bd6633c5ac144ae0f89604ed3ae3f80b3c8e6',
  addToLibrary: '7c5a69420e2bfae3da5cc4e14cbc8bb3f6090f80afc00ffc179177f19be3f33d',
  removeFromLibrary: '7c5a69420e2bfae3da5cc4e14cbc8bb3f6090f80afc00ffc179177f19be3f33d',
  areEntitiesInLibrary: '134337999233cc6fdd6b1e6dbf94841409f04a946c5c7b744b09ba0dfe5a85ed',
};
const OPERATIONS = Object.keys(KNOWN_HASHES) as Operation[];

/** DesktopSpotifyToken.TOTP_SECRETS: the fallback when the bundle can't be read. */
const KNOWN_SECRET = { version: 12, codes: [107, 81, 49, 57, 67, 93, 87, 81, 69, 67, 40, 93, 48, 50, 46, 91, 94, 113, 41, 47] };

/** Liked Songs has no playlist uri; SpotifyLibrary.LIKED_ID. */
export const LIKED_ID = 'liked';
const LIKED_COVER = 'https://misc.scdn.co/liked-songs/liked-songs-640.png';

const FOUND_TTL_MS = 12 * 60 * 60_000;
const MISSED_TTL_MS = 30 * 60_000;

export class SpotifyAuthError extends Error {
  readonly code = 'unauthenticated';
}

/** SpotifyCatalog's 429 discipline (Android): a rate limit is its own
 *  error, never an empty catalogue, and never fans out into more calls. */
export class SpotifyRateLimitedError extends Error {
  constructor(readonly retryAfterMs: number) {
    super('Spotify is busy (rate limited); try again in a moment');
  }
}
let rateLimitUntil = 0;
/** Player-API cooldown, kept apart from Pathfinder's: a search 429 must not block the mirror play command, nor the reverse. */
let playerRateLimitUntil = 0;

// ---- The web player's own values ---------------------------------------------

interface WebPlayer {
  clientVersion: string;
  /** Character codes of the newest secret, before the XOR the bundle applies. */
  secret: { version: number; codes: number[] };
  secrets?: { version: number; codes: number[] }[];
  hashes: Record<Operation, string>;
  /** Whether everything came from the live bundle; a partial read is retried sooner. */
  complete: boolean;
  at: number;
}

const WEB_PLAYER_KEY = 'spotify.webPlayer';
let webPlayerCache: WebPlayer | null = null;

/**
 * A JavaScript string literal's body, unescaped. The bundle writes its secrets
 * as literals; MV3 forbids `eval`, so this reads the escapes itself.
 */
export function unescapeJs(body: string): string {
  return body.replace(/\\(u\{[0-9a-fA-F]+\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|[\s\S])/g, (_, esc: string) => {
    if (esc[0] === 'u') return String.fromCodePoint(parseInt(esc.replace(/[u{}]/g, ''), 16));
    if (esc[0] === 'x') return String.fromCharCode(parseInt(esc.slice(1), 16));
    return ({ n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', v: '\v', 0: '\0' } as Record<string, string>)[esc] ?? esc;
  });
}

/** `{secret:'…',version:61}` as the bundle declares them, newest first. */
export function secretsIn(script: string): { version: number; codes: number[] }[] {
  return [...script.matchAll(/\{secret:(['"])((?:\\.|(?!\1).)*)\1,version:(\d+)\}/g)]
    .map((m) => ({ version: Number(m[3]), codes: [...unescapeJs(m[2]!)].map((c) => c.charCodeAt(0)) }))
    .sort((a, b) => b.version - a.version);
}

/** `"canvas","query","<64 hex>"`: SpotifyCanvasQuery.findQueryHash. */
export function queryHashIn(script: string, operation: string): string | null {
  return script.match(new RegExp(`["']${operation}["']\\s*,\\s*["']query["']\\s*,\\s*["']([0-9a-f]{64})["']`))?.[1] ?? null;
}

async function text(url: string): Promise<string | null> {
  try {
    const response = await fetch(url, { credentials: 'omit', signal: AbortSignal.timeout(8_000) });
    return response.ok ? await response.text() : null;
  } catch {
    return null;
  }
}

async function readWebPlayer(): Promise<WebPlayer> {
  const html = (await text(`${WEB_PLAYER}/`)) ?? '';
  let clientVersion = '';
  const config = html.match(/<script id="appServerConfig" type="text\/plain">([^<]+)<\/script>/)?.[1];
  if (config) {
    try {
      clientVersion = (JSON.parse(atob(config)) as { clientVersion?: string }).clientVersion ?? '';
    } catch {
      /* stays empty */
    }
  }
  const bundleUrl = html.match(/https:\/\/open\.spotifycdn\.com\/cdn\/build\/web-player\/web-player\.[0-9a-f]+\.js/)?.[0];
  const bundle = bundleUrl ? ((await text(bundleUrl)) ?? '') : '';
  // searchTracks is declared in the search route's chunk, which the player
  // loads on demand; its file name comes from the bundle's chunk table.
  let searchChunk = '';
  const searchId = bundle.match(/(\d+):"xpui-routes-search"/)?.[1];
  if (searchId) {
    for (const [, part] of bundle.matchAll(new RegExp(`\\b${searchId}:"([0-9a-f]{8})"`, 'g'))) {
      searchChunk = (await text(`${CDN}xpui-routes-search.${part}.js`)) ?? '';
      if (searchChunk) break;
    }
  }
  const allSecrets = secretsIn(bundle);
  const secret = allSecrets[0];
  const found = Object.fromEntries(OPERATIONS.map((op) => [op, queryHashIn(bundle, op) ?? queryHashIn(searchChunk, op)]));
  const complete = !!secret && !!clientVersion && OPERATIONS.every((op) => found[op]);
  if (!complete) console.warn('wavr: Spotify web player read partially', { clientVersion: !!clientVersion, secret: secret?.version, found });
  return {
    clientVersion: clientVersion || '1.2.77.0',
    secret: secret ?? KNOWN_SECRET,
    secrets: allSecrets.length ? allSecrets : [KNOWN_SECRET],
    hashes: Object.fromEntries(OPERATIONS.map((op) => [op, found[op] ?? KNOWN_HASHES[op]])) as Record<Operation, string>,
    complete,
    at: Date.now(),
  };
}

/** Kept in storage, not just memory: the bundle is 4 MB, and the worker restarts often. */
async function webPlayer(force = false): Promise<WebPlayer> {
  if (!force) {
    webPlayerCache ??= ((await browser.storage.local.get(WEB_PLAYER_KEY))[WEB_PLAYER_KEY] as WebPlayer | undefined) ?? null;
    const cached = webPlayerCache;
    if (cached && Date.now() - cached.at < (cached.complete ? FOUND_TTL_MS : MISSED_TTL_MS)) return cached;
  }
  webPlayerCache = await readWebPlayer();
  await browser.storage.local.set({ [WEB_PLAYER_KEY]: webPlayerCache });
  return webPlayerCache;
}

// ---- TOTP (DesktopSpotifyToken.totp) -----------------------------------------------

/** Six digits over SHA-1, thirty-second steps, from the secret's codes XORed with their index. */
export async function totp(codes: number[], epochMs: number): Promise<string> {
  const key = new TextEncoder().encode(codes.map((code, i) => code ^ ((i % 33) + 9)).join(''));
  const counter = new ArrayBuffer(8);
  new DataView(counter).setBigUint64(0, BigInt(Math.floor(epochMs / 1000 / 30)));
  const hmac = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
  const hash = new Uint8Array(await crypto.subtle.sign('HMAC', hmac, counter));
  const offset = hash[hash.length - 1]! & 0x0f;
  const binary =
    ((hash[offset]! & 0x7f) << 24) | (hash[offset + 1]! << 16) | (hash[offset + 2]! << 8) | hash[offset + 3]!;
  return String(binary % 1_000_000).padStart(6, '0');
}

// ---- Tokens ------------------------------------------------------------------------

interface AccessToken {
  token: string;
  expiresAt: number;
  clientId: string | null;
  /** Fingerprint of the `sp_dc`+`sp_key` pair it was minted from. */
  cookie: string;
}

let spotifyRules: Promise<void> | null = null;
let access: AccessToken | null = null;
let client: { token: string; expiresAt: number } | null = null;
/** After a failed mint, how long before asking again (DesktopSpotifyToken.RETRY_MS, shortened: the user is waiting). */
let retryAfter = 0;
const RETRY_MS = 60_000;

function invalidateTokens() {
  access = null;
  client = null;
}

/**
 * The web player's bearer for the signed-in user, or a `SpotifyAuthError`.
 * Anonymous tokens are refused: they can't read a library or a canvas.
 * Concurrent callers share one mint.
 */
let minting: Promise<AccessToken> | null = null;
interface SessionCookies {
  spDc: string | null;
  spKey: string | null;
  /** `sp_dc=…; sp_key=…` for the token request, as the Android app sends both. */
  header: string | null;
  fingerprint: string;
}

/** The captured Spotify session: both cookies the in-app login leaves. */
async function sessionCookies(): Promise<SessionCookies> {
  const [dc, key] = await Promise.all([
    browser.cookies.get({ url: `${WEB_PLAYER}/`, name: 'sp_dc' }).catch(() => null),
    browser.cookies.get({ url: `${WEB_PLAYER}/`, name: 'sp_key' }).catch(() => null),
  ]);
  const spDc = dc?.value || null;
  const spKey = key?.value || null;
  const parts = [spDc && `sp_dc=${spDc}`, spKey && `sp_key=${spKey}`].filter(Boolean);
  return { spDc, spKey, header: parts.length ? parts.join('; ') : null, fingerprint: `${spDc ?? ''}\n${spKey ?? ''}` };
}

async function accessToken(): Promise<AccessToken> {
  // Checked on every use rather than left to cookies.onChanged, which didn't
  // fire in testing: a token from another sign-in must never be used.
  const session = await sessionCookies();
  if (access && access.cookie !== session.fingerprint) invalidateSession();
  if (access && Date.now() < access.expiresAt - 30_000) return access;
  minting ??= mint().finally(() => (minting = null));
  return minting;
}

/**
 * `credentials: 'include'` from the worker did not carry the session cookies
 * in testing (Chromium sent the request without them under every SameSite
 * setting), so `sp_dc`+`sp_key` go as an explicit header, as the Android app
 * sends them: read through the cookies API and set by a session rule that
 * matches only this host's own token request, for as long as it takes.
 */
async function withSessionCookie<T>(header: string, run: () => Promise<T>): Promise<T> {
  await browser.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [TOKEN_COOKIE_RULE_ID],
    addRules: [
      {
        id: TOKEN_COOKIE_RULE_ID,
        priority: 2,
        condition: { urlFilter: '||open.spotify.com/api/token', tabIds: [-1], resourceTypes: ['xmlhttprequest'] },
        action: { type: 'modifyHeaders', requestHeaders: [{ header: 'Cookie', operation: 'set', value: header }] },
      },
    ],
  });
  try {
    return await run();
  } finally {
    await browser.declarativeNetRequest.updateSessionRules({ removeRuleIds: [TOKEN_COOKIE_RULE_ID] }).catch(() => undefined);
  }
}
const TOKEN_COOKIE_RULE_ID = 303;

async function mint(): Promise<AccessToken> {
  if (!(await prefs()).connected) throw new SpotifyAuthError('Spotify is disconnected');
  const session = await sessionCookies();
  if (!session.spDc || !session.header) throw new SpotifyAuthError('Not signed in to Spotify');
  if (Date.now() < retryAfter) throw new SpotifyAuthError('Spotify would not mint a token; trying again shortly');
  // Mobile copy: harvest the token the real web player mints for itself
  // (desktop hidden window) before signing one ourselves.
  const harvest = (globalThis as { __wavrHarvestSpotifyToken?: () => Promise<string | null> }).__wavrHarvestSpotifyToken;
  if (harvest) {
    const payload = await harvest().catch(() => null);
    if (payload) {
      try {
        const body = JSON.parse(payload) as { accessToken?: string; accessTokenExpirationTimestampMs?: number; clientId?: string; isAnonymous?: boolean };
        if (body.accessToken && !body.isAnonymous) {
          access = { token: body.accessToken, expiresAt: body.accessTokenExpirationTimestampMs ?? Date.now() + 3_600_000, clientId: body.clientId ?? null, cookie: session.fingerprint };
          return access;
        }
      } catch { /* fall through to self-mint */ }
    }
  }
  spotifyRules ??= installSpotifyFetchRule();
  await spotifyRules;
  let lastStatus = 0;
  for (const force of [false, true]) {
    const player = await webPlayer(force);
    secrets: for (const secret of player.secrets?.length ? player.secrets : [player.secret])
    for (const offsetMs of [0, -30_000, 30_000]) {
    const code = await totp(secret.codes, Date.now() + offsetMs);
    const query = new URLSearchParams({
      reason: 'init',
      productType: 'web-player',
      totp: code,
      totpServer: code,
      totpVer: String(secret.version),
    });
    const { status, body } = await withSessionCookie(session.header, async () => {
      const response = await fetch(`${WEB_PLAYER}/api/token?${query}`, { credentials: 'omit', signal: AbortSignal.timeout(8_000) });
      return {
        status: response.status,
        body: (await response.json().catch(() => ({}))) as {
          accessToken?: string;
          accessTokenExpirationTimestampMs?: number;
          clientId?: string;
          isAnonymous?: boolean;
          totpVerExpired?: string;
        },
      };
    });
    lastStatus = status;
    if (body.totpVerExpired) break secrets;
    // A refused TOTP (rotated secret / clock skew) must try the next
    // secret and neighbouring window, not give up for a minute: that
    // one failure left the account unread and the mirror idle.
    if (status === 401) throw new SpotifyAuthError('Your Spotify session has expired. Sign in to Spotify again.');
    if (body.isAnonymous) continue;
    if (body.accessToken) {
      access = {
        token: body.accessToken,
        expiresAt: body.accessTokenExpirationTimestampMs ?? Date.now() + 3_600_000,
        clientId: body.clientId ?? null,
        cookie: session.fingerprint,
      };
      return access;
    }
    }
    if (force) break;
  }
  retryAfter = Date.now() + 15_000;
  console.warn('wavr: Spotify token mint failed', { status: lastStatus });
  throw new SpotifyAuthError(`Spotify would not mint a token (HTTP ${lastStatus || 'no response'})`);
}

let deviceId: string | null = null;
async function getDeviceId(): Promise<string> {
  if (deviceId) return deviceId;
  const stored = (await browser.storage.local.get('spotify.deviceId'))['spotify.deviceId'] as string | undefined;
  deviceId = stored ?? crypto.randomUUID().replaceAll('-', '');
  if (!stored) await browser.storage.local.set({ 'spotify.deviceId': deviceId });
  return deviceId;
}

function platformOs(): string {
  const ua = navigator.userAgent;
  return /Windows/.test(ua) ? 'windows' : /Mac OS/.test(ua) ? 'macos' : 'linux';
}

/** SpotifyToken.clientToken: best-effort, a request without it is still sent. */
async function clientToken(): Promise<string | null> {
  if (client && Date.now() < client.expiresAt - 30_000) return client.token;
  const bearer = await accessToken();
  if (!bearer.clientId) return null;
  const player = await webPlayer();
  try {
    const response = await fetch(CLIENT_TOKEN, {
      method: 'POST',
      signal: AbortSignal.timeout(5_000),
      // The bare type, deliberately: clienttoken 400s on a charset suffix.
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_data: {
          client_version: player.clientVersion,
          client_id: bearer.clientId,
          js_sdk_data: {
            device_brand: 'unknown',
            device_model: 'unknown',
            os: platformOs(),
            os_version: 'unknown',
            device_id: await getDeviceId(),
            device_type: 'computer',
          },
        },
      }),
    });
    const body = (await response.json()) as {
      response_type?: string;
      granted_token?: { token?: string; expires_after_seconds?: number };
    };
    if (body.response_type !== 'RESPONSE_GRANTED_TOKEN_RESPONSE' || !body.granted_token?.token) return null;
    client = { token: body.granted_token.token, expiresAt: Date.now() + (body.granted_token.expires_after_seconds ?? 3600) * 1000 };
    return client.token;
  } catch {
    return null;
  }
}

// ---- Pathfinder -----------------------------------------------------------------

type Json = Record<string, unknown>;

async function gql(operation: Operation, variables: Json, retried = false, timeoutMs = 8_000): Promise<Json> {
  const bearer = await accessToken();
  const player = await webPlayer();
  const clientTok = await clientToken();
  const response = await fetch(PATHFINDER, {
    method: 'POST',
    signal: AbortSignal.timeout(timeoutMs),
    headers: {
      Authorization: `Bearer ${bearer.token}`,
      Accept: 'application/json',
      'Content-Type': 'application/json;charset=UTF-8',
      'App-Platform': 'WebPlayer',
      ...(clientTok && { 'Client-Token': clientTok }),
    },
    body: JSON.stringify({
      variables,
      operationName: operation,
      extensions: { persistedQuery: { version: 1, sha256Hash: player.hashes[operation] } },
    }),
  });
  if (response.status === 429) {
    const retryAfterSec = Number(response.headers.get('Retry-After'));
    const retryAfterMs = Number.isFinite(retryAfterSec) && retryAfterSec > 0
      ? retryAfterSec * 1000 : 5_000;
    rateLimitUntil = Date.now() + retryAfterMs;
    throw new SpotifyRateLimitedError(retryAfterMs);
  }
  if (response.status === 401 && !retried) {
    invalidateTokens();
    return gql(operation, variables, true, timeoutMs);
  }
  const body = (await response.json().catch(() => null)) as Json | null;
  const errors = (body?.errors as { message?: string }[] | undefined)?.map((e) => e.message ?? '') ?? [];
  // A rebuilt web player retires the old hash: look it up again once.
  if (errors.some((m) => /PersistedQueryNotFound/i.test(m)) && !retried) {
    await webPlayer(true);
    return gql(operation, variables, true, timeoutMs);
  }
  if (!response.ok) throw new Error(`Spotify ${operation} failed (${response.status})`);
  if (!body) throw new Error(`Spotify ${operation} answered with something other than JSON`);
  if (errors.length && !body.data) throw new Error(errors.join('; '));
  return body;
}

// ---- Parsing (SpotifyLibrary.kt) -------------------------------------------------

const obj = (v: unknown): Json | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : null);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const num = (v: unknown): number | null => (typeof v === 'number' ? v : null);
const path = (v: unknown, ...keys: string[]): unknown => keys.reduce<unknown>((at, key) => obj(at)?.[key], v);

/** The widest source: Spotify lists sizes in no fixed order (SpotifyLibrary.largestSource). */
function largest(sources: unknown): string | null {
  let best: { url: string; width: number } | null = null;
  for (const source of arr(sources)) {
    const url = str(path(source, 'url'));
    const width = num(path(source, 'width')) ?? 0;
    if (url && (!best || width > best.width)) best = { url, width };
  }
  return best?.url ?? null;
}

/** The smallest source at least `min` wide, else the widest: list rows don't need 640px. */
function sized(sources: unknown, min = 300): string | null {
  const list = arr(sources)
    .map((s) => ({ url: str(path(s, 'url')), width: num(path(s, 'width')) ?? 0 }))
    .filter((s): s is { url: string; width: number } => !!s.url)
    .sort((a, b) => a.width - b.width);
  return (list.find((s) => s.width >= min) ?? list.at(-1))?.url ?? null;
}

function artistsOf(data: unknown): string {
  return arr(path(data, 'artists', 'items'))
    .map((a) => str(path(a, 'profile', 'name')))
    .filter((n): n is string => !!n?.trim())
    .join(', ');
}

function trackOf(data: unknown, uri: string | null): SpotifyTrack | null {
  const title = str(path(data, 'name'))?.trim();
  if (!title || !uri) return null;
  const album = obj(path(data, 'albumOfTrack'));
  return {
    id: uri.split(':').pop()!,
    title,
    artist: artistsOf(data),
    album: str(album?.name) ?? null,
    durationMs: num(path(data, 'trackDuration', 'totalMilliseconds')) ?? num(path(data, 'duration', 'totalMilliseconds')) ?? 0,
    imageUrl: sized(path(album, 'coverArt', 'sources')),
  };
}

export function parsePlaylistPage(root: Json): SpotifyPage<SpotifyPlaylist> {
  const library = obj(path(root, 'data', 'me', 'libraryV3'));
  if (!library) throw new Error('Spotify library response was empty');
  const raw = arr(library.items);
  const items = raw.flatMap((entry): SpotifyPlaylist[] => {
    const wrapper = obj(path(entry, 'item'));
    if (!wrapper || !str(wrapper.__typename)?.toLowerCase().includes('playlist')) return [];
    const data = obj(wrapper.data);
    if (str(data?.__typename) !== 'Playlist') return [];
    const uri = str(wrapper._uri);
    const name = str(data?.name);
    if (!uri || !name?.trim()) return [];
    return [
      {
        id: uri.split(':').pop()!,
        name,
        owner: str(path(data, 'ownerV2', 'data', 'name')),
        imageUrl: largest(path(arr(path(data, 'images', 'items'))[0], 'sources')),
      },
    ];
  });
  return { items, total: num(library.totalCount) ?? raw.length, raw: raw.length };
}

export function parseTrackPage(root: Json): SpotifyPage<SpotifyTrack> {
  const content = obj(path(root, 'data', 'playlistV2', 'content'));
  if (!content) throw new Error('Spotify playlist response was empty');
  const raw = arr(content.items);
  const items = raw.flatMap((entry) => {
    const data = path(entry, 'itemV2', 'data');
    const track = trackOf(data, str(path(data, 'uri')) ?? str(path(data, '_uri')));
    return track ? [track] : [];
  });
  return { items, total: num(content.totalCount) ?? raw.length, raw: raw.length };
}

export function parseLikedPage(root: Json): SpotifyPage<SpotifyTrack> {
  const tracks = obj(path(root, 'data', 'me', 'library', 'tracks'));
  if (!tracks) throw new Error('Spotify liked songs response was empty');
  const raw = arr(tracks.items);
  const items = raw.flatMap((entry) => {
    const wrapper = path(entry, 'track');
    const data = path(wrapper, 'data');
    const track = trackOf(data, str(path(wrapper, '_uri')) ?? str(path(data, 'uri')));
    return track ? [track] : [];
  });
  return { items, total: num(tracks.totalCount) ?? raw.length, raw: raw.length };
}

export function parseSearchTracks(root: Json): SpotifyTrack[] {
  return arr(path(root, 'data', 'searchV2', 'tracksV2', 'items')).flatMap((entry) => {
    const data = path(entry, 'item', 'data');
    const track = trackOf(data, str(path(data, 'uri')));
    return track ? [track] : [];
  });
}

/** SpotifyCanvasQuery.parse: a playable `.mp4`, or null. */
export function parseCanvas(root: Json): string | null {
  const url = str(path(root, 'data', 'trackUnion', 'canvas', 'url'));
  return url?.startsWith('https://') && /\.mp4(?:[?#]|$)/i.test(url) ? url : null;
}

// ---- What the bridge serves -------------------------------------------------------

export async function playlists(offset: number): Promise<SpotifyPage<SpotifyPlaylist>> {
  const page = parsePlaylistPage(
    await gql('libraryV3', {
      filters: ['Playlists'],
      order: null,
      textFilter: '',
      features: ['LIKED_SONGS', 'YOUR_EPISODES_V2', 'PRERELEASES', 'EVENTS'],
      limit: 50,
      offset,
      flatten: true,
      expandedFolders: [],
      folderUri: null,
      includeFoldersWhenFlattening: false,
    }),
  );
  // Liked Songs is not a playlist to the library query; it always comes first.
  if (offset === 0) page.items.unshift({ id: LIKED_ID, name: 'Liked Songs', owner: null, imageUrl: LIKED_COVER });
  return page;
}

export async function tracks(playlistId: string, offset: number): Promise<SpotifyPage<SpotifyTrack>> {
  if (playlistId === LIKED_ID) return parseLikedPage(await gql('fetchLibraryTracks', { offset, limit: 100 }));
  return parseTrackPage(
    await gql('fetchPlaylist', { uri: `spotify:playlist:${playlistId}`, offset, limit: 100, enableWatchFeedEntrypoint: false }),
  );
}

/** A playlist's name and cover at full size (the library list only carries a thumbnail). */
export async function playlistInfo(playlistId: string): Promise<{ name: string; owner: string | null; imageUrl: string | null; total: number }> {
  if (playlistId === LIKED_ID) {
    const page = parseLikedPage(await gql('fetchLibraryTracks', { offset: 0, limit: 1 }));
    return { name: 'Liked Songs', owner: null, imageUrl: LIKED_COVER, total: page.total };
  }
  const root = await gql('fetchPlaylist', { uri: `spotify:playlist:${playlistId}`, offset: 0, limit: 1, enableWatchFeedEntrypoint: false });
  const playlist = obj(path(root, 'data', 'playlistV2'));
  return {
    name: str(playlist?.name) ?? 'Playlist',
    owner: str(path(playlist, 'ownerV2', 'data', 'name')),
    imageUrl: largest(path(arr(path(playlist, 'images', 'items'))[0], 'sources')),
    total: num(path(playlist, 'content', 'totalCount')) ?? 0,
  };
}

export async function searchTracks(query: string): Promise<SpotifyTrack[]> {
  return parseSearchTracks(
    await gql('searchTracks', {
      searchTerm: query,
      offset: 0,
      limit: 10,
      numberOfTopResults: 5,
      includeAudiobooks: false,
      includePreReleases: false,
      includeAuthors: false,
    }),
  );
}

/** A track's canvas by Spotify id. Signed in only: anonymous tokens are shown none. */
export async function canvas(trackId: string): Promise<string | null> {
  return parseCanvas(await gql('canvas', { trackUri: `spotify:track:${trackId}` }));
}


// ---- Phone-parity Connect start (spclient + dealer) ---------------------------
// Android (ConnectSessionCoordinator.playOnMirrorDevice): a dealer WebSocket
// gives this client a Spotify-Connection-Id, then the play command goes to
// spclient connect-state from a persistent observer device (hobs_…) to the
// hidden page device, with bearer + client-token. Only if spclient refuses
// does the phone fall back to the Web API play command below — the path that
// kept earning 429s on desktop. The hidden page itself is unchanged: same
// sp_dc+sp_key session, muted, aligned by the mirror host.

let observerId: string | null = null;
async function getObserverId(): Promise<string> {
  if (observerId) return observerId;
  const stored = (await browser.storage.local.get('spotify.observerId'))['spotify.observerId'] as string | undefined;
  observerId = stored && /^hobs_[0-9a-f]{40}$/.test(stored)
    ? stored
    : `hobs_${crypto.randomUUID().replaceAll('-', '')}${crypto.randomUUID().replaceAll('-', '').slice(0, 8)}`;
  if (observerId !== stored) await browser.storage.local.set({ 'spotify.observerId': observerId });
  return observerId;
}

/** Dealer frame -> connection id (RemoteCommandParser.parseDealerFrame). */
export function dealerConnectionId(text: string): string | null {
  try {
    const root = JSON.parse(text) as { type?: string; uri?: string; headers?: Record<string, string> };
    if (root.type !== 'message' || !root.uri?.startsWith('hm://pusher/v1/connections/')) return null;
    const raw = root.headers?.['Spotify-Connection-Id'] || root.uri.slice('hm://pusher/v1/connections/'.length);
    const id = decodeURIComponent(raw).trim();
    return id || null;
  } catch {
    return null;
  }
}

/** The spclient play command body (ConnectSessionCoordinator.sendSpclientPlayCommand). */
export function spclientPlayBody(trackUri: string, positionMs: number): string {
  const options: Record<string, unknown> = {
    license: 'on-demand',
    skip_to: { track_uri: trackUri },
    player_options_override: {},
  };
  if (positionMs > 1_500) options.seek_to = Math.round(positionMs);
  return JSON.stringify({
    command: {
      endpoint: 'play',
      context: { uri: trackUri, url: `context://${trackUri}`, metadata: {} },
      play_origin: { feature_identifier: 'spotishit', feature_version: 'connect' },
      options,
    },
  });
}

let observerRegisteredFor: string | null = null;
let lastSpclientStatus: number | null = null;

/**
 * Spotishit registers its observer device with connect-state (PUT
 * devices/<observer>, hidden, can_be_player=false) over the dealer
 * connection before sending commands from it. Desktop never did: the
 * command came from an unregistered observer, spclient refused it, and
 * every start fell through to the Web API play command that earns 429s
 * (2026-12-24 v1.11.10 log: starts=3, status=error 429, page ready).
 */
async function registerObserver(
  observer: string,
  token: string,
  connectionId: string | null,
  clientTok: string | null,
): Promise<void> {
  const key = `${observer}:${connectionId ?? ''}`;
  if (observerRegisteredFor === key) return;
  try {
    const response = await fetch(`${SPCLIENT}connect-state/v1/devices/${observer}`, {
      method: 'PUT',
      signal: AbortSignal.timeout(8_000),
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        'Content-Type': 'application/json; charset=UTF-8',
        'app-platform': 'WebPlayer',
        Origin: WEB_PLAYER,
        Referer: `${WEB_PLAYER}/`,
        ...(clientTok && { 'client-token': clientTok }),
        ...(connectionId && { 'X-Spotify-Connection-Id': connectionId }),
      },
      body: JSON.stringify({
        member_type: 'CONNECT_STATE',
        device: {
          device_info: {
            capabilities: { can_be_player: false, hidden: true, needs_full_player_state: true },
          },
        },
      }),
    });
    if (response.ok) observerRegisteredFor = key;
    else console.warn('wavr: observer registration refused', { status: response.status });
  } catch (error) {
    console.warn('wavr: observer registration failed', error);
  }
}

let dealerSocket: WebSocket | null = null;
let dealerConnection: string | null = null;
let dealerToken: string | null = null;
let dealerOpening: Promise<string | null> | null = null;

/** Opens (or reuses) the dealer socket and waits briefly for its connection id. */
async function dealerConnectionIdFor(token: string): Promise<string | null> {
  if (dealerSocket && dealerToken === token && dealerSocket.readyState <= WebSocket.OPEN) {
    if (dealerConnection) return dealerConnection;
  } else {
    try { dealerSocket?.close(); } catch { /* already gone */ }
    dealerSocket = null; dealerConnection = null; dealerToken = token; dealerOpening = null;
  }
  dealerOpening ??= (async () => {
    for (const host of DEALER_HOSTS) {
      const id = await new Promise<string | null>((resolve) => {
        let settled = false;
        const done = (v: string | null) => { if (!settled) { settled = true; resolve(v); } };
        let ws: WebSocket;
        try {
          ws = new WebSocket(`wss://${host}/?access_token=${encodeURIComponent(token)}`);
        } catch { done(null); return; }
        dealerSocket = ws;
        const timer = setTimeout(() => done(dealerConnection), 4_000);
        ws.onmessage = (event) => {
          const found = dealerConnectionId(String(event.data));
          if (found) { dealerConnection = found; clearTimeout(timer); done(found); }
        };
        ws.onclose = () => {
          clearTimeout(timer);
          if (dealerSocket === ws) { dealerSocket = null; dealerConnection = null; dealerOpening = null; }
          done(null);
        };
        ws.onerror = () => { /* onclose follows */ };
      });
      if (id) return id;
    }
    return null;
  })().finally(() => { /* keep the socket; only the opening promise is spent */ });
  const id = await dealerOpening;
  if (!id) dealerOpening = null;
  return id;
}

/** One spclient Connect play command to the page device. Null = refused/unreachable. */
async function spclientPlay(deviceId: string, trackUri: string, positionMs: number): Promise<PlayOnDeviceResult | null> {
  try {
    const bearer = await accessToken();
    const [observer, connectionId, clientTok] = await Promise.all([
      getObserverId(),
      dealerConnectionIdFor(bearer.token),
      clientToken().catch(() => null),
    ]);
    await registerObserver(observer, bearer.token, connectionId, clientTok);
    const response = await fetch(
      `${SPCLIENT}connect-state/v1/player/command/from/${observer}/to/${encodeURIComponent(deviceId)}`,
      {
        method: 'POST',
        signal: AbortSignal.timeout(8_000),
        headers: {
          Authorization: `Bearer ${bearer.token}`,
          Accept: 'application/json',
          'Content-Type': 'application/json; charset=UTF-8',
          'app-platform': 'WebPlayer',
          Origin: WEB_PLAYER,
          Referer: `${WEB_PLAYER}/`,
          ...(clientTok && { 'client-token': clientTok }),
          ...(connectionId && { 'X-Spotify-Connection-Id': connectionId }),
        },
        body: spclientPlayBody(trackUri, positionMs),
      },
    );
    if (response.ok) return { ok: true, status: response.status, attempts: 1, deviceSeen: true, via: 'spclient' };
    if (response.status === 429) {
      // One rate limit, one command: falling through to the Web API
      // devices-poll + play in this same call only deepens the limit.
      // Report the 429 and set the shared cooldown; the mirror waits
      // out its escalating backoff before the next start.
      const waitMs = retryAfterMs(response.headers.get('retry-after'), 1);
      playerRateLimitUntil = Date.now() + waitMs;
      lastSpclientStatus = 429;
      console.warn('wavr: spclient mirror start rate-limited (429); not falling through to Web API play');
      return { ok: false, status: 429, attempts: 1, deviceSeen: false, retryAfterMs: waitMs, source: 'play', spclientStatus: 429 };
    }
    console.warn('wavr: spclient mirror start refused', { status: response.status, dealer: !!connectionId });
    lastSpclientStatus = response.status;
    return null;
  } catch (error) {
    console.warn('wavr: spclient mirror start failed', error);
    return null;
  }
}

/**
 * Starts [trackUri] on the Spotify Connect device [deviceId] at
 * [positionMs]: the desktop play-count mirror's start command
 * (desktop/src/spotifyPlayMirror.ts), phone parity: the spclient Connect
 * command over a dealer connection first (above), then this Web API half
 * of the Android mirror's sendStart as fallback, hardened:
 *
 *  - Device wait: the page reports its device id the moment registration
 *    is accepted, but Spotify's player API can lag behind and answer the
 *    play command 404. Poll the device list briefly so the command is
 *    only sent once Spotify lists the device (or the wait runs out and
 *    the command is sent anyway, as before).
 *  - Classified retries: 404/429/5xx and network failures retry with
 *    backoff (honouring Retry-After, capped); 401/403 do not, because
 *    retrying cannot fix a rejected session or an account Spotify will
 *    not remote-control — the mirror's play-button fallback is next.
 *
 * Answers the HTTP status instead of throwing on a refusal, so the mirror
 * can fall back to pressing play in the page. Throws only when there is
 * no usable sign-in at all. The bearer never leaves this module.
 */
export interface PlayOnDeviceResult {
  ok: boolean;
  status: number;
  /** Play commands actually sent (device-list polls do not count). */
  attempts: number;
  /** Spotify listed the page device before the command was sent. */
  deviceSeen: boolean;
  /** On a 429, how long Spotify asked us to wait (Retry-After, else our backoff). The mirror must not retry or fall back before this. */
  retryAfterMs?: number;
  /** Where a 429 came from, for the mirror log. */
  source?: 'cooldown' | 'devices' | 'play';
  /** Which start path landed: phone-parity spclient, or the Web API fallback. */
  via?: 'spclient' | 'web-api';
  /** HTTP status spclient refused with before the Web API fallback (log diagnostic). */
  spclientStatus?: number | null;
}

/** Retry-After in ms, capped: a header asking for an hour must not park the mirror for a song, and ignoring it only earns another 429. */
export function retryAfterMs(header: string | null, attempt: number): number {
  // Spotishit clamp: retryAfterMs.coerceIn(1_000, 8_000), else 2 s. A 60 s
  // cooldown here parked the mirror while its land check retried at 8 s,
  // burning all 3 starts inside one rate-limit window.
  const sec = Number(header);
  if (Number.isFinite(sec) && sec > 0) return Math.min(8_000, Math.max(1_000, sec * 1_000));
  return attempt > 1 ? 4_000 : 2_000;
}

const PLAY_RETRY_STATUSES = new Set([404, 429, 500, 502, 503, 504]);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function playOnDevice(
  deviceId: string,
  trackUri: string,
  positionMs: number,
): Promise<PlayOnDeviceResult> {
  // A known Spotify cooldown (a Pathfinder 429 moments ago) applies here
  // too: firing the play command into it only extends the limit and burns
  // one of the mirror's few starts. Report it as the 429 it would get.
  // Phone parity first: spclient Connect command over the dealer
  // connection. A Web API 429 cooldown does not gate it (different path);
  // only a spclient refusal falls through to the Web API command below.
  const spclient = await spclientPlay(deviceId, trackUri, positionMs);
  if (spclient) return spclient;
  const cooldownLeft = playerRateLimitUntil - Date.now();
  if (cooldownLeft > 0) {
    return { ok: false, status: 429, attempts: 0, deviceSeen: false, retryAfterMs: cooldownLeft, source: 'cooldown' };
  }
  const bearer = await accessToken();
  const headers = {
    Authorization: `Bearer ${bearer.token}`,
    'Content-Type': 'application/json',
  };
  // Device wait (best effort): a failed list read never blocks the play.
  // A 429 from the list itself does: polling on, then sending the play
  // anyway, is how one rate limit became three.
  let deviceSeen = false;
  for (let poll = 0; poll < 2 && !deviceSeen; poll++) {
    try {
      const list = await fetch('https://api.spotify.com/v1/me/player/devices', {
        headers,
        signal: AbortSignal.timeout(5_000),
      });
      if (list.ok) {
        const body = (await list.json().catch(() => ({}))) as { devices?: { id?: string }[] };
        deviceSeen = (body.devices ?? []).some((device) => device.id === deviceId);
      } else if (list.status === 429) {
        const waitMs = retryAfterMs(list.headers.get('retry-after'), 1);
        playerRateLimitUntil = Date.now() + waitMs;
        return { ok: false, status: 429, attempts: 0, deviceSeen: false, retryAfterMs: waitMs, source: 'devices' };
      } else if (list.status === 401 || list.status === 403) {
        break; // The play command will say the same; do not burn the wait.
      }
    } catch {
      break;
    }
    if (!deviceSeen && poll < 1) await sleep(700);
  }
  let status = 0;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const response = await fetch(
        `https://api.spotify.com/v1/me/player/play?device_id=${encodeURIComponent(deviceId)}`,
        {
          method: 'PUT',
          headers,
          body: JSON.stringify({ uris: [trackUri], position_ms: Math.max(0, Math.round(positionMs)) }),
          signal: AbortSignal.timeout(8_000),
        },
      );
      status = response.status;
      if (response.ok) return { ok: true, status, attempts: attempt, deviceSeen, via: 'web-api' };
      if (status === 429) {
        // One 429 is the answer, not an invitation to retry inside this
        // call: the mirror schedules the next start after the wait, and
        // the shared cooldown stops search/play fan-out meanwhile.
        const waitMs = retryAfterMs(response.headers.get('retry-after'), attempt);
        playerRateLimitUntil = Date.now() + waitMs;
        return { ok: false, status, attempts: attempt, deviceSeen, retryAfterMs: waitMs, source: 'play' };
      }
      if (!PLAY_RETRY_STATUSES.has(status) || attempt === 3) return { ok: false, status, attempts: attempt, deviceSeen };
      await sleep(attempt * 800);
    } catch (error) {
      // A timeout/network failure is transient like a 5xx; the last one
      // is reported as status 0 so the mirror logs it and falls back.
      if (attempt === 3) {
        console.warn('wavr: Spotify play command failed', error);
        return { ok: false, status: 0, attempts: attempt, deviceSeen };
      }
      await sleep(attempt * 800);
    }
  }
  return { ok: false, status, attempts: 3, deviceSeen };
}

// ---- Sign-in state ---------------------------------------------------------------

interface Prefs {
  connected: boolean;
}
const PREFS_KEY = 'spotify.prefs';

async function prefs(): Promise<Prefs> {
  const stored = (await browser.storage.local.get(PREFS_KEY))[PREFS_KEY] as Partial<Prefs> | undefined;
  return { connected: stored?.connected ?? true };
}

/**
 * Connect/disconnect. On desktop the session lives in wavr's own Electron
 * jar, so disconnecting does what the Android app does: it clears Spotify's
 * cookies (sp_dc, sp_key and the rest of spotify.com) and Spotify's storage
 * keys, and nothing else — no other site or account is touched. In the
 * browser extension the cookies are the user's own browser session, so
 * disconnect there is only the flag: wavr stops using Spotify without
 * signing the browser out of it.
 */
export async function setConnected(connected: boolean): Promise<SpotifyAuthState> {
  const inDesktopApp = browser.runtime.id === 'wavr-desktop';
  if (!connected && inDesktopApp) {
    const cookies = await browser.cookies.getAll({ domain: 'spotify.com' }).catch(() => []);
    await Promise.all(
      cookies.map((cookie) =>
        browser.cookies
          .remove({ url: `https://${cookie.domain.replace(/^\./, '')}${cookie.path || '/'}`, name: cookie.name })
          .catch(() => null),
      ),
    );
    await browser.storage.local.remove([PREFS_KEY, WEB_PLAYER_KEY, 'spotify.deviceId']).catch(() => undefined);
    webPlayerCache = null;
    deviceId = null;
  } else {
    await browser.storage.local.set({ [PREFS_KEY]: { connected } });
  }
  invalidateTokens();
  retryAfter = 0;
  profileCache = null;
  return authState();
}

/** `sp_dc`/`sp_key` arriving or leaving is a Spotify sign-in or sign-out. */
export function isSessionCookie(cookie: Browser.cookies.Cookie): boolean {
  return (cookie.name === 'sp_dc' || cookie.name === 'sp_key') && cookie.domain.endsWith('spotify.com');
}

export function invalidateSession(): void {
  invalidateTokens();
  retryAfter = 0;
  profileCache = null;
}

let profileCache: { name: string; avatarUrl: string | null } | null = null;
/** The missing-sp_key warning is logged once per half session, not per auth read. */
let spKeyWarned = false;

export async function authState(): Promise<SpotifyAuthState> {
  // Both cookies, as the phone sends them: sp_dc alone is a half session
  // (login window closed before sp_key landed). It can still mint, so it
  // is a warning in the log, not a signed-out verdict.
  const session = await sessionCookies();
  const browserSignedIn = !!session.spDc;
  if (browserSignedIn && !session.spKey && !spKeyWarned) {
    spKeyWarned = true;
    console.warn('wavr: Spotify session has sp_dc but no sp_key; sign in again if playback/counting misbehaves');
  }
  if (!browserSignedIn || session.spKey) spKeyWarned = false;
  const { connected } = await prefs();
  const base: SpotifyAuthState = { browserSignedIn, connected, signedIn: false, user: null, problem: null };
  if (!browserSignedIn || !connected) return base;
  try {
    if (!profileCache) {
      const profile = obj(path(await gql('profileAttributes', {}), 'data', 'me', 'profile'));
      profileCache = {
        name: str(profile?.name) ?? str(profile?.username) ?? 'Spotify',
        avatarUrl: sized(path(profile, 'avatar', 'sources'), 64),
      };
    }
    return { ...base, signedIn: true, user: profileCache };
  } catch (error) {
    return { ...base, problem: error instanceof Error ? error.message : String(error) };
  }
}

// ---- Spotify as the catalogue (Android SpotifyCatalog) ----------------------
// Defensive recursive walk keyed on uri/__typename, like the Kotlin collect():
// shape drift in a wrapper must not empty Home/Search.

interface Bag { tracks: Map<string, SpotifyTrack>; albums: Map<string, SpotifyCatalogEntry>; artists: Map<string, SpotifyCatalogEntry>; playlists: Map<string, SpotifyCatalogEntry>; }
const newBag = (): Bag => ({ tracks: new Map(), albums: new Map(), artists: new Map(), playlists: new Map() });

function imageOf(data: Json): string | null {
  return (
    sized(path(data, 'coverArt', 'sources')) ??
    largest(path(arr(path(data, 'images', 'items'))[0], 'sources')) ??
    sized(path(data, 'visuals', 'avatarImage', 'sources')) ??
    sized(path(data, 'avatar', 'sources')) ??
    largest(path(data, 'images')) ??
    str(path(data, 'imageUrl'))
  );
}
function subtitleOf(data: Json, kind: string): string | null {
  if (kind === 'album') return artistsOf(data) || str(path(data, 'date', 'year')) || null;
  if (kind === 'playlist') return str(path(data, 'ownerV2', 'data', 'name')) ?? str(path(data, 'description'));
  return null;
}
function classify(node: Json, bag: Bag): boolean {
  const uri = str(node.uri) ?? str(node._uri);
  const m = uri?.match(/^spotify:(track|album|artist|playlist):([A-Za-z0-9]+)$/);
  if (!m) return false;
  const [, kind, id] = m as unknown as [string, string, string];
  const name = str(node.name)?.trim() ?? str(path(node, 'profile', 'name'))?.trim();
  if (!name) return true;
  if (kind === 'track') { const t = trackOf(node, uri); if (t && !bag.tracks.has(id)) bag.tracks.set(id, t); }
  else {
    const map = kind === 'album' ? bag.albums : kind === 'artist' ? bag.artists : bag.playlists;
    if (!map.has(id)) map.set(id, { kind: kind as SpotifyCatalogEntry['kind'], id, title: name, subtitle: subtitleOf(node, kind), imageUrl: imageOf(node) });
  }
  return true;
}
function walk(node: unknown, bag: Bag, depth = 0): void {
  if (depth > 40 || !node || typeof node !== 'object') return;
  if (Array.isArray(node)) { node.forEach((n) => walk(n, bag, depth + 1)); return; }
  const o = node as Json;
  const entity = classify(o, bag);
  for (const [k, v] of Object.entries(o)) {
    // A track's album/artists and a playlist's owner are references, not results.
    if (entity && ['albumOfTrack', 'artists', 'ownerV2', 'owner'].includes(k)) continue;
    walk(v, bag, depth + 1);
  }
}
export function parseCatalog(root: unknown): Bag { const b = newBag(); walk(root, b); return b; }
const resultsOf = (b: Bag, limit = 30): SpotifySearchResults => ({
  tracks: [...b.tracks.values()].slice(0, limit),
  albums: [...b.albums.values()].slice(0, limit),
  artists: [...b.artists.values()].slice(0, limit),
  playlists: [...b.playlists.values()].slice(0, limit),
});

const searchCache = new Map<string, { at: number; value: SpotifySearchResults }>();
const searchInFlight = new Map<string, Promise<SpotifySearchResults>>();
const totalOf = (v: SpotifySearchResults) =>
  v.tracks.length + v.albums.length + v.artists.length + v.playlists.length;

/** Android spotifySearchRows ranking: official title first, sped/slowed/
 *  karaoke/cover twins below, stable otherwise. */
function rankTracks(query: string, tracks: SpotifyTrack[]): SpotifyTrack[] {
  const q = query.trim().toLowerCase();
  const derivatives = ['sped', 'slowed', 'karaoke', 'cover', 'tribute', 'nightcore', 'reverb', 'instrumental', 'remix']
    .filter((d) => !q.includes(d));
  return tracks
    .map((track, i) => {
      const title = track.title.toLowerCase();
      let score = 0;
      if (title === q) score += 100;
      else if (title.startsWith(`${q} `) || title.startsWith(`${q}-`) || title.startsWith(`${q}(`)) score += 80;
      else if (title.startsWith(q)) score += 60;
      else if (title.includes(q)) score += 30;
      if (track.artist && q.includes(track.artist.toLowerCase())) score += 20;
    if (derivatives.some((d) => title.includes(d) || (track.album ?? '').toLowerCase().includes(d))) score -= 50;
      return { track, i, score };
    })
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .map(({ track }) => track);
}

let suggestBroken = false;

/**
 * Typing search, the Spotishit way (credit to Spotishit by obeliskbots,
 * with permission; mechanism reimplemented, as in Android
 * SpotifyCatalog.searchSuggest): the light searchSuggestions operation
 * answers top results only, instead of the full searchDesktop page
 * (tracks/albums/artists/playlists/audiobooks) on every keystroke. If
 * Spotify rejects that operation, fall back to a small full search and
 * stop asking the broken operation this session. A 429 throws at once:
 * typing never waits out a cooldown and never fans out.
 */
async function searchSuggest(query: string): Promise<SpotifySearchResults> {
  if (!suggestBroken) {
    try {
      const root = await gql(
        'searchSuggestions',
        {
          query: query.trim(),
          limit: 20,
          numberOfTopResults: 20,
          offset: 0,
          includeAuthors: false,
          includeAlbumPreReleases: false,
          includeEpisodeContentRatingsV2: false,
        },
        false,
        4_000,
      );
      const results = resultsOf(parseCatalog(root), 20);
      if (totalOf(results) > 0) return results;
    } catch (error) {
      if (error instanceof SpotifyRateLimitedError) throw error;
      // Only a hash rejection demotes typing for the session
      // (Spotishit / phone SpotifyCatalog.kt); timeouts/500s throw so
      // rows already on screen stay put instead of firing searchDesktop.
      if (/PersistedQueryNotFound|\(412\)/.test(error instanceof Error ? error.message : String(error))) {
        suggestBroken = true;
      } else {
        throw error;
      }
    }
  }
  return searchCatalogUncached(query, true);
}

export async function searchCatalog(query: string, fast = false): Promise<SpotifySearchResults> {
  const base = query.trim().normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ');
  const key = `${fast ? 'fast' : 'full'}:${base}`;
  const hit = searchCache.get(key);
  // Android cachedShelf: fresh 180s, single-flight, empty never cached
  // (the next keystroke/submit retries), and a stale copy — including
  // the other speed's copy of this same text — is served when a refresh
  // fails instead of an error/empty.
  if (hit && Date.now() - hit.at < 180_000) return hit.value;
  const flying = searchInFlight.get(key);
  if (flying) return flying;
  const stale = hit?.value ?? searchCache.get(`${fast ? 'full' : 'fast'}:${base}`)?.value;
  const run = (fast ? searchSuggest(query) : searchCatalogUncached(query))
    .then((value) => {
      const ranked = { ...value, tracks: rankTracks(query, value.tracks) };
      if (totalOf(ranked) === 0) return stale && totalOf(stale) > 0 ? stale : ranked;
      searchCache.set(key, { at: Date.now(), value: ranked });
      // Spotishit cache sizes: 120 typing answers, 24 full pages.
      const cap = fast ? 120 : 24;
      const mine = [...searchCache.keys()].filter((k) => k.startsWith(fast ? 'fast:' : 'full:'));
      while (mine.length > cap) searchCache.delete(mine.shift()!);
      return ranked;
    })
    .catch((error: unknown) => {
      if (stale && totalOf(stale) > 0) return stale;
      throw error;
    })
    .finally(() => searchInFlight.delete(key));
  searchInFlight.set(key, run);
  return run;
}

async function searchCatalogUncached(query: string, fast = false): Promise<SpotifySearchResults> {
  const variables = {
    searchTerm: query,
    offset: 0,
    limit: fast ? 10 : 20,
    numberOfTopResults: 5,
    includeAudiobooks: true,
    includeAuthors: false,
    includePreReleases: false,
    includeArtistHasConcertsField: false,
    includeLocalConcertsField: false,
  };
  // In a known cooldown, don't hammer Spotify with a fresh fan-out.
  // Typing (fast) never waits: previous/prefix rows cover the gap and
  // the next keystroke retries. A committed search waits the cooldown
  // out once, capped at 8s (Android retryOn429) — never retries inside
  // the window Spotify named, which only extends it.
  const cooldownLeft = rateLimitUntil - Date.now();
  if (cooldownLeft > 0) {
    if (fast || cooldownLeft > 8_000) throw new SpotifyRateLimitedError(cooldownLeft);
    await new Promise((r) => setTimeout(r, cooldownLeft + 250));
  }
  try {
    const primary = resultsOf(parseCatalog(await gql('searchDesktop', variables)), fast ? 10 : 20);
    if (totalOf(primary) > 0 || fast) return primary;
  } catch (error) {
    if (error instanceof SpotifyRateLimitedError) {
      // A 429 must NOT fan out into four tab searches.
      if (fast || error.retryAfterMs > 8_000) throw error;
      await new Promise((r) => setTimeout(r, error.retryAfterMs + 250));
      return resultsOf(parseCatalog(await gql('searchDesktop', variables)), fast ? 10 : 20);
    }
    if (fast) throw error;
    /* other failures: tab ops below, like Android */
  }
  const bag = newBag();
  await Promise.all((['searchTracks', 'searchAlbums', 'searchArtists', 'searchPlaylists'] as Operation[]).map(async (op) => {
    try { walk(await gql(op, variables), bag); } catch { /* keep what we have */ }
  }));
  return resultsOf(bag, 20);
}


let lastWarmAt = 0;

/** Warm token + Pathfinder connection before the first letter
 *  (Spotishit SearchApi.warm, throttled to once a minute). */
export async function warmSearch(): Promise<void> {
  if (Date.now() - lastWarmAt < 60_000) return;
  lastWarmAt = Date.now();
  try {
    await accessToken();
    await fetch(PATHFINDER, { method: 'GET', signal: AbortSignal.timeout(6_000) }).catch(() => undefined);
  } catch {
    // Signed out / offline: the first real search pays, as before.
  }
}

let homeCache: { at: number; shelves: SpotifyHomeShelf[] } | null = null;
export async function homeCatalog(): Promise<SpotifyHomeShelf[]> {
  if (homeCache && Date.now() - homeCache.at < 5 * 60_000) return homeCache.shelves;
  const root = await gql('home', {
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    sp_t: 'wavr-desktop', facet: '', sectionItemsLimit: 20,
    homeEndUserIntegration: 'INTEGRATION_WEB_PLAYER',
    includeHomeChapterVideoCards: false, includeEpisodeContentRatingsV2: true,
  });
  const shelves: SpotifyHomeShelf[] = [];
  const visit = (node: unknown, depth: number): void => {
    if (depth > 30 || !node || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach((n) => visit(n, depth + 1)); return; }
    const o = node as Json;
    if (o.sectionItems) {
      const title = str(path(o, 'data', 'title', 'transformedLabel')) ?? str(path(o, 'title', 'transformedLabel')) ?? str(o.title) ?? '';
      const bag = parseCatalog(o.sectionItems);
      const items: SpotifyCatalogEntry[] = [
        ...[...bag.tracks.values()].map((t): SpotifyCatalogEntry => ({ kind: 'track', id: t.id, title: t.title, subtitle: t.artist || null, imageUrl: t.imageUrl })),
        ...bag.playlists.values(), ...bag.albums.values(), ...bag.artists.values(),
      ].slice(0, 20);
      if (items.length) shelves.push({ title: title || 'Made for you', items });
    }
    Object.values(o).forEach((v) => visit(v, depth + 1));
  };
  visit(root, 0);
  // Same shelf can repeat in nested wrappers; keep first by title+first item.
  const seen = new Set<string>();
  const deduped = shelves.filter((s) => { const k = `${s.title}|${s.items[0]?.id}`; return !seen.has(k) && !!seen.add(k); });
  homeCache = { at: Date.now(), shelves: deduped };
  return deduped;
}

export async function catalogTracks(kind: 'album' | 'artist', id: string): Promise<{ name: string; imageUrl: string | null; tracks: SpotifyTrack[] }> {
  if (kind === 'album') {
    const tracks: SpotifyTrack[] = []; let name = 'Album'; let imageUrl: string | null = null;
    for (let offset = 0; offset < 500; offset += 50) {
      const root = await gql('getAlbum', { uri: `spotify:album:${id}`, locale: '', offset, limit: 50 });
      const album = obj(path(root, 'data', 'albumUnion'));
      name = str(album?.name) ?? name; imageUrl = (album && imageOf(album)) ?? imageUrl;
      const page = [...parseCatalog(root).tracks.values()].filter((t) => !tracks.some((x) => x.id === t.id));
      tracks.push(...page.map((t) => ({ ...t, album: t.album ?? name, imageUrl: t.imageUrl ?? imageUrl })));
      if (page.length < 50) break;
    }
    return { name, imageUrl, tracks };
  }
  const root = await gql('queryArtistOverview', { uri: `spotify:artist:${id}`, locale: '', includePrerelease: true });
  const artist = obj(path(root, 'data', 'artistUnion'));
  const name = str(path(artist, 'profile', 'name')) ?? 'Artist';
  return { name, imageUrl: artist ? imageOf(artist) : null, tracks: [...parseCatalog(root).tracks.values()].slice(0, 50) };
}

/** Saves or removes a track from the linked Spotify account's Liked Songs (Spotishit LibraryCatalog). */
export async function setLiked(trackId: string, liked: boolean): Promise<void> {
  const id = trackId.trim().replace(/^spotify:track:/, '');
  if (!id) return;
  const op: Operation = liked ? 'addToLibrary' : 'removeFromLibrary';
  await gql(op, { libraryItemUris: [`spotify:track:${id}`] });
}

/** Batch checks which Spotify track IDs are saved in the user's Liked Songs. */
export async function areLiked(trackIds: string[]): Promise<Record<string, boolean>> {
  const clean = [...new Set(trackIds.map((t) => t.trim().replace(/^spotify:track:/, '')).filter(Boolean))];
  const out: Record<string, boolean> = {};
  if (!clean.length) return out;
  for (let i = 0; i < clean.length; i += 50) {
    const chunk = clean.slice(i, i + 50);
    const uris = chunk.map((id) => `spotify:track:${id}`);
    const root = await gql('areEntitiesInLibrary', { uris });
    const list = arr(path(root, 'data', 'lookup'));
    for (let j = 0; j < chunk.length; j++) {
      const entry = obj(list[j]);
      const data = obj(entry?.data);
      out[chunk[j]!] = Boolean(data?.saved);
    }
  }
  return out;
}
