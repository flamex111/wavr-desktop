/**
 * On-demand Automix/Karaoke ONNX models.
 *
 * The models are far too large to bundle in the installer (the beat model
 * alone is ~23 MB), and no `models/` folder ships with the app, so the old
 * hard-coded `/models/<file>` URLs always 404'd (or returned the SPA's
 * index.html) and Automix/Karaoke silently fell back. Instead a model is
 * fetched the first time it is needed — same-origin `/models/<file>` first
 * (a self-hosted/web build may ship it), then the `models-v1` GitHub
 * release assets of flamex111/wavr-desktop — and kept in Cache Storage,
 * which both the page and the analysis/karaoke workers can read.
 * Settings → Playback → Automix & Karaoke Models shows progress and can
 * delete the cached copies.
 *
 * Release-asset note: the two .onnx files must be uploaded once to a
 * GitHub release tagged `models-v1` in flamex111/wavr-desktop; until then
 * the GitHub leg 404s and callers keep their existing no-model fallback.
 */

export interface WavrModel {
  file: string;
  label: string;
  detail: string;
  /** Approximate download size, for the settings row before download. */
  approxMb: number;
}

export const WAVR_MODELS: WavrModel[] = [
  {
    file: 'beat_this_final0_q8.onnx',
    label: 'Beat tracking model',
    detail: 'Beat This! — finds beats and downbeats for Automix blends.',
    approxMb: 23,
  },
  {
    file: 'vocals_umxhq_int8.onnx',
    label: 'Vocal separation model',
    detail: 'Open-Unmix — vocal mask for Karaoke and Automix phrase detection.',
    approxMb: 8,
  },
];

const CACHE_NAME = 'wavr-models-v1';
const GITHUB_RELEASE = 'https://github.com/flamex111/wavr-desktop/releases/download/models-v1';
/** A real model is megabytes; anything smaller is an error page/SPA shell. */
const MIN_MODEL_BYTES = 1024 * 1024;

const cacheKey = (file: string) => `/models/${file}`;

async function openCache(): Promise<Cache | null> {
  try {
    return typeof caches !== 'undefined' ? await caches.open(CACHE_NAME) : null;
  } catch {
    return null;
  }
}

export interface ModelStatus {
  file: string;
  cached: boolean;
  bytes: number | null;
}

export async function modelStatus(file: string): Promise<ModelStatus> {
  const cache = await openCache();
  const hit = await cache?.match(cacheKey(file)).catch(() => undefined);
  if (!hit) return { file, cached: false, bytes: null };
  const length = Number(hit.headers.get('content-length'));
  return { file, cached: true, bytes: Number.isFinite(length) && length > 0 ? length : null };
}

export async function deleteModel(file: string): Promise<void> {
  const cache = await openCache();
  await cache?.delete(cacheKey(file)).catch(() => false);
}

async function fetchWithProgress(
  url: string,
  onProgress?: (loaded: number, total: number | null) => void,
): Promise<Uint8Array | null> {
  let response: Response;
  try {
    response = await fetch(url);
  } catch {
    return null;
  }
  if (!response.ok) return null;
  // The SPA fallback answers unknown paths with index.html (200, text/html);
  // that must never be cached or handed to ONNX as a model.
  if ((response.headers.get('content-type') ?? '').includes('text/html')) return null;
  const total = Number(response.headers.get('content-length')) || null;
  if (!response.body) {
    const bytes = new Uint8Array(await response.arrayBuffer());
    return bytes.length >= MIN_MODEL_BYTES ? bytes : null;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      loaded += value.length;
      onProgress?.(loaded, total);
    }
  }
  if (loaded < MIN_MODEL_BYTES) return null;
  const bytes = new Uint8Array(loaded);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

/**
 * Downloads [file] (same-origin first, then GitHub release assets) into
 * Cache Storage. Returns the bytes, or null when neither source has it.
 */
export async function downloadModel(
  file: string,
  onProgress?: (loaded: number, total: number | null) => void,
): Promise<Uint8Array | null> {
  const bytes =
    (await fetchWithProgress(cacheKey(file), onProgress)) ??
    (await fetchWithProgress(`${GITHUB_RELEASE}/${file}`, onProgress));
  if (!bytes) return null;
  const cache = await openCache();
  await cache
    ?.put(
      cacheKey(file),
      new Response(bytes.slice().buffer, {
        headers: {
          'content-type': 'application/octet-stream',
          'content-length': String(bytes.length),
        },
      }),
    )
    .catch(() => undefined);
  return bytes;
}

/** Cached bytes, downloading on first use; null when unavailable. */
export async function getModelBytes(file: string): Promise<Uint8Array | null> {
  const cache = await openCache();
  const hit = await cache?.match(cacheKey(file)).catch(() => undefined);
  if (hit) {
    const bytes = new Uint8Array(await hit.arrayBuffer());
    if (bytes.length >= MIN_MODEL_BYTES) return bytes;
    await deleteModel(file);
  }
  return downloadModel(file);
}
