import { app, BrowserWindow, ipcMain, net, safeStorage, shell, type BrowserWindow as BW } from 'electron';
import crypto from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { join } from 'node:path';

/**
 * Built-in Tidal and Qobuz lossless, as the phone's LosslessProviders +
 * ZarzSession (shared/.../data/sources/lossless): catalogue search against
 * each service's own public web API, streams through the `api.zarz.moe/v2`
 * broker the SpotiFLAC extensions use. The broker session is HMAC-signed,
 * bootstraps silently when it can, and only asks for its one-time captcha
 * check when it must; the session record is kept sealed with the OS
 * keychain (the addons.ts pattern), never in the plain settings file and
 * never handed to the page.
 *
 * A Tidal DASH manifest comes back as a `data:application/dash+xml` URL
 * with its segment URLs rewritten to `wavr-media://`, so Shaka (and the
 * download/automix manifest assembler, which already reads data: URLs)
 * fetches the segments through the main process without an Origin, which
 * Tidal's CDN refuses. A BTS answer is a plain FLAC URL, preferred as-is.
 */

export type LosslessProviderId = 'tidal' | 'qobuz';

export interface LosslessTrackRow {
  id: string;
  title: string;
  artist: string;
  album: string | null;
  durationSec: number | null;
  artwork: string | null;
  explicit: boolean;
}

export interface LosslessStreamResult {
  url: string | null;
  transport: 'dash' | null;
  codec: string | null;
  sampleRateHz: number | null;
  bitDepth: number | null;
  error: string | null;
  /** The broker wants its one-time browser check: Settings › Addons has the Verify button. */
  needsVerify: boolean;
}

export interface LosslessProviderStatus {
  verified: boolean;
  captchaRequired: boolean;
  expiresAtMs: number | null;
}

export type LosslessStatus = Record<LosslessProviderId, LosslessProviderStatus>;

type Json = Record<string, unknown>;

const BROKER = 'https://api.zarz.moe/v2';
/** Where the captcha page sends its grant in the in-app window flow; the window catches it, the OS never opens it. */
const CALLBACK = 'mornye://session-grant';
/** Sent on every broker and catalogue call, as the phone sends it (LOSSLESS_USER_AGENT). */
const USER_AGENT = 'wavr/1.0';
const CALL_TIMEOUT_MS = 10_000;
const CATALOGUE_TIMEOUT_MS = 8_000;
const VERIFY_TIMEOUT_MS = 5 * 60_000;

class VerificationRequired extends Error {
  override readonly name = 'VerificationRequired';
  constructor() {
    super('Verification required');
  }
}

class ZarzError extends Error {
  override readonly name = 'ZarzError';
}

const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (o: Json, name: string): string => {
  const v = o[name];
  return typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '';
};
const num = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const sha256Hex = (text: string) => crypto.createHash('sha256').update(text, 'utf8').digest('hex');
const hmac = (key: string, message: string) =>
  crypto.createHmac('sha256', key).update(message, 'utf8').digest('base64url');
const randomHex = (bytes: number) => crypto.randomBytes(bytes).toString('hex');

// ---- What's kept on disk -------------------------------------------------------

/** A string encrypted with the OS keychain when it has one, else as is (addons.ts). */
interface Sealed {
  sealed: boolean;
  data: string;
}

function seal(text: string): Sealed {
  if (safeStorage.isEncryptionAvailable()) return { sealed: true, data: safeStorage.encryptString(text).toString('base64') };
  return { sealed: false, data: text };
}

function unseal(value: Sealed | undefined): string | null {
  if (!value) return null;
  try {
    return value.sealed ? safeStorage.decryptString(Buffer.from(value.data, 'base64')) : value.data;
  } catch {
    return null;
  }
}

let stored: Record<string, Sealed> | null = null;
const storeFile = () => join(app.getPath('userData'), 'wavr-lossless.json');

function readStore(): Record<string, Sealed> {
  if (stored) return stored;
  try {
    const parsed = JSON.parse(readFileSync(storeFile(), 'utf8')) as unknown;
    stored = isObject(parsed) ? (parsed as Record<string, Sealed>) : {};
  } catch {
    stored = {};
  }
  return stored;
}

function writeRecord(key: string, text: string): void {
  stored = { ...readStore(), [key]: seal(text) };
  const file = storeFile();
  try {
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(`${file}.tmp`, JSON.stringify(stored), { mode: 0o600 });
    renameSync(`${file}.tmp`, file);
  } catch (error) {
    console.warn('wavr: lossless: could not save the session record', error);
  }
}

// ---- The broker session (ZarzSession.kt) ----------------------------------------

interface SessionRecord {
  installId: string;
  sessionId: string;
  sessionSecret: string;
  /** Epoch ms the broker stated the session ends; 0 when none is held or it stated no end. */
  expiresAtMs: number;
  /** Whether this install ever held a session; a cleared record keeps its install id for silent re-grant. */
  hadSession: boolean;
  issuedAtMs: number;
  /** Persisted silent-bootstrap backoff: a captcha answer is not re-asked on every track or restart. */
  bootstrapBackoffUntilMs: number;
  bootstrapState: string;
}

const freshRecord = (): SessionRecord => ({
  installId: randomHex(16),
  sessionId: '',
  sessionSecret: '',
  expiresAtMs: 0,
  hadSession: false,
  issuedAtMs: 0,
  bootstrapBackoffUntilMs: 0,
  bootstrapState: '',
});

const usable = (r: SessionRecord, nowMs: number) =>
  !!r.sessionId && !!r.sessionSecret && (r.expiresAtMs === 0 || nowMs < r.expiresAtMs);

/** The broker's stated end, in whatever shape it arrived; 0 when it stated none. */
function expiryFrom(fields: Json, nowMs: number): number {
  const stated = str(fields, 'expires_at').trim();
  let statedMs = 0;
  if (stated) {
    const asNumber = Number(stated);
    if (Number.isFinite(asNumber) && asNumber > 1_000_000_000) {
      statedMs = asNumber > 10_000_000_000 ? asNumber : asNumber * 1000;
    } else {
      const parsed = Date.parse(stated.replace(' ', 'T'));
      if (Number.isFinite(parsed)) statedMs = parsed;
    }
  }
  const seconds = num(fields.expires_in);
  // Broker fields disagree in the wild; the later plausible end wins.
  const ends = [statedMs, seconds && seconds > 0 ? nowMs + seconds * 1000 : 0].filter((end) => end > nowMs - 60_000);
  return ends.length ? Math.max(...ends) : 0;
}

const UNKNOWN_GRANT_MS = 55 * 60_000;
const JUST_EXPIRED_MS = 24 * 60 * 60_000;
const REFRESH_RETRY_MS = 30_000;
const REFRESH_IMMINENT_MS = 90_000;
const PROVIDER_RETRY_MS = 700;
const BREAKER_MS = 60_000;
const WINDOW_SECONDS = 300;

/** Mornye's `protocol::signed_headers`, as the phone ports it. */
function signedHeaders(
  record: SessionRecord,
  appVersion: string,
  method: string,
  path: string,
  body: string,
  nowMs: number,
  nonce: string,
): Record<string, string> {
  const timestamp = new Date(nowMs).toISOString();
  const hash = sha256Hex(body);
  const window = Math.floor(nowMs / 1000 / WINDOW_SECONDS);
  const rolling = hmac(record.sessionSecret, `${window}:${record.sessionId}`);
  const signing = ['ZARZ-HMAC-V1', method, path, '', hash, timestamp, nonce, record.sessionId, appVersion, 'extension'].join('\n');
  return {
    'X-Zarz-Session': record.sessionId,
    'X-Zarz-Timestamp': timestamp,
    'X-Zarz-Nonce': nonce,
    'X-Zarz-Body-SHA256': hash,
    'X-Zarz-Signature': hmac(rolling, signing),
    'X-Zarz-App-Version': appVersion,
    'X-Zarz-Platform': 'extension',
  };
}

type RefreshResult = 'renewed' | 'refused' | 'transient';

class ZarzSession {
  private record: SessionRecord;
  private readonly key: string;
  private lock: Promise<unknown> = Promise.resolve();
  private bootstrapLock: Promise<unknown> = Promise.resolve();
  private lastRefreshFailureMs = 0;
  private lastRefreshSuccessMs = 0;
  private consecutiveRefusals = 0;
  private breakerOpenUntilMs = 0;
  private lastCaptchaRebootstrapMs = 0;

  constructor(private readonly appVersion: string) {
    this.key = `zarz_session_${appVersion.split('@')[0]}`;
    const saved = unseal(readStore()[this.key]);
    let record = freshRecord();
    if (saved) {
      try {
        record = { ...freshRecord(), ...(JSON.parse(saved) as Partial<SessionRecord>) };
      } catch {
        record = freshRecord();
      }
    }
    this.record = record;
    if (record.issuedAtMs > 0) this.lastRefreshSuccessMs = record.issuedAtMs;
  }

  get verified(): boolean {
    return usable(this.record, Date.now());
  }

  get captchaRequired(): boolean {
    return this.record.bootstrapState === 'captcha-required' && !this.verified;
  }

  get expiresAtMs(): number | null {
    return this.verified && this.record.expiresAtMs > 0 ? this.record.expiresAtMs : null;
  }

  status(): LosslessProviderStatus {
    return { verified: this.verified, captchaRequired: this.captchaRequired, expiresAtMs: this.expiresAtMs };
  }

  private withLock<T>(run: () => Promise<T>): Promise<T> {
    const next = this.lock.then(run, run);
    this.lock = next.catch(() => {});
    return next;
  }

  private save(next: SessionRecord, keepBootstrapState = false): void {
    this.record =
      usable(next, Date.now()) && !keepBootstrapState
        ? { ...next, hadSession: true, bootstrapBackoffUntilMs: 0, bootstrapState: 'verified' }
        : usable(next, Date.now())
          ? { ...next, hadSession: true }
          : next;
    writeRecord(this.key, JSON.stringify(this.record));
    if (this.verified) {
      this.consecutiveRefusals = 0;
      this.breakerOpenUntilMs = 0;
      this.lastCaptchaRebootstrapMs = 0;
      if (this.record.issuedAtMs > 0) this.lastRefreshSuccessMs = this.record.issuedAtMs;
    }
  }

  /** Broker stated no end: assume a short grant and renew well before it. */
  private syntheticExpiryMs(): number {
    const nowMs = Date.now();
    const oldLife = this.record.expiresAtMs - this.record.issuedAtMs;
    return nowMs + (oldLife >= 60_000 && oldLife <= 24 * 60 * 60_000 ? oldLife : UNKNOWN_GRANT_MS);
  }

  /** Drops [stale] (if still the one held); the install id stays, so a silent re-grant stays possible. */
  private lose(stale: SessionRecord): void {
    if (this.record !== stale || !stale.sessionId) return;
    this.save({ ...stale, sessionId: '', sessionSecret: '', expiresAtMs: 0, issuedAtMs: 0, hadSession: true });
  }

  private async send(method: string, url: string, body: string | null, headers: Record<string, string>): Promise<{ code: number; fields: Json }> {
    const response = await net.fetch(url, {
      method,
      headers: { Accept: 'application/json', 'User-Agent': USER_AGENT, ...headers },
      ...(body !== null ? { body } : {}),
      credentials: 'omit',
      signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
    });
    const text = await response.text();
    let fields: Json = {};
    try {
      const parsed = JSON.parse(text) as unknown;
      if (isObject(parsed)) fields = parsed;
    } catch {
      // A non-JSON answer reads as no fields; the status code decides.
    }
    return { code: response.status, fields };
  }

  /**
   * The captcha page to show, or '' when the broker granted a session
   * outright. [callback] is where the page sends its grant: the loopback
   * URL for the system browser, or CALLBACK caught inside an app window.
   */
  verificationUrl(callback: string = CALLBACK): Promise<string> {
    return this.withLock(async () => {
      const { code, fields } = await this.send(
        'GET',
        `${BROKER}/bootstrap?app_version=${encodeURIComponent(this.appVersion)}&install_id=${this.record.installId}`,
        null,
        {},
      );
      if (code < 200 || code > 299) throw new ZarzError(`Verification service returned HTTP ${code}`);
      const nowMs = Date.now();
      if (str(fields, 'session_id') && str(fields, 'session_secret')) {
        this.save({
          ...this.record,
          sessionId: str(fields, 'session_id'),
          sessionSecret: str(fields, 'session_secret'),
          expiresAtMs: expiryFrom(fields, nowMs) || this.syntheticExpiryMs(),
          issuedAtMs: nowMs,
        });
        return '';
      }
      let url = str(fields, 'auth_url') || str(fields, 'challenge_url');
      if (!url && str(fields, 'challenge_id')) {
        url = `${BROKER}/challenge?id=${encodeURIComponent(str(fields, 'challenge_id'))}&cb=${encodeURIComponent(`${CALLBACK}?cb_version=v2grant`)}`;
      }
      if (!url) throw new ZarzError('Verification service returned neither a session nor a challenge');
      if (callback === CALLBACK) return url;
      // As Mornye's desktop flow: the challenge page with `cb` replaced outright.
      const builder = new URL(str(fields, 'challenge_url') || url);
      builder.searchParams.set('cb', callback);
      return builder.toString();
    });
  }

  /** Trades the grant from the captcha callback for a session. */
  completeGrant(grant: string): Promise<void> {
    return this.withLock(async () => {
      const body = JSON.stringify({
        grant,
        install_id: this.record.installId,
        app_version: this.appVersion,
        platform: 'extension',
      });
      const { code, fields } = await this.send('POST', `${BROKER}/session/exchange`, body, { 'Content-Type': 'application/json' });
      if (code < 200 || code > 299) throw new ZarzError(`Verification was not accepted (HTTP ${code})`);
      if (!str(fields, 'session_id') || !str(fields, 'session_secret')) throw new ZarzError('Verification response held no session');
      const nowMs = Date.now();
      this.save({
        ...this.record,
        sessionId: str(fields, 'session_id'),
        sessionSecret: str(fields, 'session_secret'),
        expiresAtMs: expiryFrom(fields, nowMs) || this.syntheticExpiryMs(),
        issuedAtMs: nowMs,
      });
      console.info(`wavr: lossless: ${this.appVersion} verified until ${new Date(this.record.expiresAtMs).toISOString()}`);
    });
  }

  /**
   * Asks the broker for a fresh session without showing anything. True only
   * when it granted one outright; a captcha challenge is not followed here —
   * that stays the listener's explicit Verify tap. Single-flight and backed
   * off (persisted), so parallel searches/streams cannot hammer /bootstrap
   * into keeping this install flagged for the captcha.
   */
  trySilentRebootstrap(): Promise<boolean> {
    const next = this.bootstrapLock.then(
      () => this.trySilentRebootstrapLocked(),
      () => this.trySilentRebootstrapLocked(),
    );
    this.bootstrapLock = next.catch(() => {});
    return next;
  }

  private async trySilentRebootstrapLocked(): Promise<boolean> {
    const nowMs = Date.now();
    const backoffUntil = Math.max(this.lastCaptchaRebootstrapMs + 10 * 60_000, this.record.bootstrapBackoffUntilMs);
    if (nowMs < backoffUntil) return false;
    let url: string;
    try {
      url = await this.verificationUrl();
    } catch (error) {
      this.save(
        { ...this.record, bootstrapBackoffUntilMs: Date.now() + 2 * 60_000, bootstrapState: `failed:${error instanceof Error ? error.message : String(error)}` },
        true,
      );
      console.warn(`wavr: lossless: ${this.appVersion} silent bootstrap failed: ${String(error)}; backoff 2m`);
      return false;
    }
    if (url) {
      this.lastCaptchaRebootstrapMs = Date.now();
      this.save(
        { ...this.record, bootstrapBackoffUntilMs: this.lastCaptchaRebootstrapMs + 10 * 60_000, bootstrapState: 'captcha-required' },
        true,
      );
      console.warn(`wavr: lossless: ${this.appVersion} needs the one-time browser check (captcha); other sources serve, retry after 10m`);
      return false;
    }
    console.info(`wavr: lossless: ${this.appVersion} silent bootstrap granted, verified until ${new Date(this.record.expiresAtMs).toISOString()}`);
    return true;
  }

  /** Renews a session in its last stretch, or silently bootstraps when none is held. Watcher + prewarm entry. */
  async renewOrCheck(): Promise<void> {
    const result = await this.refreshResult(true);
    if (result === 'refused') {
      if (!(await this.trySilentRebootstrap())) this.lose(this.record);
    } else if (result === 'transient' && !this.verified) {
      await this.trySilentRebootstrap();
    }
  }

  private refreshResult(onlyIfDue: boolean, respectBackoff = onlyIfDue, expected?: SessionRecord): Promise<RefreshResult> {
    return this.withLock(async () => {
      // The record moved since the caller was refused: somebody else's
      // renewal already did this job, and renewing again would rotate the
      // secret under their retry.
      if (expected && this.record !== expected) return 'renewed';
      const nowMs = Date.now();
      if (respectBackoff && nowMs - this.lastRefreshFailureMs < REFRESH_RETRY_MS) return 'transient';
      const expiry = this.record.expiresAtMs;
      // A session minutes (or hours) past its stated end may still renew —
      // the broker is the authority. Only a long-dead or secret-less record
      // is refused without asking.
      const justExpired = expiry > 0 && nowMs - expiry >= 0 && nowMs - expiry <= JUST_EXPIRED_MS;
      if (!usable(this.record, nowMs) && !justExpired) return 'refused';
      const remainingMs = expiry > 0 ? expiry - nowMs : null;
      const lifeMs = expiry > 0 && this.record.issuedAtMs > 0 ? expiry - this.record.issuedAtMs : null;
      // Renew before expiry, scaled to grant life: last hour for a long
      // grant, ~1/3 of life left for a short one.
      const dueWindowMs =
        lifeMs !== null && lifeMs > 0
          ? Math.min(60 * 60_000, Math.max(90_000, lifeMs / 3))
          : remainingMs !== null
            ? Math.min(60 * 60_000, Math.max(90_000, remainingMs / 2))
            : UNKNOWN_GRANT_MS / 3;
      if (onlyIfDue && remainingMs !== null && remainingMs > dueWindowMs) return 'transient';
      // Short-lived sessions sit inside their renewal window for their whole
      // life; one proactive renewal per half-window is plenty unless the end
      // is genuinely imminent, or parallel calls get refused in turn.
      const minIntervalMs = Math.max(30_000, dueWindowMs / 2);
      if (
        onlyIfDue &&
        this.lastRefreshSuccessMs > 0 &&
        nowMs - this.lastRefreshSuccessMs < minIntervalMs &&
        (remainingMs ?? Number.MAX_SAFE_INTEGER) > REFRESH_IMMINENT_MS
      ) {
        return 'transient';
      }
      const body = JSON.stringify({ install_id: this.record.installId });
      let result: RefreshResult;
      try {
        const signed = signedHeaders(this.record, this.appVersion, 'POST', '/v2/session/refresh', body, nowMs, randomHex(12));
        const { code, fields } = await this.send('POST', `${BROKER}/session/refresh`, body, {
          ...signed,
          'Content-Type': 'application/json',
        });
        if (code >= 200 && code <= 299) {
          this.save({
            ...this.record,
            sessionId: str(fields, 'session_id') || this.record.sessionId,
            sessionSecret: str(fields, 'session_secret') || this.record.sessionSecret,
            // No stated end on a successful refresh must not keep the old
            // (near/past) end, or the renewed session reads expired minutes later.
            expiresAtMs: expiryFrom(fields, nowMs) || this.syntheticExpiryMs(),
            issuedAtMs: nowMs,
          });
          result = 'renewed';
        } else {
          console.warn(`wavr: lossless: ${this.appVersion} session refresh returned HTTP ${code}`);
          result = code === 401 || code === 403 || code === 428 ? 'refused' : 'transient';
        }
      } catch (error) {
        console.warn(`wavr: lossless: ${this.appVersion} session refresh failed: ${String(error)}`);
        result = 'transient';
      }
      if (result === 'renewed') {
        this.lastRefreshFailureMs = 0;
        this.lastRefreshSuccessMs = Date.now();
      } else if (result === 'transient') {
        this.lastRefreshFailureMs = Date.now();
      }
      return result;
    });
  }

  /** A signed POST to [path] under the broker. Throws VerificationRequired when unverified. */
  post(path: string, body: Json, headers: Record<string, string> = {}): Promise<Json> {
    return this.call('POST', path, JSON.stringify(body), headers);
  }

  /** A signed GET; [path] may carry a query, which (as in Mornye) is not part of the signature. */
  get(path: string): Promise<Json> {
    return this.call('GET', path, null, {});
  }

  private async call(method: string, path: string, text: string | null, headers: Record<string, string>): Promise<Json> {
    if (Date.now() < this.breakerOpenUntilMs) throw new VerificationRequired();
    await this.refreshResult(true);
    let providerRetries = 0;
    let refusalRetried = false;
    let rebootstrapTried = false;
    for (;;) {
      const current = this.record;
      if (!usable(current, Date.now())) {
        const expiry = current.expiresAtMs;
        const justExpired = expiry > 0 && Date.now() - expiry >= 0 && Date.now() - expiry <= JUST_EXPIRED_MS;
        if (justExpired && current.sessionId) {
          const renewed = await this.refreshResult(false, false, current);
          if (renewed === 'renewed') continue;
          if (renewed === 'transient') throw new VerificationRequired();
          if (await this.trySilentRebootstrap()) continue;
        }
        // No usable session: one silent first-time bootstrap before
        // refusing. Captcha answers back off inside it, so this cannot loop.
        if (await this.trySilentRebootstrap()) continue;
        this.lose(current);
        throw new VerificationRequired();
      }
      const signed = signedHeaders(current, this.appVersion, method, `/v2${path.split('?')[0]}`, text ?? '', Date.now(), randomHex(12));
      const { code, fields } = await this.send(method, BROKER + path, text, {
        ...signed,
        ...(text !== null ? { 'Content-Type': 'application/json' } : {}),
        ...headers,
      });
      const errorCode = str(fields, 'code').toUpperCase();
      const origin = str(fields, 'origin').toLowerCase();
      if (code >= 200 && code <= 299) {
        this.consecutiveRefusals = 0;
        return fields;
      }
      if ((code === 502 || code === 503 || code === 504) && providerRetries < 2) {
        // A gateway/provider 5xx is not a session problem: back off and ask
        // again, never refresh the session for it.
        providerRetries += 1;
        console.warn(`wavr: lossless: ${this.appVersion} HTTP ${code} for ${path} code=${errorCode} origin=${origin}, retry ${providerRetries}`);
        await sleep(PROVIDER_RETRY_MS * providerRetries * providerRetries);
        continue;
      }
      if ((code === 401 && errorCode === 'SESSION_INVALID') || code === 428 || code === 403) {
        // A refusal is not yet a lost session: renew silently once and
        // retry. A 403 that survives renewal can be the capability or the
        // provider being refused, so that call alone falls back and the
        // session is kept.
        console.warn(`wavr: lossless: ${this.appVersion} broker refused ${path} with HTTP ${code} code=${errorCode} origin=${origin}`);
        if (!refusalRetried) {
          refusalRetried = true;
          if (this.record !== current) continue;
          const renewed = await this.refreshResult(false, false, current);
          if (renewed === 'renewed') continue;
          if (renewed === 'refused') {
            if (await this.trySilentRebootstrap()) continue;
            this.lose(current);
            throw new VerificationRequired();
          }
          if (code !== 403) this.noteRefusal();
          if (code === 403) throw new ZarzError(`HTTP 403 for ${path}: renewal could not get through`);
          throw new VerificationRequired();
        }
        if (code !== 403) this.noteRefusal();
        if (code === 403) {
          throw new ZarzError(`HTTP 403 for ${path}${str(fields, 'error') ? `: ${str(fields, 'error')}` : ''} (code=${errorCode} origin=${origin}, session kept)`);
        }
        if (!rebootstrapTried) {
          rebootstrapTried = true;
          if (await this.trySilentRebootstrap()) continue;
        }
        console.warn(`wavr: lossless: ${this.appVersion} verify needed in Settings > Addons (captcha); not retrying silently`);
        this.lose(current);
        throw new VerificationRequired();
      }
      throw new ZarzError(`HTTP ${code} for ${path}${str(fields, 'error') ? `: ${str(fields, 'error')}` : ''} (code=${errorCode} origin=${origin})`);
    }
  }

  private noteRefusal(): void {
    this.consecutiveRefusals += 1;
    if (this.consecutiveRefusals >= 3) {
      this.breakerOpenUntilMs = Date.now() + BREAKER_MS;
      console.warn(`wavr: lossless: ${this.appVersion} circuit open ${BREAKER_MS}ms after ${this.consecutiveRefusals} refusals`);
    }
  }
}

// ---- Catalogue + stream (LosslessProviders.kt) ----------------------------------

interface Provider {
  id: LosslessProviderId;
  label: string;
  session: ZarzSession;
  search(query: string, limit: number): Promise<LosslessTrackRow[]>;
  stream(trackId: string): Promise<Omit<LosslessStreamResult, 'error' | 'needsVerify'> | null>;
}

/** One-use ticket the broker wants before a stream call, bound to the track being asked for. */
async function ticket(session: ZarzSession, provider: string, resource: string): Promise<string> {
  const payload = await session.post('/tickets', {
    capability: 'download_ticket',
    provider,
    resource_hash: sha256Hex(`${provider}:track:${resource.toLowerCase()}`),
  });
  const id = str(payload, 'ticket_id') || str(payload, 'ticket');
  if (!id) throw new ZarzError('Ticket response held no ticket');
  return id;
}

async function catalogue(
  url: string,
  init: { method?: string; headers?: Record<string, string>; body?: string } = {},
): Promise<{ code: number; fields: Json | null }> {
  const response = await net.fetch(url, {
    method: init.method ?? 'GET',
    headers: { Accept: 'application/json', 'User-Agent': USER_AGENT, ...(init.headers ?? {}) },
    ...(init.body !== undefined ? { body: init.body } : {}),
    credentials: 'omit',
    signal: AbortSignal.timeout(CATALOGUE_TIMEOUT_MS),
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    return { code: response.status, fields: null };
  }
  const parsed = (await response.json().catch(() => null)) as unknown;
  return { code: response.status, fields: isObject(parsed) ? parsed : null };
}

// Sessions are created lazily on first use, not at import: main.ts sets
// the userData path after its imports run, and the sealed record must be
// read from (and written to) that folder, not Electron's default.
const sessions = new Map<LosslessProviderId, ZarzSession>();
function sessionOf(id: LosslessProviderId): ZarzSession {
  let session = sessions.get(id);
  if (!session) {
    session = new ZarzSession(id === 'tidal' ? 'tidal-web@1.2.5' : 'qobuz-web@1.2.21');
    sessions.set(id, session);
  }
  return session;
}

// Tidal: signed-out web session for search; LOSSLESS (16/44.1) through the broker.
let tidalToken = '';
let tidalTokenExpiresMs = 0;
let tidalTokenMinting: Promise<string> | null = null;

function tidalAccessToken(): Promise<string> {
  if (tidalToken && Date.now() < tidalTokenExpiresMs) return Promise.resolve(tidalToken);
  tidalTokenMinting ??= (async () => {
    try {
      const { code, fields } = await catalogue('https://auth.tidal.com/v1/oauth2/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: `client_id=txNoH4kkV41MfH25&client_secret=${encodeURIComponent('dQjy0MinCEvxi1O4UmxvxWnDjt4cgHBPw8ll6nYBk98=')}&grant_type=client_credentials`,
      });
      if (!fields || !str(fields, 'access_token')) throw new ZarzError(`Tidal token request failed (HTTP ${code})`);
      tidalToken = str(fields, 'access_token');
      const lifetime = num(fields.expires_in) ?? 3600;
      tidalTokenExpiresMs = Date.now() + Math.max(60, lifetime - 60) * 1000;
      return tidalToken;
    } finally {
      tidalTokenMinting = null;
    }
  })();
  return tidalTokenMinting;
}

const tidal: Provider = {
  id: 'tidal',
  label: 'Tidal',
  get session() { return sessionOf('tidal'); },
  async search(query, limit) {
    // Prewarm the broker session alongside the catalogue search, so the
    // stream call that follows does not pay for bootstrap/refresh serially.
    void sessionOf('tidal').renewOrCheck().catch(() => {});
    const url =
      `https://tidal.com/v1/search/tracks?query=${encodeURIComponent(query)}&limit=${limit}&offset=0` +
      '&countryCode=US&locale=en_US&deviceType=BROWSER';
    let { code, fields } = await catalogue(url, { headers: { Authorization: `Bearer ${await tidalAccessToken()}` } });
    if (code === 401) {
      // Stale search token: clear and retry once instead of failing this search.
      tidalToken = '';
      tidalTokenExpiresMs = 0;
      ({ code, fields } = await catalogue(url, { headers: { Authorization: `Bearer ${await tidalAccessToken()}` } }));
      if (code === 401) tidalToken = '';
    }
    const items = fields && Array.isArray(fields.items) ? fields.items : null;
    if (!items) throw new ZarzError(`Tidal search failed (HTTP ${code})`);
    return items.flatMap((element): LosslessTrackRow[] => {
      if (!isObject(element) || element.streamReady === false) return [];
      const id = str(element, 'id');
      if (!id) return [];
      const version = str(element, 'version');
      const artists = Array.isArray(element.artists)
        ? element.artists.filter(isObject).map((a) => str(a, 'name')).filter(Boolean).join(', ')
        : '';
      const album = isObject(element.album) ? element.album : null;
      const cover = album ? str(album, 'cover') : '';
      return [{
        id,
        title: str(element, 'title') + (version ? ` (${version})` : ''),
        artist: artists || (isObject(element.artist) ? str(element.artist, 'name') : ''),
        album: album ? str(album, 'title') || null : null,
        durationSec: num(element.duration),
        artwork: cover ? `https://resources.tidal.com/images/${cover.replace(/-/g, '/')}/640x640.jpg` : null,
        explicit: element.explicit === true,
      }];
    });
  },
  async stream(trackId) {
    const ticketId = await ticket(sessionOf('tidal'), 'tid', trackId);
    const payload = await sessionOf('tidal').post(
      '/dl/tid',
      { id: trackId, quality: 'LOSSLESS' },
      { 'X-Zarz-Ticket': ticketId },
    );
    const data = isObject(payload.data) ? payload.data : null;
    if (!data || str(data, 'assetPresentation').toUpperCase() === 'PREVIEW') return null;
    const manifestB64 = str(data, 'manifest');
    if (!manifestB64) return null;
    const manifest = Buffer.from(manifestB64, 'base64').toString('utf8');
    const format = { codec: 'flac', sampleRateHz: num(data.sampleRate), bitDepth: num(data.bitDepth) };
    if (manifest.trimStart().startsWith('{')) {
      // BTS: a plain file URL, preferred over any manifest.
      let bts: Json = {};
      try {
        const parsed = JSON.parse(manifest) as unknown;
        if (isObject(parsed)) bts = parsed;
      } catch {
        return null;
      }
      const urls = Array.isArray(bts.urls) ? bts.urls.filter((u): u is string => typeof u === 'string' && !!u) : [];
      if (!urls.length) return null;
      const mime = str(bts, 'mimeType').toLowerCase();
      return {
        url: urls[0]!,
        transport: null,
        ...format,
        codec: !mime || mime.includes('flac') ? 'flac' : mime.split('/').pop() || 'flac',
      };
    }
    // DASH manifest of FLAC segments. Segment URLs go through wavr-media://
    // (no Origin; Tidal's CDN 403s one), and the manifest itself travels as
    // a data: URL Shaka and the manifest assembler can both open.
    const rewritten = manifest.replaceAll('https://', 'wavr-media://');
    return {
      url: `data:application/dash+xml;base64,${Buffer.from(rewritten, 'utf8').toString('base64')}`,
      transport: 'dash',
      ...format,
    };
  },
};

// Qobuz: the broker's signed catalogue first; hi-res-max through the broker.

const qobuz: Provider = {
  id: 'qobuz',
  label: 'Qobuz',
  get session() { return sessionOf('qobuz'); },
  async search(query, limit) {
    const params = `query=${encodeURIComponent(query)}&limit=${limit}&offset=0`;
    let body: Json | null = null;
    try {
      body = await sessionOf('qobuz').get(`/qbz/track/search?${params}&app_id=798273057`);
    } catch (error) {
      if (error instanceof VerificationRequired) throw error;
      console.warn(`wavr: lossless: Qobuz signed search failed: ${String(error)}`);
    }
    if (!body) {
      body = (await catalogue(`https://www.qobuz.com/api.json/0.2/track/search?${params}`, {
        headers: { 'X-App-Id': '735532640' },
      })).fields;
    }
    const tracks = body && isObject(body.tracks) ? body.tracks : null;
    const items = tracks && Array.isArray(tracks.items) ? tracks.items : null;
    if (!items) throw new ZarzError('Qobuz search returned no track list');
    return items.flatMap((element): LosslessTrackRow[] => {
      if (!isObject(element) || element.streamable === false) return [];
      const id = str(element, 'id');
      if (!id) return [];
      const version = str(element, 'version');
      const album = isObject(element.album) ? element.album : null;
      const image = album && isObject(album.image) ? album.image : null;
      return [{
        id,
        title: str(element, 'title') + (version ? ` (${version})` : ''),
        artist:
          (isObject(element.performer) ? str(element.performer, 'name') : '') ||
          (album && isObject(album.artist) ? str(album.artist, 'name') : ''),
        album: album ? str(album, 'title') || null : null,
        durationSec: num(element.duration),
        artwork: image ? str(image, 'large') || null : null,
        explicit: element.parental_warning === true,
      }];
    });
  },
  async stream(trackId) {
    const trackUrl = `https://open.qobuz.com/track/${trackId}`;
    // The broker hashes the ticket on `url`, not the id — see qobuz-web.
    const ticketId = await ticket(sessionOf('qobuz'), 'qbz', trackUrl);
    const payload = await sessionOf('qobuz').post(
      '/dl/qbz',
      { quality: 'hi-res-max', upload_to_r2: false, id: trackId, type: 'track', url: trackUrl },
      { 'X-Zarz-Ticket': ticketId },
    );
    const nested = isObject(payload.data) ? payload.data : null;
    const url = [payload, nested]
      .flatMap((o) => (o ? [str(o, 'download_url'), str(o, 'url'), str(o, 'link')] : []))
      .find(Boolean);
    if (!url) return null;
    const rate = num(payload.sampling_rate ?? nested?.sampling_rate);
    return {
      url,
      transport: null,
      codec: 'flac',
      bitDepth: num(payload.bit_depth ?? nested?.bit_depth),
      sampleRateHz: rate === null ? null : Math.trunc(rate < 1000 ? rate * 1000 : rate),
    };
  },
};

const PROVIDERS: Record<LosslessProviderId, Provider> = { tidal, qobuz };
const isProviderId = (v: unknown): v is LosslessProviderId => v === 'tidal' || v === 'qobuz';

function statusNow(): LosslessStatus {
  return { tidal: sessionOf('tidal').status(), qobuz: sessionOf('qobuz').status() };
}

// ---- The one-time captcha check --------------------------------------------------

const verifying = new Map<LosslessProviderId, Promise<LosslessStatus>>();

/**
 * The check in the system browser, grant caught on a loopback server: the
 * captcha accepts a real browser where an embedded window may not (the
 * phone's desktop flow). Falls back to an in-app window catching the
 * mornye:// callback when the loopback cannot be set up.
 */
async function verifyInSystemBrowser(provider: Provider): Promise<void> {
  let server: Server | null = null;
  let grantResolve: ((grant: string) => void) | null = null;
  const grantPromise = new Promise<string>((resolve) => {
    grantResolve = resolve;
  });
  try {
    server = createServer((request, response) => {
      const grant = new URL(request.url ?? '/', 'http://127.0.0.1').searchParams.get('grant');
      if (!grant) {
        response.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
        response.end('<title>wavr</title><p>Waiting for the verification check to finish.</p>');
        return;
      }
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end(
        '<title>wavr</title><body style="font-family:system-ui;background:#111;color:#eee;display:grid;place-items:center;min-height:100vh;margin:0">' +
          '<p>Verified. You can close this tab and go back to wavr.</p></body>',
      );
      grantResolve?.(grant);
    });
    await new Promise<void>((resolve, reject) => {
      server!.once('error', reject);
      server!.listen(0, '127.0.0.1', resolve);
    });
    const address = server.address();
    if (!address || typeof address === 'string') throw new ZarzError('Loopback server has no port');
    const url = await provider.session.verificationUrl(`http://127.0.0.1:${address.port}/grant`);
    if (!url) return; // Granted outright: no check needed.
    await shell.openExternal(url);
    const grant = await Promise.race([
      grantPromise,
      sleep(VERIFY_TIMEOUT_MS).then(() => {
        throw new ZarzError('Verification timed out');
      }),
    ]);
    await provider.session.completeGrant(grant);
  } finally {
    server?.close();
  }
}

/** The check in an app window, catching the mornye://session-grant callback. */
async function verifyInWindow(provider: Provider, parent: BW | null): Promise<void> {
  const url = await provider.session.verificationUrl();
  if (!url) return;
  await new Promise<void>((resolve, reject) => {
    const win = new BrowserWindow({
      width: 520,
      height: 760,
      title: `Verify ${provider.label}`,
      backgroundColor: '#000000',
      autoHideMenuBar: true,
      ...(parent && !parent.isDestroyed() ? { parent } : {}),
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    let settled = false;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (!win.isDestroyed()) win.close();
      if (error) reject(error);
      else resolve();
    };
    const timer = setTimeout(() => finish(new ZarzError('Verification timed out')), VERIFY_TIMEOUT_MS);
    const catchGrant = (next: string): boolean => {
      if (!next.startsWith(CALLBACK)) return false;
      const grant = new URL(next).searchParams.get('grant');
      if (!grant) return false;
      void provider.session.completeGrant(grant).then(
        () => finish(),
        (error: unknown) => finish(error instanceof Error ? error : new ZarzError(String(error))),
      );
      return true;
    };
    win.webContents.on('will-navigate', (event, next) => {
      if (catchGrant(next)) event.preventDefault();
    });
    win.webContents.on('will-redirect', (event, next) => {
      if (catchGrant(next)) event.preventDefault();
    });
    win.webContents.setWindowOpenHandler(({ url: next }) => {
      catchGrant(next);
      return { action: 'deny' };
    });
    win.on('closed', () => finish(new ZarzError('Verification window closed')));
    void win.loadURL(url).catch((error: unknown) => finish(error instanceof Error ? error : new ZarzError(String(error))));
  });
}

function verify(provider: Provider, parent: BW | null): Promise<LosslessStatus> {
  const held = verifying.get(provider.id);
  if (held) return held;
  const run = (async () => {
    try {
      await verifyInSystemBrowser(provider);
    } catch (error) {
      // A timeout or a refused grant is the listener's answer, not a reason
      // to pop a second check; only a loopback that never got going falls back.
      const message = error instanceof Error ? error.message : String(error);
      if (/timed out|not accepted|no session/i.test(message)) throw error;
      console.warn(`wavr: lossless: ${provider.label} loopback verify failed (${message}); trying an app window`);
      await verifyInWindow(provider, parent);
    }
    return statusNow();
  })();
  verifying.set(provider.id, run);
  void run.catch(() => {}).finally(() => verifying.delete(provider.id));
  return run;
}

// ---- IPC -------------------------------------------------------------------------

type FromPage = (e: { sender: Electron.WebContents; senderFrame?: Electron.WebFrameMain | null }) => boolean;

export function serveLossless(window: () => BW | null, fromPage: FromPage): void {
  // Prewarm both sessions at startup, in parallel, and keep them renewed
  // while the app sits open: a session verified once should carry past a
  // day without the listener ever seeing a prompt.
  const renewBoth = () => Promise.allSettled([sessionOf('tidal').renewOrCheck(), sessionOf('qobuz').renewOrCheck()]);
  void renewBoth();
  const watcher = setInterval(() => void renewBoth(), 10 * 60_000);
  watcher.unref?.();

  ipcMain.handle('wavr-lossless:search', async (event, providerId: unknown, query: unknown) => {
    if (!fromPage(event) || !isProviderId(providerId) || typeof query !== 'string' || !query.trim()) {
      return { tracks: [], error: null, needsVerify: false };
    }
    const provider = PROVIDERS[providerId];
    try {
      const tracks = await provider.search(query.trim(), 15);
      return { tracks, error: null, needsVerify: false };
    } catch (error) {
      const needsVerify = error instanceof VerificationRequired;
      console.warn(`wavr: lossless: ${provider.label} search failed: ${String(error)}`);
      return { tracks: [], error: needsVerify ? `${provider.label} needs a one-time verification` : String(error), needsVerify };
    }
  });

  ipcMain.handle('wavr-lossless:stream', async (event, providerId: unknown, trackId: unknown): Promise<LosslessStreamResult> => {
    const empty: LosslessStreamResult = { url: null, transport: null, codec: null, sampleRateHz: null, bitDepth: null, error: null, needsVerify: false };
    if (!fromPage(event) || !isProviderId(providerId) || typeof trackId !== 'string' || !trackId) return empty;
    const provider = PROVIDERS[providerId];
    try {
      const stream = await provider.stream(trackId);
      if (!stream) return { ...empty, error: `${provider.label} has no lossless copy of this track` };
      return { ...stream, error: null, needsVerify: false };
    } catch (error) {
      const needsVerify = error instanceof VerificationRequired;
      console.warn(`wavr: lossless: ${provider.label} stream failed for ${trackId}: ${String(error)}`);
      return {
        ...empty,
        error: needsVerify
          ? `${provider.label} needs a one-time verification in Settings › Addons`
          : error instanceof Error
            ? error.message
            : String(error),
        needsVerify,
      };
    }
  });

  ipcMain.handle('wavr-lossless:status', async (event) => {
    if (!fromPage(event)) return null;
    // Opening Settings › Addons settles the sessions silently when the
    // broker grants outright; bounded so the page never waits on a dead network.
    await Promise.race([renewBoth(), sleep(2_500)]);
    return statusNow();
  });

  ipcMain.handle('wavr-lossless:verify', async (event, providerId: unknown) => {
    if (!fromPage(event) || !isProviderId(providerId)) return null;
    try {
      return await verify(PROVIDERS[providerId], window());
    } catch (error) {
      console.warn(`wavr: lossless: ${PROVIDERS[providerId].label} verification failed: ${String(error)}`);
      return statusNow();
    }
  });
}
