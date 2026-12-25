import { app, safeStorage, shell } from 'electron';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DiscordNowPlaying, DiscordPresenceOptions, DiscordState } from '@wavr/shared/bridge';
import { activityOf, DISCORD_APP_ID } from './discordRpc';

/**
 * Discord presence through OAuth2 + PKCE, the Metrolist route
 * (https://github.com/metrolistgroup/metrolist, GPL-3.0; see NOTICE.md):
 * the authorise screen opens in the system browser, Discord redirects to
 * wavr-auth://discord/callback, and the card rides the gateway with the
 * Bearer token — no local Discord app needed. The application is wavr's
 * own (DISCORD_APP_ID), so the authorise screen says wavr, and no client
 * secret is used (public-client PKCE).
 *
 * The redirect URI below is registered on that application in the Discord
 * Developer Portal (public client, Social SDK enabled), the same wavr
 * application the phone app uses.
 */
export const DISCORD_REDIRECT_URI = 'wavr-auth://discord/callback';
export const DISCORD_SCOPES = 'openid sdk.social_layer_presence';
const AUTHORIZE_URL = 'https://discord.com/oauth2/authorize';
const TOKEN_URL = 'https://discord.com/api/v10/oauth2/token';
const API = 'https://discord.com/api/v10';
const GATEWAY_URL = 'wss://gateway.discord.gg/?v=10&encoding=json';
const PENDING_TTL_MS = 10 * 60_000;
const SEND_THROTTLE_MS = 5_000;

const b64url = (bytes: Buffer) => bytes.toString('base64url');

export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = b64url(randomBytes(64));
  return { verifier, challenge: b64url(createHash('sha256').update(verifier).digest()) };
}

export function authorizeUrl(state: string, challenge: string): string {
  const url = new URL(AUTHORIZE_URL);
  url.searchParams.set('client_id', DISCORD_APP_ID);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('redirect_uri', DISCORD_REDIRECT_URI);
  url.searchParams.set('scope', DISCORD_SCOPES);
  url.searchParams.set('state', state);
  url.searchParams.set('code_challenge_method', 'S256');
  url.searchParams.set('code_challenge', challenge);
  return url.toString();
}

export interface OAuthTokens {
  accessToken: string;
  refreshToken: string;
  /** Epoch ms the access token stops working. */
  expiresAt: number;
  scope: string;
}

/** Metrolist's parseDiscordTokenResponse rules: Bearer, both scopes, sane expiry. */
export function parseTokenResponse(body: unknown, previousRefresh?: string, now = Date.now()): OAuthTokens {
  const json = (body ?? {}) as Record<string, unknown>;
  const field = (key: string) => (typeof json[key] === 'string' ? (json[key] as string) : null);
  const token = (value: string | null) => {
    if (!value || !/^[!-~]+$/.test(value)) throw new Error('Discord sent an invalid OAuth token response.');
    return value;
  };
  const scope = field('scope') ?? DISCORD_SCOPES;
  if (field('token_type')?.toLowerCase() !== 'bearer') throw new Error('Discord sent an invalid OAuth token response.');
  if (!DISCORD_SCOPES.split(' ').every((s) => scope.split(' ').includes(s))) {
    throw new Error('Discord did not grant the presence scope. Connect again and allow it.');
  }
  const expiresIn = typeof json.expires_in === 'number' ? json.expires_in : 0;
  if (!(expiresIn > 0)) throw new Error('Discord sent an invalid OAuth token response.');
  return {
    accessToken: token(field('access_token')),
    refreshToken: token(field('refresh_token') ?? previousRefresh ?? null),
    expiresAt: now + expiresIn * 1000,
    scope,
  };
}

async function tokenRequest(params: Record<string, string>, previousRefresh?: string): Promise<OAuthTokens> {
  const response = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: DISCORD_APP_ID, ...params }),
  });
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const error = (body as { error?: string } | null)?.error;
    if (error === 'invalid_grant') throw Object.assign(new Error('Discord refused the grant. Connect the account again.'), { code: 'invalid_grant' });
    throw new Error(`Discord token exchange failed (HTTP ${response.status}).`);
  }
  return parseTokenResponse(body, previousRefresh);
}

// ---- Sealed token store (same safeStorage pattern as addons.ts) ---------------

interface StoredAccount {
  tokens: OAuthTokens;
  user: DiscordState['user'];
}

const storeFile = () => join(app.getPath('userData'), 'discord-oauth.json');

function loadAccount(): StoredAccount | null {
  try {
    if (!existsSync(storeFile())) return null;
    const raw = JSON.parse(readFileSync(storeFile(), 'utf8')) as { sealed?: boolean; data?: string };
    if (!raw.data) return null;
    const text = raw.sealed ? safeStorage.decryptString(Buffer.from(raw.data, 'base64')) : raw.data;
    const parsed = JSON.parse(text) as StoredAccount;
    return parsed.tokens?.refreshToken ? parsed : null;
  } catch {
    return null;
  }
}

function saveAccount(account: StoredAccount | null): void {
  try {
    if (!account) return rmSync(storeFile(), { force: true });
    const text = JSON.stringify(account);
    const sealed = safeStorage.isEncryptionAvailable();
    writeFileSync(storeFile(), JSON.stringify({ sealed, data: sealed ? safeStorage.encryptString(text).toString('base64') : text }));
  } catch (error) {
    console.warn('wavr: saving the Discord OAuth account failed', error);
  }
}

// ---- Gateway (Bearer identify, op-3 presence, resume, refresh on 4004) --------

type Presence = { activities: unknown[]; afk: boolean; since: number; status: string };

const OP = { DISPATCH: 0, HEARTBEAT: 1, IDENTIFY: 2, PRESENCE_UPDATE: 3, RESUME: 6, RECONNECT: 7, INVALID_SESSION: 9, HELLO: 10, HEARTBEAT_ACK: 11 };

class OAuthGateway {
  private socket: WebSocket | null = null;
  private ready = false;
  private sequence = 0;
  private sessionId: string | null = null;
  private resumeUrl: string | null = null;
  private heartbeatTimer: ReturnType<typeof setTimeout> | undefined;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private backoff = 1_000;
  private closed = false;
  private lastPresence: Presence | null = null;
  private delivered: string | null = null;
  private lastSentAt = 0;
  private throttleTimer: ReturnType<typeof setTimeout> | undefined;
  private refreshedOnce = false;

  constructor(
    private readonly service: DiscordOAuth,
    private readonly onStatus: (status: DiscordState['gateway'], problem?: string) => void,
  ) {}

  connect(): void {
    if (this.closed || this.socket) return;
    this.onStatus('connecting');
    const socket = new WebSocket(this.resumeUrl ?? GATEWAY_URL);
    this.socket = socket;
    socket.onmessage = (event) => {
      try {
        this.onMessage(JSON.parse(String(event.data)) as { op: number; d?: unknown; s?: number | null; t?: string | null });
      } catch (error) {
        console.warn('wavr: Discord OAuth gateway payload', error);
      }
    };
    socket.onclose = (event) => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.ready = false;
      this.delivered = null;
      clearTimeout(this.heartbeatTimer);
      console.warn('wavr: Discord OAuth gateway closed', { code: event.code, reason: event.reason || null });
      if (this.closed) return;
      // 4004: token refused. One refresh + re-identify, then surface it.
      if (event.code === 4004 && !this.refreshedOnce) {
        this.refreshedOnce = true;
        this.forgetSession();
        void this.service.refreshTokens(true).then(
          () => this.connect(),
          () => this.onStatus('error', 'Discord refused the token. Connect the account again.'),
        );
        return;
      }
      if (event.code === 4004) {
        this.onStatus('error', 'Discord refused the token. Connect the account again.');
        return;
      }
      this.onStatus('connecting');
      this.retryTimer = setTimeout(() => this.connect(), this.backoff);
      this.backoff = Math.min(this.backoff * 2, 60_000);
    };
    socket.onerror = () => socket.close();
  }

  private forgetSession(): void {
    this.sessionId = null;
    this.resumeUrl = null;
    this.sequence = 0;
  }

  private send(op: number, d: unknown): boolean {
    if (this.socket?.readyState !== WebSocket.OPEN) return false;
    this.socket.send(JSON.stringify({ op, d }));
    return true;
  }

  private async identifyOrResume(): Promise<void> {
    const token = await this.service.accessToken().catch(() => null);
    if (!token) {
      this.onStatus('error', 'Discord sign-in expired. Connect the account again.');
      this.socket?.close();
      return;
    }
    if (this.sessionId && this.sequence > 0) {
      this.send(OP.RESUME, { token: `Bearer ${token}`, session_id: this.sessionId, seq: this.sequence });
      return;
    }
    this.send(OP.IDENTIFY, {
      token: `Bearer ${token}`,
      intents: 0,
      properties: { os: process.platform === 'win32' ? 'Windows' : process.platform, browser: 'wavr', device: 'wavr' },
      compress: false,
    });
  }

  private onMessage(payload: { op: number; d?: unknown; s?: number | null; t?: string | null }): void {
    if (typeof payload.s === 'number') this.sequence = payload.s;
    switch (payload.op) {
      case OP.HELLO: {
        const interval = (payload.d as { heartbeat_interval?: number })?.heartbeat_interval ?? 41_250;
        void this.identifyOrResume();
        const beat = () => {
          this.send(OP.HEARTBEAT, this.sequence || null);
          this.heartbeatTimer = setTimeout(beat, interval);
        };
        clearTimeout(this.heartbeatTimer);
        this.heartbeatTimer = setTimeout(beat, interval * Math.random());
        break;
      }
      case OP.DISPATCH:
        if (payload.t === 'READY') {
          const ready = payload.d as {
            session_id: string;
            resume_gateway_url?: string;
            user?: { id: string; username: string; global_name?: string | null; avatar?: string | null };
          };
          this.sessionId = ready.session_id;
          // Only Discord gateway hosts, query rebuilt locally (Metrolist).
          const host = ready.resume_gateway_url?.match(/^wss:\/\/(gateway(?:-[a-z0-9-]+)?\.discord\.gg)(?::443)?\/?(?:\?.*)?$/)?.[1];
          this.resumeUrl = host ? `wss://${host}/?v=10&encoding=json` : null;
          if (ready.user) this.service.noteUser(ready.user);
          this.sessionReady();
        } else if (payload.t === 'RESUMED') {
          this.sessionReady();
        }
        break;
      case OP.HEARTBEAT:
        this.send(OP.HEARTBEAT, this.sequence || null);
        break;
      case OP.RECONNECT:
        this.socket?.close(4000, 'reconnect requested');
        break;
      case OP.INVALID_SESSION:
        if (payload.d !== true) this.forgetSession();
        this.socket?.close(4000, 'invalid session');
        break;
    }
  }

  private sessionReady(): void {
    this.ready = true;
    this.backoff = 1_000;
    this.refreshedOnce = false;
    this.onStatus('ready');
    console.info('wavr: Discord OAuth gateway READY');
    if (this.lastPresence) this.deliver(this.lastPresence, true);
  }

  /** Op-3 sends throttled to one per 5 s, latest wins (Metrolist). */
  private deliver(presence: Presence, force = false): void {
    const json = JSON.stringify(presence);
    if (this.delivered === json) return;
    const wait = force ? 0 : SEND_THROTTLE_MS - (Date.now() - this.lastSentAt);
    if (wait > 0) {
      clearTimeout(this.throttleTimer);
      this.throttleTimer = setTimeout(() => this.deliver(presence, true), wait);
      return;
    }
    if (this.send(OP.PRESENCE_UPDATE, presence)) {
      this.delivered = json;
      this.lastSentAt = Date.now();
      const act = presence.activities[0] as { name?: string; details?: string; state?: string } | undefined;
      console.info('wavr: Discord OAuth presence sent', act ? `${act.details ?? act.name} — ${act.state ?? ''}` : 'cleared');
    }
  }

  async sendActivity(presence: Presence): Promise<void> {
    this.lastPresence = presence;
    this.connect();
    if (this.ready) this.deliver(presence);
  }

  clearActivity(): void {
    const presence: Presence = { activities: [], afk: true, since: 0, status: 'online' };
    this.lastPresence = presence;
    if (this.ready) this.deliver(presence, true);
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.retryTimer);
    clearTimeout(this.throttleTimer);
    clearTimeout(this.heartbeatTimer);
    this.socket?.close();
    this.socket = null;
    this.ready = false;
    this.onStatus('off');
  }
}

// ---- The service ----------------------------------------------------------------

export class DiscordOAuth {
  private account: StoredAccount | null = null;
  private loaded = false;
  private gateway: OAuthGateway | null = null;
  private gatewayStatus: DiscordState['gateway'] = 'off';
  private problem: string | null = null;
  private connecting: string | null = null;
  private pending: { state: string; verifier: string; at: number } | null = null;
  private refreshInFlight: Promise<OAuthTokens> | null = null;
  private artwork = new Map<string, string | null>();
  onChange: (() => void) | null = null;

  private held(): StoredAccount | null {
    if (!this.loaded) {
      this.loaded = true;
      this.account = loadAccount();
    }
    return this.account;
  }

  get connected(): boolean {
    return !!this.held();
  }

  state(): Pick<DiscordState, 'connected' | 'user' | 'gateway' | 'problem' | 'connecting'> {
    const held = this.held();
    return {
      connected: !!held,
      user: held?.user ?? null,
      gateway: held ? this.gatewayStatus : 'off',
      problem: this.problem,
      connecting: this.connecting,
    };
  }

  noteUser(user: { id: string; username: string; global_name?: string | null; avatar?: string | null }): void {
    const held = this.held();
    if (!held) return;
    held.user = {
      name: user.global_name || user.username,
      username: user.username,
      avatarUrl: user.avatar ? `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.png` : null,
    };
    saveAccount(held);
    this.onChange?.();
  }

  /** Opens Discord's authorise page (says wavr) in the system browser. */
  async connect(): Promise<void> {
    const { verifier, challenge } = pkcePair();
    const state = b64url(randomBytes(16));
    this.pending = { state, verifier, at: Date.now() };
    this.problem = null;
    this.connecting = 'Authorise wavr in the browser window that opened.';
    this.onChange?.();
    await shell.openExternal(authorizeUrl(state, challenge));
  }

  /** wavr-auth://discord/callback?code=…&state=… from the OS protocol handler. */
  async handleCallback(rawUrl: string): Promise<boolean> {
    let url: URL;
    try {
      url = new URL(rawUrl);
    } catch {
      return false;
    }
    if (url.protocol !== 'wavr-auth:' || url.hostname !== 'discord' || url.pathname !== '/callback') return false;
    const pending = this.pending;
    this.pending = null;
    try {
      if (!pending || Date.now() - pending.at > PENDING_TTL_MS) throw new Error('That Discord authorise link expired. Connect again.');
      const error = url.searchParams.get('error');
      if (error) throw new Error(error === 'access_denied' ? 'Discord authorise was cancelled.' : `Discord authorise failed (${error}).`);
      const code = url.searchParams.get('code');
      if (!code || url.searchParams.get('state') !== pending.state) throw new Error('Discord authorise state mismatch. Connect again.');
      const tokens = await tokenRequest(
        { grant_type: 'authorization_code', code, redirect_uri: DISCORD_REDIRECT_URI, code_verifier: pending.verifier },
      );
      this.account = { tokens, user: this.held()?.user ?? null };
      this.loaded = true;
      saveAccount(this.account);
      this.problem = null;
      this.connecting = null;
      this.ensureGateway().connect();
      console.info('wavr: Discord OAuth connected; gateway starting');
    } catch (error) {
      this.problem = error instanceof Error ? error.message : String(error);
      this.connecting = null;
      console.warn('wavr: Discord OAuth connect failed', error);
    }
    this.onChange?.();
    return true;
  }

  async refreshTokens(force = false): Promise<OAuthTokens> {
    const held = this.held();
    if (!held) throw new Error('No Discord account connected.');
    if (!force && held.tokens.expiresAt - Date.now() > 60_000) return held.tokens;
    this.refreshInFlight ??= tokenRequest(
      { grant_type: 'refresh_token', refresh_token: held.tokens.refreshToken },
      held.tokens.refreshToken,
    )
      .then((tokens) => {
        held.tokens = tokens;
        saveAccount(held);
        return tokens;
      })
      .catch((error: unknown) => {
        if ((error as { code?: string }).code === 'invalid_grant') {
          this.disconnect();
          this.problem = 'Discord sign-in expired. Connect the account again.';
          this.onChange?.();
        }
        throw error;
      })
      .finally(() => (this.refreshInFlight = null));
    return this.refreshInFlight;
  }

  async accessToken(): Promise<string> {
    return (await this.refreshTokens()).accessToken;
  }

  private ensureGateway(): OAuthGateway {
    this.gateway ??= new OAuthGateway(this, (status, problem) => {
      this.gatewayStatus = status;
      if (problem) this.problem = problem;
      else if (status === 'ready') this.problem = null;
      this.onChange?.();
    });
    return this.gateway;
  }

  resume(): void {
    if (this.held()) this.ensureGateway().connect();
  }

  disconnect(): void {
    this.gateway?.close();
    this.gateway = null;
    this.gatewayStatus = 'off';
    this.account = null;
    this.loaded = true;
    this.artwork.clear();
    saveAccount(null);
    this.onChange?.();
  }

  /** Discord's CDN mirror of the artwork, as an mp: asset; null on refusal
   * (Metrolist omits the image then — a raw URL is not a valid asset). */
  private async externalAsset(imageUrl: string): Promise<string | null> {
    if (this.artwork.has(imageUrl)) return this.artwork.get(imageUrl) ?? null;
    let asset: string | null = null;
    try {
      const response = await fetch(`${API}/applications/${DISCORD_APP_ID}/external-assets`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${await this.accessToken()}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ urls: [imageUrl] }),
      });
      if (response.ok) {
        const list = (await response.json()) as { external_asset_path?: string }[];
        if (list[0]?.external_asset_path) asset = `mp:${list[0].external_asset_path}`;
      }
    } catch {
      asset = null;
    }
    if (asset) {
      this.artwork.set(imageUrl, asset);
      if (this.artwork.size > 50) this.artwork.delete(this.artwork.keys().next().value!);
    }
    return asset;
  }

  /** True when the OAuth gateway took the card; false with no account. */
  async setPresence(track: DiscordNowPlaying | null, options: DiscordPresenceOptions): Promise<boolean> {
    if (!this.held()) return false;
    if (!track) {
      this.gateway?.clearActivity();
      return true;
    }
    const activity = activityOf(track, options) as Record<string, unknown> & {
      buttons?: { label: string; url: string }[];
      assets?: { large_image?: string };
    };
    const rawArt = (track.artworkUrl ?? activity.assets?.large_image) as string | undefined;
    if (rawArt?.startsWith('http')) {
      const asset = await this.externalAsset(rawArt);
      if (asset) activity.assets = { large_image: asset };
      else delete activity.assets;
    }
    // Metrolist gateway payload shape: created_at present, no
    // status_display_type / instance (local-RPC-only fields).
    delete activity.status_display_type;
    delete activity.instance;
    activity.created_at = Date.now();
    // Gateway buttons are labels + metadata urls, unlike the local RPC shape.
    const buttons = activity.buttons ?? [];
    delete activity.buttons;
    const presence: Presence = {
      activities: [
        {
          ...activity,
          application_id: DISCORD_APP_ID,
          ...(buttons.length && {
            buttons: buttons.map((b) => b.label),
            metadata: { button_urls: buttons.map((b) => b.url) },
          }),
        },
      ],
      afk: false,
      since: Date.now(),
      status: options.status,
    };
    await this.ensureGateway().sendActivity(presence);
    return true;
  }
}

export const discordOAuth = new DiscordOAuth();
