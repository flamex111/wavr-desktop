import { connect, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { discordButtonLabel, type DiscordNowPlaying, type DiscordPresenceOptions } from '@wavr/shared/bridge';

/**
 * Discord Rich Presence over the local IPC pipe — what the Discord desktop
 * app listens on (discord-ipc-0..9). No token, no login: if Discord is
 * running on this PC the card shows; if not, connect fails fast and the
 * caller falls back to the gateway (website session), like the APK.
 *
 * A publish only counts once Discord answers the SET_ACTIVITY frame: a
 * write into a dead or rejecting pipe must read as failure here, or the
 * gateway fallback never runs and no card shows at all.
 */
export const DISCORD_APP_ID = '1579825880635670591';

export function ipcPaths(platform = process.platform): string[] {
  if (platform === 'win32') return Array.from({ length: 10 }, (_, i) => `\\\\.\\pipe\\discord-ipc-${i}`);
  const base = process.env.XDG_RUNTIME_DIR || process.env.TMPDIR || tmpdir();
  return Array.from({ length: 10 }, (_, i) => join(base, `discord-ipc-${i}`));
}
export function frame(op: number, payload: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(payload));
  const head = Buffer.alloc(8);
  head.writeInt32LE(op, 0); head.writeInt32LE(body.length, 4);
  return Buffer.concat([head, body]);
}

/** Discord drops a whole activity whose details/state is under 2 or over 128 characters. */
function cardText(text: string): string | undefined {
  const trimmed = text.trim().slice(0, 128);
  if (!trimmed) return undefined;
  return trimmed.length < 2 ? `${trimmed}​` : trimmed;
}

export function activityOf(track: DiscordNowPlaying, options: DiscordPresenceOptions, now = Date.now()) {
  const rate = track.playbackRate > 0 ? track.playbackRate : 1;
  const watchUrl = track.spotifyId
    ? `https://open.spotify.com/track/${track.spotifyId}`
    : `https://open.spotify.com/search/${encodeURIComponent(`${track.title} ${track.artist}`.trim())}`;
  // Same labels as the gateway card (DiscordRPC.updateSong): {song_name} and
  // friends filled in, cut to Discord's 32 characters with an ellipsis.
  const buttons = [
    ...(options.button1Visible ? [{ label: discordButtonLabel(options.button1Text, 'Listen on Spotify', track), url: watchUrl }] : []),
    ...(options.button2Visible ? [{ label: discordButtonLabel(options.button2Text, 'Visit wavr', track), url: 'https://github.com/flamex111/wavr' }] : []),
  ];
  const details = cardText(rate !== 1 ? `${track.title} [${rate.toFixed(2)}x]` : track.title);
  const state = cardText(track.artist);
  // Title + artist only on the card: no large_text third line.
  // Local RPC assets must be a portal asset key / mp: path; a raw http
  // artwork URL is not a valid asset and Discord showed a ? icon (the
  // gateway route resolves artwork to mp: via external-assets instead).
  const assets = track.artworkUrl?.startsWith('mp:') ? { large_image: track.artworkUrl } : undefined;
  return {
    name: (options.activityName.trim() || 'wavr').slice(0, 128),
    type: ({ playing: 0, listening: 2, watching: 3, competing: 5 } as const)[options.activityType] ?? 2,
    // "Lead with the song", as on the gateway card.
    status_display_type: options.useDetails ? 2 : 1,
    ...(details ? { details, details_url: watchUrl } : {}),
    ...(state ? { state } : {}),
    timestamps: { start: Math.round(now - track.positionMs / rate), end: Math.round(now + Math.max(0, track.durationMs - track.positionMs) / rate) },
    ...(assets ? { assets } : {}),
    ...(buttons.length ? { buttons } : {}),
    instance: false,
  };
}

interface RpcFrame {
  cmd?: string;
  evt?: string | null;
  nonce?: string | null;
  data?: { code?: number; message?: string } | null;
}

const CONNECT_TIMEOUT_MS = 400;
const HANDSHAKE_TIMEOUT_MS = 2_000;
const ACK_TIMEOUT_MS = 2_000;

class Rpc {
  private socket: Socket | null = null;
  private ready = false;
  private nonce = 0;
  private connecting: Promise<boolean> | null = null;
  private probeFailedAt = 0;
  /** Publishes run one at a time, so each answer is matched to its own nonce. */
  private queue: Promise<unknown> = Promise.resolve();
  private waiters = new Map<string, (frame: RpcFrame | null) => void>();
  private buffer = Buffer.alloc(0);

  private tryPath(path: string): Promise<Socket | null> {
    return new Promise((resolve) => {
      const s = connect(path);
      // The deadline only guards a pipe nobody accepts on. It must be
      // cleared the moment the connect lands: left running, it destroyed
      // the live socket 400 ms later and Discord took the card down with it.
      const timer = setTimeout(() => { s.destroy(); done(null); }, CONNECT_TIMEOUT_MS);
      const done = (v: Socket | null) => { clearTimeout(timer); s.removeAllListeners(); resolve(v); };
      s.once('connect', () => done(s));
      s.once('error', () => done(null));
    });
  }

  private drop(socket: Socket) {
    if (this.socket !== socket) return;
    this.socket = null;
    this.ready = false;
    this.buffer = Buffer.alloc(0);
    for (const resolve of this.waiters.values()) resolve(null);
    this.waiters.clear();
  }

  /** Every frame Discord sends, split on the 8-byte header; answers wake their waiter. */
  private onData(socket: Socket, chunk: Buffer, onReady?: () => void) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    for (;;) {
      if (this.buffer.length < 8) return;
      const len = this.buffer.readInt32LE(4);
      if (len < 0 || len > 1_000_000) { socket.destroy(); this.drop(socket); return; }
      if (this.buffer.length < 8 + len) return;
      const body = this.buffer.subarray(8, 8 + len).toString();
      this.buffer = this.buffer.subarray(8 + len);
      let parsed: RpcFrame;
      try { parsed = JSON.parse(body) as RpcFrame; } catch { continue; }
      if (parsed.evt === 'READY') onReady?.();
      if (parsed.nonce && this.waiters.has(parsed.nonce)) {
        this.waiters.get(parsed.nonce)!(parsed);
        this.waiters.delete(parsed.nonce);
      }
    }
  }

  async ensure(): Promise<boolean> {
    if (this.socket && this.ready) return true;
    this.connecting ??= (async () => {
      for (const path of ipcPaths()) {
        const s = await this.tryPath(path);
        if (!s) continue;
        this.socket = s;
        this.buffer = Buffer.alloc(0);
        const ok = await new Promise<boolean>((resolve) => {
          const timer = setTimeout(() => resolve(false), HANDSHAKE_TIMEOUT_MS);
          const done = (v: boolean) => { clearTimeout(timer); resolve(v); };
          s.on('data', (chunk: Buffer) => this.onData(s, chunk, () => done(true)));
          s.once('error', () => done(false));
          s.once('close', () => done(false));
          s.write(frame(0, { v: 1, client_id: DISCORD_APP_ID }));
        });
        if (ok && this.socket === s && !s.destroyed) {
          this.ready = true;
          s.on('close', () => this.drop(s));
          s.on('error', () => this.drop(s));
          return true;
        }
        s.destroy();
        this.drop(s);
      }
      return false;
    })().finally(() => (this.connecting = null));
    return this.connecting;
  }

  /** True only when Discord acknowledged the activity; false sends the caller to the gateway. */
  setActivity(activity: unknown | null): Promise<boolean> {
    const run = async (): Promise<boolean> => {
      if (!(await this.ensure()) || !this.socket) return false;
      const socket = this.socket;
      const nonce = String(++this.nonce);
      const answer = new Promise<RpcFrame | null>((resolve) => {
        const timer = setTimeout(() => { this.waiters.delete(nonce); resolve(null); }, ACK_TIMEOUT_MS);
        this.waiters.set(nonce, (f) => { clearTimeout(timer); resolve(f); });
      });
      try {
        socket.write(frame(1, { cmd: 'SET_ACTIVITY', args: { pid: process.pid, activity }, nonce }));
      } catch {
        this.waiters.delete(nonce);
        this.drop(socket);
        return false;
      }
      const reply = await answer;
      if (!reply) {
        // No answer: the pipe is wedged or Discord is gone. Drop it so the
        // next publish reconnects instead of writing into the void.
        socket.destroy();
        this.drop(socket);
        return false;
      }
      // An error answer (evt: 'ERROR') means Discord refused this activity;
      // the connection itself is still good for the next track.
      return reply.evt !== 'ERROR';
    };
    const result = this.queue.then(run, run);
    this.queue = result.catch(() => undefined);
    return result;
  }
  get connected() { return !!(this.socket && this.ready); }

  /**
   * Whether the Discord app is there, connecting the pipe if needed, so
   * the state the page reads says connected before the first track plays
   * (the pipe used to connect lazily on the first presence, and until
   * then every read said connected=false). A failed probe is cached
   * briefly so state reads do not walk all ten pipes every time; a real
   * publish still tries at once through ensure().
   */
  async probe(): Promise<boolean> {
    if (this.connected) return true;
    if (Date.now() - this.probeFailedAt < 15_000) return false;
    const ok = await this.ensure();
    if (!ok) this.probeFailedAt = Date.now();
    return ok;
  }
}
export const discordRpc = new Rpc();
