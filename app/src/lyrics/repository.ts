import {
  isInstrumentalNotice,
  lyricsTimingQuality,
  withBackgroundVocals,
  type LyricLine,
} from './model';
import { lyricsGet } from './http';
import { parseSavedLyrics, type Parsed } from './parse';
import * as providers from './providers';
import { enabledSources, useLyricsSettings } from './settings';
import { artistForLyricsSearch, forLyricsSearch, sourceById, type LyricsSourceId } from './sources';
import { writeLrc } from './lrc';
import { writeTtml } from './ttml';
import { desktop } from '@/desktop';
import { useDownloads } from '@/playback/downloadedStore';

/**
 * Where the player gets its lyrics: a port of LyricsRepository.kt.
 *
 * - Every enabled source is asked at the same time, but their answers are
 *   taken in priority order: a lower source finishing first never preempts a
 *   higher one still pending.
 * - A strongly word/syllable-timed answer (real word timings on most lines;
 *   a sentence-length span doesn't count) wins outright. Otherwise, with
 *   "prefer syllable timing" on, the search carries on past line-timed and
 *   sparsely word-timed answers and the best-timed one wins; the rest are
 *   kept as fallbacks. A line-timed saved sidecar or phone answer is a
 *   fallback too, never a blocker.
 * - Before anyone is asked, BiniLyrics names the recording (an ISRC, in at
 *   most 2.5 s), so lrc.red and LyricsPlus can ask by recording, not name.
 * - Genius (a scraper) is only asked once every source above it has missed.
 */

export interface LyricsTrack {
  videoId: string;
  title: string;
  artist: string;
  durationMs: number;
  album: string | null;
}

export type LyricsResultSource = LyricsSourceId | 'local';

export interface LyricsResult {
  source: LyricsResultSource;
  label: string;
  lines: LyricLine[];
  /** The provider's own TTML, or ours written from the lines. Saved on download. */
  ttml: string;
  /**
   * What am-lyrics renders. The same as `ttml` for real word/syllable
   * timings; for line-timed lyrics a display document whose words carry
   * estimated boundaries inside each line, so the highlight still moves
   * word by word instead of sweeping the full sentence.
   */
  displayTtml?: string;
  /** The provider's `.lrc` document, or serialized `.lrc` from the lines. */
  lrc?: string;
  /** Native wire format the winning provider returned (`ttml` vs `lrc`). */
  rawFormat?: 'ttml' | 'lrc';
  /** Real word timings on at least one line (a sentence-length span doesn't count). */
  wordSynced: boolean;
  synced: boolean;
  /** Provider-comparable timing quality (model.lyricsTimingQuality). */
  timingScore?: number;
  /** Word timing good enough that no better provider was worth waiting for. */
  strongWordSync?: boolean;
}

/** One provider's part in a lookup, for the provider picker. */
export type SourceState = 'pending' | 'found' | 'missing';

const IDENTIFY_TIMEOUT_MS = 2500;
const CACHE_TTL_MS = 12 * 60 * 60_000;

/** The recording behind a video id, once something worked it out (bounded, memory only). */
const isrcs = new Map<string, string>();
function remember(videoId: string, isrc: string | null | undefined) {
  if (!isrc || !videoId) return;
  isrcs.delete(videoId);
  isrcs.set(videoId, isrc);
  if (isrcs.size > 100) isrcs.delete(isrcs.keys().next().value!);
}

const cache = new Map<string, { at: number; result: LyricsResult | null }>();

/** Drops every remembered answer: a newly allowed host may have what was missing. */
export function forgetLyrics() {
  cache.clear();
}

/**
 * Indic scripts (Devanagari to Malayalam). A provider's TTML can split a letter from its
 * matra across syllable spans; the parsed lines have those snapped back together, so such
 * lyrics reach am-lyrics as TTML written from them instead of the original document.
 */
const INDIC = /[\u0900-\u0dff]/;

function toResult(source: LyricsResultSource, parsed: Parsed): LyricsResult {
  const lines = withBackgroundVocals(parsed.lines);
  const rawFormat: 'ttml' | 'lrc' = parsed.ttml !== null ? 'ttml' : 'lrc';
  const quality = lyricsTimingQuality(lines);
  const synced = lines.some((l) => l.timeMs > 0 || l.words.length);
  // The provider's document is rendered as-is only when it really is word
  // timed (and not Indic, whose spans may cut a letter from its matra).
  // A line-timed document — including one whose lines are single
  // sentence-length spans — is rewritten with per-word display timings.
  const renderRaw = parsed.ttml !== null && !INDIC.test(parsed.ttml) && quality.strong;
  return {
    source,
    label: source === 'local' ? 'Local Storage' : (sourceById(source)?.label ?? source),
    lines,
    ttml: parsed.ttml !== null && !INDIC.test(parsed.ttml) ? parsed.ttml : writeTtml(lines),
    displayTtml: renderRaw ? parsed.ttml! : writeTtml(lines, 'en', { interpolateWords: synced }),
    lrc: parsed.lrc ?? writeLrc(lines),
    rawFormat,
    wordSynced: quality.wordLines > 0,
    synced,
    timingScore: quality.score,
    strongWordSync: quality.strong,
  };
}

/** The better-timed of two results: word/syllable coverage, then synced over plain. */
function betterTimed(a: LyricsResult | null, b: LyricsResult | null): LyricsResult | null {
  if (!a) return b;
  if (!b) return a;
  const score = (r: LyricsResult) => (r.timingScore ?? lyricsTimingQuality(r.lines).score) + (r.synced ? 1 : 0);
  return score(b) > score(a) ? b : a;
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  return Promise.race([promise, new Promise<null>((resolve) => setTimeout(() => resolve(null), ms))]);
}

/**
 * Another device's lookup of the same track (wavr Connect's phone): a
 * result or null for "none anywhere", or undefined when there was nobody to
 * ask or no answer in time, which leaves the lookup to this computer.
 */
export type PeerLyrics = (track: LyricsTrack) => Promise<LyricsResult | null | undefined>;
let peerLyrics: PeerLyrics | null = null;

export function setPeerLyrics(peer: PeerLyrics | null) {
  peerLyrics = peer;
}

/** A result built from lines another device already found and cleaned up. */
export function sharedResult(source: LyricsSourceId, label: string, lines: LyricLine[]): LyricsResult {
  const quality = lyricsTimingQuality(lines);
  const synced = lines.some((l) => l.timeMs > 0 || l.words.length);
  return {
    source,
    label,
    lines,
    ttml: writeTtml(lines),
    displayTtml: writeTtml(lines, 'en', { interpolateWords: synced }),
    wordSynced: quality.wordLines > 0,
    synced,
    timingScore: quality.score,
    strongWordSync: quality.strong,
  };
}

export interface LookupOptions {
  /** Ask this one provider only: the panel's provider picker. */
  only?: LyricsSourceId;
  /** Skip saved local sidecar lyrics (used when downloading fresh lyrics). */
  ignoreLocal?: boolean;
  onSource?: (source: LyricsSourceId, state: SourceState) => void;
}

async function lookupSavedLocalLyrics(videoId: string, savedPath: string | null): Promise<LyricsResult | null> {
  if (!videoId || !savedPath || !desktop?.downloads?.readLyrics) return null;
  const saved = await desktop.downloads.readLyrics(savedPath).catch(() => null);
  if (!saved) return null;
  const parsed = parseSavedLyrics(saved.ext, saved.content);
  return parsed?.lines.some((l) => l.text.trim()) && !isInstrumentalNotice(parsed.lines)
    ? toResult('local', parsed)
    : null;
}

export async function lookupLyrics(
  track: LyricsTrack,
  { only, ignoreLocal, onSource }: LookupOptions = {},
): Promise<LyricsResult | null> {
  const savedPath = !only && !ignoreLocal ? (useDownloads.getState().downloaded[track.videoId] ?? null) : null;
  const sequence = only ? [only] : enabledSources();
  if (!sequence.length && !savedPath) return null;
  const { preferSyllables } = useLyricsSettings.getState();
  // preferSyllables picks a different winner from the same answers, so it is part of the key.
  const key = `${track.videoId}|${track.durationMs}|${track.title}|${track.artist}|${only ?? ''}|${savedPath ?? ''}|${sequence.join(',')}|${preferSyllables}`;
  const cached = cache.get(key);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.result;

  // A saved sidecar with real word timing is the answer. A line-timed (or
  // plain) sidecar is only a fallback: it used to win outright, so a
  // downloaded song never got word-by-word lyrics even when a provider had
  // them. Same for the phone's answer below.
  let fallback = await lookupSavedLocalLyrics(track.videoId, savedPath);
  if (fallback && (fallback.strongWordSync || !preferSyllables || !sequence.length)) {
    cache.set(key, { at: Date.now(), result: fallback });
    return fallback;
  }
  // One device asks the lyrics servers, not two: a connected phone answers
  // from its own lookup. A provider picked by hand is still asked from here.
  if (!only && peerLyrics) {
    const shared = await peerLyrics(track).catch(() => undefined);
    if (shared !== undefined) {
      if (shared && shared.source !== 'local') onSource?.(shared.source, 'found');
      if (!shared || shared.strongWordSync || !preferSyllables || !sequence.length) {
        const result = betterTimed(fallback, shared);
        cache.set(key, { at: Date.now(), result });
        return result;
      }
      fallback = betterTimed(fallback, shared);
    }
  }
  if (!sequence.length) {
    cache.set(key, { at: Date.now(), result: fallback });
    return fallback;
  }

  const query: providers.LyricsQuery = {
    videoId: track.videoId,
    title: forLyricsSearch(track.title),
    artist: artistForLyricsSearch(track.artist),
    durationMs: track.durationMs,
    album: track.album,
    isrc: isrcs.get(track.videoId) ?? null,
  };
  let hit: providers.BiniHit | null = null;
  if (!query.isrc && sequence.includes('bini')) {
    hit = await withTimeout(providers.biniIdentify(query).catch(() => null), IDENTIFY_TIMEOUT_MS);
    if (hit?.isrc) {
      remember(track.videoId, hit.isrc);
      query.isrc = hit.isrc;
    }
  }

  const documents = new Map<string, Promise<string | null>>();
  const get: providers.SharedGet = (url) => {
    let pending = documents.get(url);
    if (!pending) {
      pending = lyricsGet(url);
      documents.set(url, pending);
    }
    return pending;
  };

  const fetchFrom = (source: LyricsSourceId): Promise<Parsed | null> => {
    switch (source) {
      case 'lrc-red':
        return providers.lrcRed(query, get);
      case 'bini':
        return providers.bini(query, get, hit).then((found) => {
          remember(track.videoId, found?.isrc);
          return found;
        });
      case 'better-lyrics':
        return providers.betterLyrics(query);
      case 'better-lyrics-portato':
        return providers.betterLyricsPortato(query);
      case 'lyrics-plus':
        return providers.lyricsPlus(query);
      case 'unison':
        return providers.unison(query);
      case 'youtube-captions':
        return providers.youtubeCaptions(query);
      case 'youtube-music':
        return providers.youtubeMusicLyrics(query);
      case 'kugou':
        return providers.kugou(query);
      case 'lrclib':
        return providers.lrclib(query);
      case 'genius':
        return providers.genius(query);
    }
  };

  const run = (source: LyricsSourceId) => {
    onSource?.(source, 'pending');
    return fetchFrom(source)
      .catch(() => null)
      .then((parsed) => {
        // An instrumental's notice is no lyrics, from whichever source relays it (QQ through Portato, KuGou).
        const result = parsed?.lines.some((l) => l.text.trim()) && !isInstrumentalNotice(parsed.lines) ? toResult(source, parsed) : null;
        onSource?.(source, result ? 'found' : 'missing');
        return result;
      });
  };

  // Genius starts lazily: only if it's reached.
  const racing = sequence.map((source) => ({ source, job: source === 'genius' ? null : run(source) }));
  let bestWord: LyricsResult | null = null;
  let lineSynced: LyricsResult | null = null;
  let plain: LyricsResult | null = null;
  let winner: LyricsResult | null = null;
  for (const entry of racing) {
    // Genius is plain text: no use once anything timed (or plain) is in hand.
    if (entry.source === 'genius' && (bestWord || lineSynced || plain)) continue;
    const found = await (entry.job ?? run(entry.source));
    if (!found) continue;
    if (found.strongWordSync) {
      // Real word/syllable timing on most lines: take it, don't wait for
      // lower-priority sources to maybe match it.
      winner = found;
      break;
    }
    if (found.synced && !preferSyllables) {
      winner = found;
      break;
    }
    if (found.wordSynced) {
      // Some real word timing, but sparse: keep the best-scoring one and
      // keep looking — a later source may time every word.
      bestWord = betterTimed(bestWord, found);
    } else if (found.synced) lineSynced ??= found;
    else plain ??= found;
  }
  winner ??= bestWord ?? lineSynced ?? plain;
  // The saved sidecar / phone answer only loses to something better timed.
  winner = betterTimed(fallback, winner);
  cache.set(key, { at: Date.now(), result: winner });
  return winner;
}
