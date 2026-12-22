import { create } from 'zustand';
import { config } from '@/config';
import { getBridge } from '@/extension/bridge';
import { trackLog } from '@/playback/trackLog';
import { JIOSAAVN_ID, JioSaavnClient, SOUNDCLOUD_ID, SoundCloudClient } from './builtin';
import { AddonClient, AddonNotFound, AddonRejected, AddonUnavailable, endpoint, manifestUrl, normalizeBase, redact } from './client';
import { BUILT_IN_IDS, QOBUZ_ID, QobuzClient, TIDAL_ID, TidalClient } from './lossless';
import { MONOCHROME_ID, MonochromeClient } from './monochrome';
import { displayNameOf, isPlayable, parseManifest, qualityOptions, type AddonManifest, type AddonQualityOption } from './models';

export { JIOSAAVN_ID, SOUNDCLOUD_ID };

/**
 * The user's addons (SourceRegistry.kt, addons only: the desktop app's other
 * source is YouTube Music, which is always there and always last). The list
 * order is the order they're asked in. Kept by the desktop app, encrypted:
 * an addon URL can carry its user's private token.
 */
export interface AddonConfig {
  id: string;
  /** What the addon calls itself (its manifest's name), or what the user typed. */
  label: string;
  baseUrl: string;
  enabled: boolean;
  /** The manifest's `quality` choices as it last said, and the user's pick (null: the first). */
  qualityOptions: AddonQualityOption[];
  pickedQuality: string | null;
  /** The manifest's `wavrAuth` as it last said; null until read, false for an outdated addon. */
  wavrAuth: boolean | null;
  /** The manifest's `allowDownloads` as it last said; null or absent until read, which counts as allowed. */
  downloadsAllowed?: boolean | null;
}

export type AddonHealth =
  | { kind: 'ok'; detail: string | null }
  /** Wrong in a way retrying won't fix: a bad URL, a refused verification. */
  | { kind: 'rejected'; reason: string }
  /** Down for now; still used, and asked again next track. */
  | { kind: 'unreachable'; reason: string };

const SETTINGS_KEY = 'wavr:addons';

/**
 * Which lossless source playback asks (Settings › Playback / Addons › Playback
 * Source). 'auto' asks every enabled addon, then the built-ins in source-list
 * order (Qobuz, Tidal, Monochrome, JioSaavn, SoundCloud), each honouring its
 * own toggle below. 'monochrome' asks only built-in Monochrome. 'tidal'/'qobuz'
 * ask the built-in of that name first, then addons that serve that provider
 * (e.g. a Unified addon, whose URL takes ?sources=tidal|qobuz).
 */
export type PlaybackSource = 'auto' | 'monochrome' | 'tidal' | 'qobuz';
export const PLAYBACK_SOURCES: { value: PlaybackSource; label: string }[] = [
  { value: 'auto', label: 'Auto (all sources)' },
  { value: 'monochrome', label: 'Monochrome' },
  { value: 'tidal', label: 'Tidal' },
  { value: 'qobuz', label: 'Qobuz' },
];
const isPlaybackSource = (v: unknown): v is PlaybackSource =>
  v === 'auto' || v === 'monochrome' || v === 'tidal' || v === 'qobuz';

interface AddonsState {
  loaded: boolean;
  sources: AddonConfig[];
  /** Play a YouTube Music track from an addon when one has it, before trying YouTube. */
  playFromAddons: boolean;
  /**
   * The phone's Direct Source Stream: a track waits for the addons and plays
   * from one from its first note, with YouTube only the fallback. Off, a track
   * starts on whichever answers first and a better copy is swapped in mid-song.
   */
  directSourceStream: boolean;
  /** The phone's "Track length tolerance": how far a substitute's runtime may sit from the recording's. */
  lengthSlackSec: number;
  /** The lossless source playback asks; see PlaybackSource. */
  playbackSource: PlaybackSource;
  /**
   * Per-source on/off for the built-in source list, keyed by source id
   * ('qobuz', 'tidal', 'monochrome', 'jiosaavn', 'soundcloud', and
   * OFFICIAL_VIDEO_ID for the official-video source). A missing key is on:
   * every source starts enabled, and only an explicit off is stored.
   */
  sourceEnabled: Record<string, boolean>;
  setPlaybackSource: (source: PlaybackSource) => void;
  setSourceEnabled: (id: string, on: boolean) => void;
  setPlayFromAddons: (on: boolean) => void;
  setDirectSourceStream: (on: boolean) => void;
  setLengthSlackSec: (sec: number) => void;
}

/** The phone's bounds and default (AppSettings.*_UPGRADE_LENGTH_SLACK_SECONDS). */
export const MIN_LENGTH_SLACK_SEC = 0;
export const MAX_LENGTH_SLACK_SEC = 10;
export const DEFAULT_LENGTH_SLACK_SEC = 5;

type Settings = Pick<AddonsState, 'playFromAddons' | 'directSourceStream' | 'lengthSlackSec' | 'playbackSource' | 'sourceEnabled'>;

const clampSlack = (sec: number) => Math.min(MAX_LENGTH_SLACK_SEC, Math.max(MIN_LENGTH_SLACK_SEC, Math.round(sec)));

/** Only explicit boolean toggles survive a load; anything else reads as the default (on). */
function sanitizeSourceEnabled(raw: unknown): Record<string, boolean> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, boolean> = {};
  for (const [id, on] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof on === 'boolean') out[id] = on;
  }
  return out;
}

function loadSettings(): Settings {
  // Direct Source Stream defaults ON: lossless from the first note, YouTube only the fallback.
  const defaults: Settings = { playFromAddons: true, directSourceStream: true, lengthSlackSec: DEFAULT_LENGTH_SLACK_SEC, playbackSource: 'auto', sourceEnabled: {} };
  try {
    const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}') as Partial<Settings>;
    return {
      playFromAddons: saved.playFromAddons ?? defaults.playFromAddons,
      directSourceStream: saved.directSourceStream ?? defaults.directSourceStream,
      lengthSlackSec: typeof saved.lengthSlackSec === 'number' ? clampSlack(saved.lengthSlackSec) : defaults.lengthSlackSec,
      playbackSource: isPlaybackSource(saved.playbackSource) ? saved.playbackSource : defaults.playbackSource,
      sourceEnabled: sanitizeSourceEnabled(saved.sourceEnabled),
    };
  } catch {
    return defaults;
  }
}

export const useAddons = create<AddonsState>()((set, get) => {
  const save = (patch: Partial<Settings>) => {
    set(patch);
    const { playFromAddons, directSourceStream, lengthSlackSec, playbackSource, sourceEnabled } = get();
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({ playFromAddons, directSourceStream, lengthSlackSec, playbackSource, sourceEnabled }));
  };
  return {
    loaded: !config.desktop,
    sources: [],
    ...loadSettings(),
    setPlaybackSource: (playbackSource) => save({ playbackSource }),
    setSourceEnabled: (id, on) => save({ sourceEnabled: { ...get().sourceEnabled, [id]: on } }),
    setPlayFromAddons: (playFromAddons) => save({ playFromAddons }),
    setDirectSourceStream: (directSourceStream) => save({ directSourceStream }),
    setLengthSlackSec: (sec) => save({ lengthSlackSec: clampSlack(sec) }),
  };
});

/** The listener's length tolerance, in seconds. */
export const lengthSlackSec = () => useAddons.getState().lengthSlackSec;

// ── Clients: one per source, kept while its address and pick are unchanged ──────

const clients = new Map<string, { client: AddonClient; baseUrl: string; picked: string | null }>();

/**
 * Every built-in source id: the lossless three (lossless.ts BUILT_IN_IDS)
 * plus JioSaavn and SoundCloud (builtin.ts). Built-ins are never stored in
 * the user's addon list and their policy is fixed in code, so
 * recordPolicy skips all of them.
 */
export const BUILT_IN_SOURCE_IDS = new Set([...BUILT_IN_IDS, JIOSAAVN_ID, SOUNDCLOUD_ID]);

export function clientFor(source: AddonConfig): AddonClient {
  if (BUILT_IN_SOURCE_IDS.has(source.id)) {
    const held = clients.get(source.id);
    if (held) return held.client;
    const client =
      source.id === MONOCHROME_ID
        ? new MonochromeClient()
        : source.id === TIDAL_ID
          ? new TidalClient()
          : source.id === JIOSAAVN_ID
            ? new JioSaavnClient()
            : source.id === SOUNDCLOUD_ID
              ? new SoundCloudClient()
              : new QobuzClient();
    clients.set(source.id, { client, baseUrl: source.baseUrl, picked: null });
    return client;
  }
  const held = clients.get(source.id);
  if (held && held.baseUrl === source.baseUrl && held.picked === source.pickedQuality) return held.client;
  held?.client.clear();
  const client = new AddonClient(source.baseUrl, source.pickedQuality);
  clients.set(source.id, { client, baseUrl: source.baseUrl, picked: source.pickedQuality });
  return client;
}

/** Built-in Qobuz lossless (hi-res-max FLAC through the broker), first built-in asked in Auto. */
export const QOBUZ_SOURCE: AddonConfig = {
  id: QOBUZ_ID, label: 'Qobuz', baseUrl: 'https://www.qobuz.com',
  enabled: true, qualityOptions: [], pickedQuality: null, wavrAuth: false, downloadsAllowed: true,
};

/** Built-in Tidal lossless (LOSSLESS FLAC through the broker), asked after Qobuz in Auto. */
export const TIDAL_SOURCE: AddonConfig = {
  id: TIDAL_ID, label: 'Tidal', baseUrl: 'https://tidal.com',
  enabled: true, qualityOptions: [], pickedQuality: null, wavrAuth: false, downloadsAllowed: true,
};

/** Built-in Monochrome lossless, asked after Tidal in Auto. */
export const MONOCHROME_SOURCE: AddonConfig = {
  id: MONOCHROME_ID, label: 'Monochrome', baseUrl: 'https://tracks.monochrome.st',
  enabled: true, qualityOptions: [], pickedQuality: null, wavrAuth: false, downloadsAllowed: true,
};

/** Built-in JioSaavn (AAC, up to 320 kbps where the catalogue has it), asked after Monochrome in Auto. */
export const JIOSAAVN_SOURCE: AddonConfig = {
  id: JIOSAAVN_ID, label: 'JioSaavn', baseUrl: 'https://www.jiosaavn.com',
  enabled: true, qualityOptions: [], pickedQuality: null, wavrAuth: false, downloadsAllowed: true,
};

/** Built-in SoundCloud (progressive MP3, 128 kbps), last built-in asked in Auto. */
export const SOUNDCLOUD_SOURCE: AddonConfig = {
  id: SOUNDCLOUD_ID, label: 'SoundCloud', baseUrl: 'https://soundcloud.com',
  enabled: true, qualityOptions: [], pickedQuality: null, wavrAuth: false, downloadsAllowed: true,
};

/**
 * The built-in source list in the order Auto asks them, for the Sources
 * UI: Qobuz, Tidal, Monochrome, JioSaavn, SoundCloud. Each row's toggle
 * is `sourceEnabled` under its id (missing = on).
 */
export const BUILT_IN_SOURCE_LIST: AddonConfig[] = [
  QOBUZ_SOURCE, TIDAL_SOURCE, MONOCHROME_SOURCE, JIOSAAVN_SOURCE, SOUNDCLOUD_SOURCE,
];

const BUILT_IN_SOURCES: Record<string, AddonConfig> = {
  [QOBUZ_ID]: QOBUZ_SOURCE,
  [TIDAL_ID]: TIDAL_SOURCE,
  [MONOCHROME_ID]: MONOCHROME_SOURCE,
  [JIOSAAVN_ID]: JIOSAAVN_SOURCE,
  [SOUNDCLOUD_ID]: SOUNDCLOUD_SOURCE,
};

/** The official-video source's toggle id in `sourceEnabled`; it is a video source, not an addon client. */
export const OFFICIAL_VIDEO_ID = 'official-video';

/** Whether a built-in source's toggle is on. Every source defaults on; only an explicit off counts. */
export const isSourceEnabled = (id: string): boolean => useAddons.getState().sourceEnabled[id] !== false;

/** Whether the official-video source is on (default on, like every source). */
export const officialVideoEnabled = (): boolean => isSourceEnabled(OFFICIAL_VIDEO_ID);

export const NOTEBURNER_ID = 'noteburner';

/**
 * NoteBurner's row in the source list. There is no backend behind it yet:
 * NoteBurner is served by a server whose link wavr does not have, so the
 * row is shown unavailable rather than offered as a source that would
 * only fail. No toggle is honoured for it and activeAddons never asks it.
 */
export const NOTEBURNER_SOURCE = {
  id: NOTEBURNER_ID,
  label: 'NoteBurner',
  detail: 'AAC 256 kbps',
  available: false,
  enabled: false,
  reason: 'Needs the NoteBurner server link, which is not set up yet',
} as const;

/** Providers an addon names itself as serving: its label, host, or ?sources= list. */
export function providersOf(source: AddonConfig): PlaybackSource[] {
  const found = new Set<PlaybackSource>();
  let named = source.label.toLowerCase();
  try {
    const url = new URL(source.baseUrl);
    named += ` ${url.host.toLowerCase()}`;
    for (const name of (url.searchParams.get('sources') ?? '').split(/[\s,|]+/)) {
      const provider = name.trim().toLowerCase();
      if (provider === 'tidal' || provider === 'qobuz' || provider === 'monochrome') found.add(provider);
    }
  } catch {
    named += ` ${source.baseUrl.toLowerCase()}`;
  }
  for (const provider of ['tidal', 'qobuz', 'monochrome'] as const) {
    if (new RegExp(`\\b${provider}\\b`).test(named)) found.add(provider);
  }
  return [...found];
}

/**
 * The same addon asked for one provider only. A Unified-style addon reads
 * ?sources= on every request (client.ts), so pinning it there is what makes
 * "Tidal" mean Tidal instead of whichever provider answers first. The stored
 * config is untouched; only the copy handed to the client changes.
 */
function pinnedTo(source: AddonConfig, provider: 'tidal' | 'qobuz'): AddonConfig {
  try {
    const url = new URL(source.baseUrl);
    if (url.searchParams.get('sources') === provider) return source;
    url.searchParams.set('sources', provider);
    return { ...source, baseUrl: url.toString() };
  } catch {
    return source;
  }
}

/**
 * The sources playback/search ask, in order, honouring the Playback Source
 * pick and each built-in's own toggle. Auto: the user's own addons, then
 * the built-ins in source-list order (Qobuz, Tidal, Monochrome, JioSaavn,
 * SoundCloud) that are toggled on. Monochrome: only that built-in, when
 * its toggle is on. Tidal/Qobuz: the built-in first (when toggled on),
 * then addons naming that provider; if none names one, every enabled
 * addon is asked pinned to it (a generic Unified addon serves both that
 * way, and one that cannot simply has nothing). Off desktop there are no
 * built-ins, only the user's addons.
 */
export function activeAddons(): AddonConfig[] {
  const { sources, playbackSource } = useAddons.getState();
  const own = sources.filter((s) => s.enabled && s.baseUrl && !BUILT_IN_SOURCE_IDS.has(s.id));
  if (playbackSource === 'monochrome') {
    return config.desktop && isSourceEnabled(MONOCHROME_ID) ? [MONOCHROME_SOURCE] : [];
  }
  if (playbackSource === 'tidal' || playbackSource === 'qobuz') {
    const named = own.filter((s) => providersOf(s).includes(playbackSource));
    const addons = (named.length ? named : own).map((s) => pinnedTo(s, playbackSource));
    const builtIn = config.desktop && isSourceEnabled(playbackSource) ? [BUILT_IN_SOURCES[playbackSource]!] : [];
    return [...builtIn, ...addons];
  }
  const builtIns = config.desktop ? BUILT_IN_SOURCE_LIST.filter((s) => isSourceEnabled(s.id)) : [];
  return [...own, ...builtIns];
}

export function addonById(id: string): AddonConfig | null {
  if (config.desktop && BUILT_IN_SOURCES[id]) return BUILT_IN_SOURCES[id];
  return useAddons.getState().sources.find((s) => s.id === id) ?? null;
}

/** "Unified (Quality First)", else the host. Never blank. */
export function addonName(source: AddonConfig): string {
  if (source.label.trim()) return source.label;
  try {
    return new URL(source.baseUrl).host;
  } catch {
    return 'Addon';
  }
}

// ── Loading and saving, through the desktop app ───────────────────────────────

async function waitForBridge(): Promise<ReturnType<typeof getBridge>> {
  for (let i = 0; i < 100; i++) {
    const bridge = getBridge();
    if (bridge) return bridge;
    await new Promise((r) => setTimeout(r, 100));
  }
  return null;
}

let loading: Promise<void> | null = null;

/** Reads the stored list once; every reader awaits this. */
export function ensureAddonsLoaded(): Promise<void> {
  if (!config.desktop) return Promise.resolve();
  loading ??= (async () => {
    try {
      const bridge = await waitForBridge();
      const answer = bridge ? await bridge.call('addon.loadSources', {}) : { sources: null };
      const sources = (answer.sources ?? []).flatMap((raw) => {
        const s = raw as Partial<AddonConfig>;
        return s && typeof s.id === 'string' && typeof s.baseUrl === 'string'
          ? [
              {
                id: s.id,
                label: s.label ?? '',
                baseUrl: s.baseUrl,
                enabled: s.enabled !== false,
                qualityOptions: Array.isArray(s.qualityOptions) ? s.qualityOptions : [],
                pickedQuality: s.pickedQuality ?? null,
                wavrAuth: s.wavrAuth ?? null,
                downloadsAllowed: s.downloadsAllowed ?? null,
              },
            ]
          : [];
      });
      useAddons.setState({ sources, loaded: true });
    } catch (error) {
      trackLog.w(`addons: couldn’t read the saved list: ${String(error)}`);
      useAddons.setState({ loaded: true });
    }
  })();
  return loading;
}

function publish(next: AddonConfig[]): void {
  const previous = useAddons.getState().sources;
  useAddons.setState({ sources: next });
  // A removed addon's answers describe a server that's no longer selected.
  for (const old of previous) {
    if (!next.some((s) => s.id === old.id)) {
      clients.get(old.id)?.client.clear();
      clients.delete(old.id);
    }
  }
  void getBridge()
    ?.call('addon.saveSources', { sources: next })
    .catch((error: unknown) => trackLog.w(`addons: couldn’t save the list: ${String(error)}`));
}

export const addonsEditor = {
  add(source: AddonConfig) {
    publish([...useAddons.getState().sources, source]);
  },
  update(source: AddonConfig) {
    publish(useAddons.getState().sources.map((s) => (s.id === source.id ? source : s)));
  },
  remove(id: string) {
    publish(useAddons.getState().sources.filter((s) => s.id !== id));
  },
  setEnabled(id: string, enabled: boolean) {
    publish(useAddons.getState().sources.map((s) => (s.id === id ? { ...s, enabled } : s)));
  },
  setPickedQuality(id: string, picked: string | null) {
    publish(useAddons.getState().sources.map((s) => (s.id === id ? { ...s, pickedQuality: picked } : s)));
  },
  /** Moves [id] one place up (-1) or down (+1): the order they're asked in. */
  move(id: string, by: -1 | 1) {
    const list = [...useAddons.getState().sources];
    const at = list.findIndex((s) => s.id === id);
    const to = at + by;
    if (at < 0 || to < 0 || to >= list.length) return;
    [list[at], list[to]] = [list[to]!, list[at]!];
    publish(list);
  },
};

/** Records what an addon's manifest said, when it changed (SourceRegistry.updatePolicy). */
export function recordPolicy(id: string, manifest: AddonManifest | null): void {
  // A built-in's policy is fixed in code; recording it would only re-save
  // the user's list unchanged on every match.
  if (BUILT_IN_SOURCE_IDS.has(id)) return;
  const current = addonById(id);
  if (!current) return;
  const options = manifest ? qualityOptions(manifest) : current.qualityOptions;
  const auth = manifest ? manifest.requiresWavrAuth : false;
  const downloadsAllowed = manifest ? manifest.downloadsAllowed : (current.downloadsAllowed ?? true);
  if (
    current.wavrAuth === auth &&
    (current.downloadsAllowed ?? true) === downloadsAllowed &&
    JSON.stringify(current.qualityOptions) === JSON.stringify(options)
  ) {
    return;
  }
  addonsEditor.update({ ...current, qualityOptions: options, wavrAuth: auth, downloadsAllowed });
}

// ── Adding: what is at a URL ──────────────────────────────────────────────────

/**
 * Works out what is at [url] and returns a config that speaks to it, or a
 * line for the user saying what was found instead (SourceFormats.identify).
 * The manifest first, then the pasted document itself, then a bare `/search`:
 * an addon that never published a manifest still works.
 */
export async function identifyAddon(raw: string, existing?: AddonConfig): Promise<AddonConfig> {
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    throw new AddonRejected('That is not a web address wavr can open');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') throw new AddonRejected('Addons are reached over HTTP(S)');
  const base = normalizeBase(raw);
  const probe = new AddonClient(base);
  const fromManifest = (manifest: AddonManifest): AddonConfig => {
    const options = qualityOptions(manifest);
    return {
      id: existing?.id ?? crypto.randomUUID(),
      label: displayNameOf(manifest),
      baseUrl: base,
      enabled: existing?.enabled ?? true,
      qualityOptions: options,
      // The address may now name a different addon, whose list this pick was never on.
      pickedQuality: options.some((o) => o.value === existing?.pickedQuality) ? existing!.pickedQuality : null,
      wavrAuth: manifest.requiresWavrAuth,
      downloadsAllowed: manifest.downloadsAllowed,
    };
  };

  let firstFailure: unknown = null;
  try {
    return fromManifest(await probe.manifest());
  } catch (error) {
    firstFailure = error;
  }
  // A manifest under another name: the document that was pasted.
  const pasted = parsed.pathname.split('/').pop() ?? '';
  if (/\.json$/i.test(pasted) && pasted.toLowerCase() !== 'manifest.json') {
    try {
      const document = parseManifest(await probe.fetchDocument(endpoint(base, [pasted])));
      if (document.id && isPlayable(document)) return fromManifest(document);
    } catch {
      // Falls through to the search probe.
    }
  }
  try {
    await probe.probeSearch();
    trackLog.d(`addons: ${redact(base)} has no manifest, but /search answered`);
    return { ...fromManifest({ id: base, name: '', version: '', resources: ['search', 'stream'], settings: [], downloadsAllowed: true, requiresWavrAuth: false }), wavrAuth: false };
  } catch {
    // The manifest's failure says more than the probe's.
  }
  if (firstFailure instanceof AddonRejected || firstFailure instanceof AddonUnavailable) throw firstFailure;
  if (firstFailure instanceof AddonNotFound) throw new AddonRejected(`Nothing at ${manifestUrl(base).replace(/\?.*$/, '')}`);
  throw new AddonUnavailable('Nothing answered at that address');
}

/**
 * The address another configured addon already uses, or null. Scheme and host
 * compared without case; the path and query with it, since either can hold a
 * token and two tokens differing in case are two credentials.
 */
export function duplicateOf(raw: string, exceptId?: string): AddonConfig | null {
  const canonical = (value: string) => {
    try {
      const u = new URL(normalizeBase(value));
      return `${u.protocol}//${u.host.toLowerCase()}${u.pathname.replace(/\/+$/, '')}${u.search}`;
    } catch {
      return value.trim();
    }
  };
  const wanted = canonical(raw);
  return useAddons.getState().sources.find((s) => s.id !== exceptId && canonical(s.baseUrl) === wanted) ?? null;
}

/**
 * Whether [source] is there and usable (AddonSource.health): the manifest
 * answers it, and for an addon asking for auth, whether this computer can be
 * verified. An addon with no manifest is healthy once its search answers.
 */
export async function checkHealth(source: AddonConfig): Promise<AddonHealth> {
  const client = clientFor(source);
  try {
    const manifest = await client.manifest();
    recordPolicy(source.id, manifest);
    if (manifest.requiresWavrAuth) {
      try {
        await client.checkAuth();
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        return error instanceof AddonRejected ? { kind: 'rejected', reason } : { kind: 'unreachable', reason };
      }
    }
    // The name is the row's title already; the version is what's new here.
    return { kind: 'ok', detail: manifest.version ? `v${manifest.version}` : null };
  } catch (failure) {
    if (failure instanceof AddonRejected) recordPolicy(source.id, null);
    try {
      await client.probeSearch();
      return { kind: 'ok', detail: 'no manifest, search works' };
    } catch {
      // The manifest's failure is the one to show.
    }
    const reason = failure instanceof Error ? failure.message : 'Couldn’t reach the addon';
    return failure instanceof AddonRejected ? { kind: 'rejected', reason } : { kind: 'unreachable', reason };
  }
}
