import { createServer, type Socket } from 'node:net';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { activityOf, discordRpc, frame, ipcPaths } from './discordRpc';

const track = {
  videoId: 'x', title: 'Song', artist: 'Artist', album: 'Album',
  artworkUrl: 'https://i/x.jpg', positionMs: 1000, durationMs: 61000, playbackRate: 1, audioQuality: null,
} as never;
const options = {
  activityName: 'wavr', activityType: 'listening', status: 'online', useDetails: true,
  button1Visible: true, button1Text: '', button2Visible: false, button2Text: '',
} as never;

describe('discord rpc', () => {
  it('frames handshake', () => { const f = frame(0, { v: 1 }); expect(f.readInt32LE(0)).toBe(0); expect(JSON.parse(f.subarray(8).toString())).toEqual({ v: 1 }); });
  it('windows pipes', () => { expect(ipcPaths('win32')[0]).toContain('discord-ipc-0'); expect(ipcPaths('win32')).toHaveLength(10); });
  it('activity', () => {
    const a = activityOf(track, options, 100000);
    expect(a.details).toBe('Song'); expect(a.timestamps).toEqual({ start: 99000, end: 160000 });
    expect(a.status_display_type).toBe(2);
  });
  it('fills button variables like the gateway card', () => {
    const a = activityOf(track, { ...(options as object), button1Text: 'Play {song_name} by {artist_name}' } as never, 100000);
    expect(a.buttons?.[0]?.label).toBe('Play Song by Artist');
  });
  it('button opens the exact Spotify track like the phone APK', () => {
    const a = activityOf({ ...(track as object), spotifyId: 'abc123' } as never, options, 100000);
    expect(a.buttons?.[0]).toEqual({ label: 'Listen on Spotify', url: 'https://open.spotify.com/track/abc123' });
    expect(a.details_url).toBe('https://open.spotify.com/track/abc123');
  });
  it('keeps raw artwork URLs out of local RPC assets (gateway resolves mp:)', () => {
    const a = activityOf(track, options, 100000) as { assets?: unknown; details?: string; state?: string };
    expect(a.assets).toBeUndefined();
    expect(a.details).toBe('Song'); expect(a.state).toBe('Artist');
  });
  it('pads a one-character title instead of losing the whole card', () => {
    const a = activityOf({ ...(track as object), title: 'X', artist: '' } as never, options, 100000);
    expect(a.details?.length).toBe(2);
    expect(a.state).toBeUndefined();
  });

  // A stand-in Discord app on discord-ipc-0: READY on handshake, then an
  // answer per SET_ACTIVITY. The socket must outlive the 400 ms connect
  // deadline — it once didn't, and the card died with the connection.
  it.skipIf(process.platform === 'win32')('keeps the pipe up and waits for Discord to answer', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'wavr-discord-'));
    process.env.XDG_RUNTIME_DIR = dir;
    let refuse = false;
    const peers = new Set<Socket>();
    const server = createServer((socket: Socket) => {
      peers.add(socket);
      socket.on('close', () => peers.delete(socket));
      let buf = Buffer.alloc(0);
      socket.on('data', (chunk: Buffer) => {
        buf = Buffer.concat([buf, chunk]);
        for (;;) {
          if (buf.length < 8) return;
          const len = buf.readInt32LE(4);
          if (buf.length < 8 + len) return;
          const op = buf.readInt32LE(0);
          const payload = JSON.parse(buf.subarray(8, 8 + len).toString()) as { nonce?: string };
          buf = buf.subarray(8 + len);
          if (op === 0) socket.write(frame(1, { cmd: 'DISPATCH', evt: 'READY', data: {} }));
          else if (refuse) socket.write(frame(1, { cmd: 'SET_ACTIVITY', evt: 'ERROR', nonce: payload.nonce, data: { code: 4000 } }));
          else socket.write(frame(1, { cmd: 'SET_ACTIVITY', evt: null, nonce: payload.nonce, data: {} }));
        }
      });
    });
    await new Promise<void>((resolve) => server.listen(join(dir, 'discord-ipc-0'), resolve));
    try {
      await expect(discordRpc.setActivity({ details: 'Song' })).resolves.toBe(true);
      await new Promise((r) => setTimeout(r, 600));
      expect(discordRpc.connected).toBe(true);
      await expect(discordRpc.setActivity({ details: 'Next' })).resolves.toBe(true);
      refuse = true;
      await expect(discordRpc.setActivity({ details: 'Refused' })).resolves.toBe(false);
      expect(discordRpc.connected).toBe(true);
    } finally {
      peers.forEach((s) => s.destroy());
      server.close();
    }
  });
});
