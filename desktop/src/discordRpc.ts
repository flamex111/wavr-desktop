import { connect, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DiscordNowPlaying, DiscordPresenceOptions } from '@bitchord/shared/bridge';

/**
 * Discord Rich Presence over the local IPC pipe — what the Discord desktop
 * app listens on (discord-ipc-0..9). No token, no login: if Discord is
 * running on this PC the card shows; if not, connect fails fast and the
 * caller falls back to the gateway (website session), like the APK.
 */
export const DISCORD_APP_ID = '1543679166967193620';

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
export function activityOf(track: DiscordNowPlaying, options: DiscordPresenceOptions, now = Date.now()) {
  const rate = track.playbackRate > 0 ? track.playbackRate : 1;
  const watchUrl = `https://music.youtube.com/watch?v=${track.videoId}`;
  const buttons = [
    ...(options.button1Visible ? [{ label: (options.button1Text || 'Listen on YouTube Music').slice(0, 32), url: watchUrl }] : []),
    ...(options.button2Visible ? [{ label: (options.button2Text || 'Visit wavr').slice(0, 32), url: 'https://github.com/flamex111/wavr' }] : []),
  ];
  return {
    name: options.activityName.trim() || 'wavr',
    type: ({ playing: 0, listening: 2, watching: 3, competing: 5 } as const)[options.activityType] ?? 2,
    details: (rate !== 1 ? `${track.title} [${rate.toFixed(2)}x]` : track.title).slice(0, 128),
    state: track.artist.slice(0, 128),
    timestamps: { start: Math.round(now - track.positionMs / rate), end: Math.round(now + Math.max(0, track.durationMs - track.positionMs) / rate) },
    ...(track.artworkUrl?.startsWith('http') ? { assets: { large_image: track.artworkUrl, ...(track.audioQuality ? { large_text: track.audioQuality } : {}) } } : {}),
    ...(buttons.length ? { buttons } : {}),
    instance: false,
  };
}

class Rpc {
  private socket: Socket | null = null;
  private ready = false;
  private nonce = 0;
  private connecting: Promise<boolean> | null = null;

  private tryPath(path: string): Promise<Socket | null> {
    return new Promise((resolve) => {
      const s = connect(path);
      const done = (v: Socket | null) => { s.removeAllListeners(); resolve(v); };
      s.once('connect', () => done(s));
      s.once('error', () => done(null));
      setTimeout(() => { s.destroy(); done(null); }, 400);
    });
  }
  async ensure(): Promise<boolean> {
    if (this.socket && this.ready) return true;
    this.connecting ??= (async () => {
      for (const path of ipcPaths()) {
        const s = await this.tryPath(path);
        if (!s) continue;
        this.socket = s;
        const ok = await new Promise<boolean>((resolve) => {
          let buf = Buffer.alloc(0);
          const timer = setTimeout(() => resolve(false), 2000);
          s.on('data', (chunk: Buffer) => {
            buf = Buffer.concat([buf, chunk]);
            if (buf.length < 8) return;
            const len = buf.readInt32LE(4);
            if (buf.length < 8 + len) return;
            clearTimeout(timer);
            try { resolve(JSON.parse(buf.subarray(8, 8 + len).toString())?.evt === 'READY'); } catch { resolve(false); }
          });
          s.once('error', () => { clearTimeout(timer); resolve(false); });
          s.write(frame(0, { v: 1, client_id: DISCORD_APP_ID }));
        });
        if (ok) {
          this.ready = true;
          s.on('close', () => { this.socket = null; this.ready = false; });
          s.on('error', () => { this.socket = null; this.ready = false; });
          return true;
        }
        s.destroy(); this.socket = null;
      }
      return false;
    })().finally(() => (this.connecting = null));
    return this.connecting;
  }
  async setActivity(activity: unknown | null): Promise<boolean> {
    if (!(await this.ensure()) || !this.socket) return false;
    try {
      this.socket.write(frame(1, { cmd: 'SET_ACTIVITY', args: { pid: process.pid, activity }, nonce: String(++this.nonce) }));
      return true;
    } catch { this.socket = null; this.ready = false; return false; }
  }
  get connected() { return !!(this.socket && this.ready); }
}
export const discordRpc = new Rpc();
