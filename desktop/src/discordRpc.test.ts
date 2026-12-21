import { describe, expect, it } from 'vitest';
import { activityOf, frame, ipcPaths } from './discordRpc';
describe('discord rpc', () => {
  it('frames handshake', () => { const f = frame(0, { v: 1 }); expect(f.readInt32LE(0)).toBe(0); expect(JSON.parse(f.subarray(8).toString())).toEqual({ v: 1 }); });
  it('windows pipes', () => { expect(ipcPaths('win32')[0]).toContain('discord-ipc-0'); expect(ipcPaths('win32')).toHaveLength(10); });
  it('activity', () => {
    const a = activityOf({ videoId: 'x', title: 'Song', artist: 'Artist', artworkUrl: 'https://i/x.jpg', positionMs: 1000, durationMs: 61000, playbackRate: 1, audioQuality: null } as never,
      { activityName: 'wavr', activityType: 'listening', status: 'online', useDetails: true, button1Visible: true, button1Text: '', button2Visible: false, button2Text: '' } as never, 100000);
    expect(a.details).toBe('Song'); expect(a.timestamps).toEqual({ start: 99000, end: 159000 });
  });
});
