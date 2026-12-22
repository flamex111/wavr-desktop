import crypto from 'node:crypto';
import { tmpdir } from 'node:os';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const netFetchMock = vi.fn();

vi.mock('electron', () => ({
  app: {
    getVersion: () => '1.11.0',
    getPath: () => tmpdir(),
  },
  net: {
    fetch: (...args: unknown[]) => netFetchMock(...args),
  },
  protocol: {
    handle: vi.fn(),
  },
  safeStorage: {
    isEncryptionAvailable: () => false,
  },
}));

vi.stubGlobal('__ADDON_AUTH_URL__', '');

const { createAddonMediaHandler, handleAddonRequest, isAddonRequest } = await import('./addons');

const PAGE_ORIGIN = 'app://wavr';

beforeEach(() => {
  netFetchMock.mockReset();
});

describe('createAddonMediaHandler', () => {
  it('forwards Range with cache: no-store and AbortSignal, and strips Origin', async () => {
    const upstreamBody = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2, 3, 4]));
        controller.close();
      },
    });
    netFetchMock.mockResolvedValueOnce(
      new Response(upstreamBody, {
        status: 206,
        headers: { 'Content-Range': 'bytes 0-3/100', 'Content-Length': '4', 'Content-Type': 'audio/flac' },
      }),
    );

    const handler = createAddonMediaHandler(PAGE_ORIGIN);
    const ac = new AbortController();
    const res = await handler(
      new Request('wavr-media://streaming-qobuz-std.akamaized.net/track.flac?token=abc', {
        headers: { Origin: PAGE_ORIGIN, Range: 'bytes=0-3' },
        signal: ac.signal,
      }),
    );

    expect(res.status).toBe(206);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe(PAGE_ORIGIN);
    expect(res.headers.get('Content-Range')).toBe('bytes 0-3/100');
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3, 4]));

    const [url, init] = netFetchMock.mock.calls[0] as [string, RequestInit & { bypassCustomProtocolHandlers?: boolean }];
    expect(url).toBe('https://streaming-qobuz-std.akamaized.net/track.flac?token=abc');
    expect(init.cache).toBe('no-store');
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(init.bypassCustomProtocolHandlers).toBe(true);
    expect((init.headers as Record<string, string>).range).toBe('bytes=0-3');
    expect((init.headers as Record<string, string>).origin).toBeUndefined();
  });

  it('aborts in-flight net.fetch when request.signal aborts before headers arrive', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    let capturedSignal: AbortSignal | undefined;
    netFetchMock.mockImplementationOnce(
      (_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          capturedSignal = init.signal ?? undefined;
          init.signal?.addEventListener('abort', () => {
            reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
          });
        }),
    );

    const handler = createAddonMediaHandler(PAGE_ORIGIN);
    const ac = new AbortController();
    const pending = handler(
      new Request('wavr-media://cdn.example.com/song.flac', {
        headers: { Range: 'bytes=0-' },
        signal: ac.signal,
      }),
    );
    ac.abort();

    const res = await pending;
    expect(capturedSignal?.aborted).toBe(true);
    expect(res.status).toBe(499);
    expect(warnSpy).not.toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it('aborts upstream signal and cancels upstream body when request.signal aborts mid-stream', async () => {
    const cancelSpy = vi.fn();
    let capturedSignal: AbortSignal | undefined;
    netFetchMock.mockImplementationOnce((_url: string, init: RequestInit) => {
      capturedSignal = init.signal ?? undefined;
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array([10, 20]));
        },
        cancel(reason) {
          cancelSpy(reason);
        },
      });
      return Promise.resolve(new Response(stream, { status: 200 }));
    });

    const handler = createAddonMediaHandler(PAGE_ORIGIN);
    const ac = new AbortController();
    const res = await handler(new Request('wavr-media://cdn.example.com/song.flac', { signal: ac.signal }));
    const reader = res.body!.getReader();
    const first = await reader.read();
    expect(first.value).toEqual(new Uint8Array([10, 20]));

    ac.abort();
    await vi.waitFor(() => {
      expect(capturedSignal?.aborted).toBe(true);
      expect(cancelSpy).toHaveBeenCalledTimes(1);
    });
  });

  it('aborts upstream signal and cancels upstream body when downstream response stream is cancelled', async () => {
    const cancelSpy = vi.fn();
    let capturedSignal: AbortSignal | undefined;
    netFetchMock.mockImplementationOnce((_url: string, init: RequestInit) => {
      capturedSignal = init.signal ?? undefined;
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array([1, 2]));
        },
        cancel(reason) {
          cancelSpy(reason);
        },
      });
      return Promise.resolve(new Response(stream, { status: 200 }));
    });

    const handler = createAddonMediaHandler(PAGE_ORIGIN);
    const res = await handler(new Request('wavr-media://cdn.example.com/song.flac'));
    await res.body!.cancel('seek');

    expect(capturedSignal?.aborted).toBe(true);
    expect(cancelSpy).toHaveBeenCalledWith('seek');
  });

  it('returns 499 immediately without calling net.fetch when request.signal is already aborted', async () => {
    const handler = createAddonMediaHandler(PAGE_ORIGIN);
    const ac = new AbortController();
    ac.abort();
    const res = await handler(new Request('wavr-media://cdn.example.com/song.flac', { signal: ac.signal }));
    expect(res.status).toBe(499);
    expect(netFetchMock).not.toHaveBeenCalled();
  });
});

describe('source.saavnDecrypt', () => {
  it('decrypts a JioSaavn encrypted_media_url (single DES, key 38346591)', async () => {
    // Encrypt the way JioSaavn does: DES/ECB/PKCS5Padding, which triple DES
    // with K1 = K2 = K3 reproduces exactly.
    const key = Buffer.from('38346591'.repeat(3), 'utf8');
    const cipher = crypto.createCipheriv('des-ede3-ecb', key, null);
    const encrypted = Buffer.concat([
      cipher.update('https://aac.saavncdn.com/123/song_96.mp4', 'utf8'),
      cipher.final(),
    ]).toString('base64');
    const request = {
      channel: 'wavr-bridge', protocol: 1, direction: 'to-extension', id: '1',
      method: 'source.saavnDecrypt', params: { encrypted },
    } as const;
    expect(isAddonRequest(request)).toBe(true);
    const response = await handleAddonRequest(request);
    expect(response).toMatchObject({ ok: true, result: { url: 'https://aac.saavncdn.com/123/song_96.mp4' } });
  });

  it('refuses garbage instead of handing back nonsense', async () => {
    const response = await handleAddonRequest({
      channel: 'wavr-bridge', protocol: 1, direction: 'to-extension', id: '2',
      method: 'source.saavnDecrypt', params: { encrypted: 'not-base64!!' },
    } as const);
    expect(response.ok).toBe(false);
  });
});
