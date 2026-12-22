import { beforeEach, describe, expect, it, vi } from 'vitest';

const callMock = vi.fn();

vi.mock('@/extension/bridge', () => ({
  getBridge: () => ({ call: callMock }),
}));

const { JioSaavnClient, SoundCloudClient } = await import('./builtin');

const jsonAnswer = (value: unknown) => ({ status: 200, headers: {}, body: JSON.stringify(value), bodyEncoding: 'text', url: '', authed: false });
const textAnswer = (body: string) => ({ status: 200, headers: {}, body, bodyEncoding: 'text', url: '', authed: false });

const saavnSong = (patch: Record<string, unknown> = {}, more: Record<string, unknown> = {}) => ({
  id: 'song1',
  title: 'Brown &quot;Rang&quot;',
  image: 'http://c.saavncdn.com/123/cover-150x150.jpg',
  explicit_content: '0',
  more_info: {
    album: 'International Villager',
    encrypted_media_url: 'ENCRYPTED',
    duration: '176',
    '320kbps': 'true',
    artistMap: { primary_artists: [{ id: 'a1', name: 'Yo Yo Honey Singh' }] },
    ...more,
  },
  ...patch,
});

beforeEach(() => {
  callMock.mockReset();
});

describe('JioSaavn built-in', () => {
  it('searches api.php and reads rows with explicit first', async () => {
    callMock.mockResolvedValueOnce(
      jsonAnswer({
        results: [
          saavnSong({ id: 'clean' }),
          saavnSong({ id: 'explicit', explicit_content: '1' }, { '320kbps': 'false' }),
        ],
      }),
    );
    const rows = await new JioSaavnClient().search('brown rang');
    const [method, params] = callMock.mock.calls[0] as [string, { url: string; headers: Record<string, string> }];
    expect(method).toBe('addon.fetch');
    const url = new URL(params.url);
    expect(url.searchParams.get('__call')).toBe('search.getResults');
    expect(url.searchParams.get('q')).toBe('brown rang');
    expect(params.headers.Cookie).toBe('explicit_content=1');
    expect(rows.map((r) => r.id)).toEqual(['explicit', 'clean']);
    expect(rows[1]).toMatchObject({
      title: 'Brown "Rang"',
      artist: 'Yo Yo Honey Singh',
      album: 'International Villager',
      durationSec: 176,
      artwork: 'https://c.saavncdn.com/123/cover-500x500.jpg',
      format: 'AAC',
      audioQuality: '320kbps',
    });
    // No 320 rendition in the catalogue: no bitrate is claimed on the row.
    expect(rows[0]!.audioQuality).toBe('');
  });

  it('decrypts via the bridge and rewrites to _320 only when the catalogue has it', async () => {
    callMock
      .mockResolvedValueOnce(jsonAnswer({ song1: saavnSong() }))
      .mockResolvedValueOnce({ url: 'https://aac.saavncdn.com/123/song_96.mp4?token=abc' });
    const stream = await new JioSaavnClient().stream('song1');
    expect(callMock.mock.calls[1]).toEqual([
      'source.saavnDecrypt',
      { encrypted: 'ENCRYPTED' },
      expect.objectContaining({ timeoutMs: expect.any(Number) }),
    ]);
    expect(stream.url).toBe('https://aac.saavncdn.com/123/song_320.mp4?token=abc');
    expect(stream.kbps).toBe(320);
    expect(stream.statedCodec).toBe('aac');
  });

  it('keeps the offered rendition and refuses 96 kbps', async () => {
    callMock
      .mockResolvedValueOnce(jsonAnswer({ songs: [saavnSong({}, { '320kbps': 'false' })] }))
      .mockResolvedValueOnce({ url: 'https://aac.saavncdn.com/123/song_96.mp4' });
    const stream = await new JioSaavnClient().stream('song1');
    expect(stream.url).toBe('');
    expect(stream.error).toContain('96 kbps');
  });
});

describe('SoundCloud built-in', () => {
  it('scrapes the client id, searches api-v2 and resolves the progressive MP3', async () => {
    callMock.mockImplementation(async (method: string, params: { url: string }) => {
      expect(method).toBe('addon.fetch');
      const url = new URL(params.url);
      if (url.hostname === 'soundcloud.com') {
        return textAnswer('<script src="https://a.sndcdn.com/assets/app-abc.js"></script>');
      }
      if (url.hostname === 'a.sndcdn.com') return textAnswer('var x={client_id:"AbCdEfGh1234567890AbCdEfGh123456"};');
      if (url.pathname === '/search/tracks') {
        expect(url.searchParams.get('client_id')).toBe('AbCdEfGh1234567890AbCdEfGh123456');
        return jsonAnswer({
          collection: [
            {
              id: 42, title: 'A Track', duration: 201_000, streamable: true,
              artwork_url: 'https://i1.sndcdn.com/artworks-x-large.jpg',
              user: { username: 'An Artist' },
              media: {
                transcodings: [
                  { url: 'https://api-v2.soundcloud.com/media/42/hls', format: { protocol: 'hls', mime_type: 'audio/mpegurl' } },
                  { url: 'https://api-v2.soundcloud.com/media/42/progressive', format: { protocol: 'progressive', mime_type: 'audio/mpeg' } },
                ],
              },
            },
            // HLS only: never offered, it cannot play as a progressive MP3.
            {
              id: 43, title: 'HLS Only', duration: 100_000, streamable: true, user: { username: 'An Artist' },
              media: { transcodings: [{ url: 'https://api-v2.soundcloud.com/media/43/hls', format: { protocol: 'hls', mime_type: 'audio/mpegurl' } }] },
            },
          ],
        });
      }
      if (url.pathname === '/media/42/progressive') {
        expect(url.searchParams.get('client_id')).toBe('AbCdEfGh1234567890AbCdEfGh123456');
        return jsonAnswer({ url: 'https://cf-media.sndcdn.com/track.mp3?Policy=x' });
      }
      throw new Error(`unexpected ${params.url}`);
    });

    const client = new SoundCloudClient();
    const rows = await client.search('a track');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: '42', title: 'A Track', artist: 'An Artist', durationSec: 201,
      artwork: 'https://i1.sndcdn.com/artworks-x-t500x500.jpg',
      format: 'MP3', audioQuality: '128kbps',
    });
    const stream = await client.stream('42');
    expect(stream.url).toBe('https://cf-media.sndcdn.com/track.mp3?Policy=x');
    expect(stream.kbps).toBe(128);
    expect(stream.statedCodec).toBe('mp3');
  });
});
