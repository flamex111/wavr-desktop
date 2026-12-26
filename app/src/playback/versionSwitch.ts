import { create } from 'zustand';
import { fetchArtistVideos, fetchWatchNext, findArtistPageId, searchSongs, searchVideos } from '@/data/music/api';
import type { Track } from '@/data/music/types';
import { normalize, parseTitle, primaryArtist, queries, ranked, searchableTitle, sharesArtist } from '@/data/match/trackMatcher';
import { ytAuthSnapshot } from '@/extension/useYtAuth';
import { MUSIC_VIDEO_TYPE_ATV as ATV, musicVideoTypeFromRaw } from '@/data/music/videoType';
import { trackLog } from './trackLog';

/**
 * Convert to Audio / Convert to Video (the phone's version switch): the
 * playing track swapped for its other cut, the catalogue song for its music
 * video or back, landing on the same moment.
 *
 * YouTube Music pairs the two itself, in the watch queue its own Song/Video
 * switch reads (YtMusicRepository.officialVersion), and says how they line up:
 * a `segmentMap` of the stretches both cuts share. That pairing is asked first
 * because it is an answer, not a guess. Only when it offers none (signed out,
 * or a video that isn't official) is the other cut searched for, and then the
 * switch keeps the same position, as the phone does without its measured
 * alignment.
 */

// ── YouTube's time map (VersionTimeMap.kt) ──────────────────────────────────────────────

export interface Segment {
  fromStartMs: number;
  toStartMs: number;
  durationMs: number;
}

export class VersionTimeMap {
  readonly segments: Segment[];

  constructor(segments: Segment[]) {
    if (!segments.length) throw new Error('a time map needs at least one segment');
    this.segments = [...segments].sort((a, b) => a.fromStartMs - b.fromStartMs);
  }

  /**
   * Where [positionMs] in the playing cut falls in the other one. Exact inside
   * a shared stretch; outside one (a video's spoken intro, a skit between
   * verses) there is no matching moment, so it lands where the music picks up
   * again, and past the last stretch at its end.
   */
  map(positionMs: number): number {
    for (const s of this.segments) {
      if (positionMs < s.fromStartMs) return s.toStartMs;
      const into = positionMs - s.fromStartMs;
      if (into < s.durationMs) return s.toStartMs + into;
    }
    const last = this.segments[this.segments.length - 1]!;
    return last.toStartMs + last.durationMs;
  }

  /** The same pairing read from the other side. */
  inverted(): VersionTimeMap {
    return new VersionTimeMap(this.segments.map((s) => ({ fromStartMs: s.toStartMs, toStartMs: s.fromStartMs, durationMs: s.durationMs })));
  }
}

// ── Reading the watch queue ──────────────────────────────────────────────────────────────

type Raw = Record<string, unknown>;

function collect(root: unknown, key: string, out: Raw[] = []): Raw[] {
  if (Array.isArray(root)) root.forEach((v) => collect(v, key, out));
  else if (root && typeof root === 'object') {
    for (const [k, v] of Object.entries(root as Raw)) {
      if (k === key && v && typeof v === 'object') out.push(v as Raw);
      collect(v, key, out);
    }
  }
  return out;
}

const obj = (v: unknown): Raw | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Raw) : null);
const runs = (v: unknown): string =>
  ((obj(v)?.runs as Raw[] | undefined) ?? []).map((r) => String(r.text ?? '')).join('') || String(obj(v)?.simpleText ?? '');

/** The row's music-video type: ATV for the song, OMV or UGC for a video; null when YouTube left it out. */
function videoType(row: Raw): string | null {
  return musicVideoTypeFromRaw(row.navigationEndpoint);
}

function secondsOf(text: string): number | null {
  const parts = text.split(':').map(Number);
  if (!parts.length || parts.some((n) => !Number.isFinite(n))) return null;
  return parts.reduce((total, n) => total * 60 + n, 0);
}

/** A watch-queue row as a track (InnertubeParser.panelSong). */
function rowTrack(row: Raw): Track | null {
  const videoId = typeof row.videoId === 'string' ? row.videoId : null;
  const title = runs(row.title);
  if (!videoId || !title) return null;
  // The byline is "Artist • Album • Year" for a song, "Artist • 417M views • 2.4M likes" for a video.
  const bylineRuns = (obj(row.longBylineText)?.runs as Raw[] | undefined) ?? [];
  const before = bylineRuns.slice(0, Math.max(0, bylineRuns.findIndex((r) => String(r.text).includes('•')))) as Raw[];
  const credits = (before.length ? before : bylineRuns.slice(0, 1)).filter((r) => !/^\s*[&,]\s*$/.test(String(r.text)));
  const artists = credits.map((r) => ({
    name: String(r.text).trim(),
    id: (obj(obj(r.navigationEndpoint)?.browseEndpoint)?.browseId as string | undefined) ?? null,
  }));
  const albumRun = bylineRuns.find((r) => String(obj(obj(r.navigationEndpoint)?.browseEndpoint)?.browseId ?? '').startsWith('MPRE'));
  const thumbs = ((obj(row.thumbnail)?.thumbnails as Raw[] | undefined) ?? []).sort((a, b) => Number(b.width ?? 0) - Number(a.width ?? 0));
  return {
    videoId,
    title,
    artists: artists.filter((a) => a.name),
    album: albumRun ? { name: String(albumRun.text), id: String(obj(obj(albumRun.navigationEndpoint)?.browseEndpoint)?.browseId) } : null,
    durationSec: secondsOf(runs(row.lengthText)),
    explicit: JSON.stringify(row.badges ?? '').includes('EXPLICIT'),
    thumbnail: typeof thumbs[0]?.url === 'string' ? thumbs[0].url : null,
    index: null,
    plays: null,
  };
}

/** A counterpart's `segmentMap`; int64s arrive as strings, so both forms are read (timeMapOf). */
function timeMapOf(counterpart: Raw): VersionTimeMap | null {
  const segments = ((obj(counterpart.segmentMap)?.segment as Raw[] | undefined) ?? []).flatMap((s) => {
    const from = Number(s.primaryVideoStartTimeMilliseconds);
    const to = Number(s.counterpartVideoStartTimeMilliseconds);
    const length = Number(s.durationMilliseconds);
    return Number.isFinite(from) && Number.isFinite(to) && length > 0 ? [{ fromStartMs: from, toStartMs: to, durationMs: length }] : [];
  });
  return segments.length ? new VersionTimeMap(segments) : null;
}

export interface VersionInfo {
  /** Whether the track asked about is a music video (else the catalogue song). */
  isVideo: boolean;
  /** The asked-about track as YouTube's own row has it: its credits, when the queue's row had none. */
  self: Track | null;
  /** YouTube's own other cut, with its time map from the asked-about side; null when it pairs none. */
  official: { track: Track; map: VersionTimeMap | null } | null;
}

/**
 * What YouTube Music says about [videoId]: song or video, and its paired cut
 * (InnertubeParser.parseVersionPair). The pair may come back either way round,
 * the asked-about track as the primary or as the counterpart.
 */
export function parseVersions(root: unknown, videoId: string): VersionInfo | null {
  for (const wrapper of collect(root, 'playlistPanelVideoWrapperRenderer')) {
    const primary = obj(obj(wrapper.primaryRenderer)?.playlistPanelVideoRenderer);
    const counterparts = ((wrapper.counterpart as Raw[] | undefined) ?? []).filter(obj);
    const renderer = (c: Raw) => obj(obj(c.counterpartRenderer)?.playlistPanelVideoRenderer);
    if (!primary) continue;
    if (primary.videoId === videoId) {
      const match = counterparts.find((c) => renderer(c));
      const other = match && renderer(match);
      const track = other && rowTrack(other);
      if (!match || !track) continue;
      return { isVideo: isVideoRow(primary, other!), self: rowTrack(primary), official: { track, map: timeMapOf(match) } };
    }
    const asCounterpart = counterparts.find((c) => renderer(c)?.videoId === videoId);
    if (!asCounterpart) continue;
    const self = renderer(asCounterpart)!;
    const track = rowTrack(primary);
    if (!track) continue;
    return { isVideo: isVideoRow(self, primary), self: rowTrack(self), official: { track, map: timeMapOf(asCounterpart)?.inverted() ?? null } };
  }
  // No pair: the track's own row still says what it is.
  const own = collect(root, 'playlistPanelVideoRenderer').find((row) => row.videoId === videoId);
  if (!own) return null;
  const type = videoType(own);
  return { isVideo: type ? type !== ATV : !rowTrack(own)?.album, self: rowTrack(own), official: null };
}

/** Which of a pair is the video: by type, or, where YouTube left the types out, by the other half's. */
function isVideoRow(self: Raw, other: Raw): boolean {
  const mine = videoType(self);
  if (mine) return mine !== ATV;
  const theirs = videoType(other);
  return theirs ? theirs === ATV : !rowTrack(self)?.album;
}

// ── Asking, with memory ───────────────────────────────────────────────────────────────

const known = new Map<string, VersionInfo>();

/** Remembers [a]'s other cut as [b] both ways, so switching back lands on the row it came from. */
function rememberPair(a: Track, aIsVideo: boolean, b: Track, map: VersionTimeMap | null) {
  known.set(a.videoId, { isVideo: aIsVideo, self: a, official: { track: b, map } });
  known.set(b.videoId, { isVideo: !aIsVideo, self: b, official: { track: a, map: map?.inverted() ?? null } });
}

/** Song or video, and YouTube's own other cut if it pairs one. Throws when the watch queue can't be read. */
export async function versionsOf(track: Track): Promise<VersionInfo> {
  const held = known.get(track.videoId);
  if (held) return held;
  // A non-YouTube id (a Spotify row that never matched) has no watch queue:
  // its shape is what the row says, and the search fallback finds the cut.
  if (!/^[A-Za-z0-9_-]{11}$/.test(track.videoId)) {
    return { isVideo: track.video ?? false, self: null, official: null };
  }
  let root: unknown;
  try {
    root = await fetchWatchNext(track.videoId, ytAuthSnapshot().signedIn);
  } catch (error) {
    // The watch queue failing is not "no other version": report the row's
    // own shape and let the search fallback in otherVersionOf decide.
    trackLog.w(`versions: watch queue failed (${error instanceof Error ? error.message : String(error)}); searching instead`, track.videoId);
    return { isVideo: track.video ?? !track.album, self: null, official: null };
  }
  const info = parseVersions(root, track.videoId) ?? { isVideo: track.video ?? !track.album, self: null, official: null };
  // Only a real pair is remembered. Caching "no pair" settled convert as
  // broken for the session after one signed-out/transient answer.
  if (info.official) rememberPair(track, info.isVideo, info.official.track, info.official.map);
  trackLog.d(
    `versions: ${info.isVideo ? 'video' : 'song'}; ${info.official ? `YouTube pairs ${info.official.track.videoId} (${info.official.map?.segments.length ?? 0} segments)` : 'no official pair'}`,
    track.videoId,
  );
  return info;
}

const artistLine = (track: Track) => track.artists.map((a) => a.name).join(', ');

// ── Search fallback for the official video ─────────────────────────────────────
// The strict matcher rejects the label-channel upload that IS the official
// video ("52 Bars" by the artist, uploaded by the record label): the credited
// artist disagrees, and with the runtime deliberately not held against a
// video there is no credit override, so every candidate scored null and
// Convert to Video always said "no video version". A video candidate is
// therefore also accepted when its title is the same song and it names the
// artist or calls itself the official (music) video — never a wrong take
// (3D/8D/lyrics/karaoke/cover/remix/slowed/visualizer/official audio).
const WRONG_TAKE =
  /\b(3d|8d|lyrics?|lyrical|karaoke|cover|remix|slowed|reverb|sped(?:\s*up)?|nightcore|instrumental|visualizer|official\s+audio|audio\s+only)\b/i;
// Third-party re-upload channels (lyrics/status/cover farms): never the
// official video, however the title is dressed up. Mobile rule (BitChord
// pairing first): official video, else official lyric video, else nothing.
const THIRD_PARTY_CHANNEL =
  /\b(lyrics?|lyrical|karaoke|cover|status|whatsapp|nightcore|slowed|reverb|bass\s*boosted|fan\s*made|unofficial)\b/i;
const OFFICIAL_LYRIC_VIDEO = /\bofficial\b[^)]*\blyrics?\s+video\b/;

/** Phone bareShelfIdentity: a bare shelf row (no credit evidence of its own)
 * needs known runtime drift <=90s AND every credited artist named in its
 * title, or the album/film named. Stops same-title wrong twins (Tere Liye). */
export function bareShelfIdentity(candidate: Track, track: Track, artist: string): boolean {
  if (!track.durationSec || !candidate.durationSec) return false;
  if (Math.abs(candidate.durationSec - track.durationSec) > 90) return false;
  const title = normalize(candidate.title);
  const names = artist.split(/\s*(?:,|&|\bfeat\.?\b|\bft\.?\b)\s*/i).map((n) => normalize(n).trim()).filter(Boolean);
  if (names.length && names.every((n) => title.includes(n))) return true;
  return Boolean(track.album?.name && title.includes(normalize(track.album.name)));
}

export function officialVideoOf(found: Track[], track: Track, artist: string, fromArtistShelf = false): Track | null {
  const wantedCore = parseTitle(track.title, artist).core;
  const wantedVersions = parseTitle(track.title, artist).versions;
  const primary = primaryArtist(artist);
  const scored: { t: Track; rank: number; at: number }[] = [];
  found.forEach((t, at) => {
    if (!t.videoId || t.videoId === track.videoId) return;
    const title = normalize(t.title);
    if (THIRD_PARTY_CHANNEL.test(artistLine(t))) return;
    // A wrong take is only wrong when the song itself is not that take.
    // Sole exception: the OFFICIAL lyric video, when credited to the artist.
    const officialLyric = OFFICIAL_LYRIC_VIDEO.test(title) && sharesArtist(artist, artistLine(t));
    if (WRONG_TAKE.test(t.title) && !WRONG_TAKE.test(track.title) && !officialLyric) return;
    const got = parseTitle(t.title, artistLine(t) || artist);
    const sameSong =
      got.core === wantedCore ||
      (wantedCore.length > 3 && (got.core.includes(wantedCore) || wantedCore.includes(got.core)));
    if (!sameSong) return;
    // Version markers (live/remix/…) must still agree, as in the strict matcher.
    if (got.versions.size !== wantedVersions.size || [...got.versions].some((v) => !wantedVersions.has(v))) return;
    // A compilation/loop many minutes longer than the song is not its video.
    if (track.durationSec && t.durationSec && Math.abs(t.durationSec - track.durationSec) > 120) return;
    // Identity gate: no credit evidence of its own = bare row.
    const credited = sharesArtist(artist, artistLine(t));
    const ownChannel = t.artists.some((a) => a.id && track.artists.some((w) => w.id === a.id));
    const bare = !credited && !ownChannel;
    const official = /\bofficial\b[^)]*\b(music\s+)?video\b/.test(title) || officialLyric;
    const namesArtist = primary.length > 2 && title.includes(primary);
    const sameAlbum = Boolean(track.album?.name && t.album?.name && normalize(t.album.name) === normalize(track.album.name));
    if (fromArtistShelf && bare && !bareShelfIdentity(t, track, artist)) return;
    if (!fromArtistShelf && bare && !bareShelfIdentity(t, track, artist)) {
      const closeDuration =
        Boolean(track.durationSec && t.durationSec && Math.abs(t.durationSec - track.durationSec) <= 45);
      // Label / VEVO uploads often omit the artist in the channel credit: accept
      // an explicit "official (music) video" match when title is the same song
      // and runtime is close (or primary artist appears in the title).
      if (!(official && (closeDuration || namesArtist))) return;
    }
    const shelfEvidence = fromArtistShelf && bareShelfIdentity(t, track, artist);
    if (!ownChannel && !shelfEvidence && !(credited && official) && !(official && namesArtist) && !(credited && sameAlbum) && !official) return;
    scored.push({
      t,
      rank:
        (ownChannel ? 8 : 0) +
        (shelfEvidence ? 6 : 0) +
        (credited && official ? 4 : 0) +
        (official && namesArtist ? 2 : 0) +
        (official ? 1 : 0) +
        (sameAlbum ? 1 : 0) -
        (officialLyric ? 3 : 0),
      at,
    });
  });
  scored.sort((a, b) => b.rank - a.rank || a.at - b.at);
  return scored[0]?.t ?? null;
}

/**
 * The other cut of [track]: YouTube's pair, else the best search match
 * (resolveAudio / resolveVideo). Null when there is none. A searched pair has
 * no time map: the switch keeps the position.
 */
export async function otherVersionOf(track: Track): Promise<{ track: Track; isVideo: boolean; map: VersionTimeMap | null; lyricsOffsetSec: number } | null> {
  const info = await versionsOf(track);
  // The other cut carries its shape, so the queue and Up Next draw it as what it is.
  if (info.official) {
    const seg = info.official.map?.segments[0];
    return { track: { ...info.official.track, video: !info.isVideo }, isVideo: !info.isVideo, map: info.official.map,
      lyricsOffsetSec: seg ? (seg.toStartMs - seg.fromStartMs) / 1000 : 0 };
  }
  const wantVideo = !info.isVideo;
  // A queue row from a top-result card can carry no credits; YouTube's own row for it always does.
  const artist = artistLine(track) || (info.self ? artistLine(info.self) : '');
  // Video timing includes intros and outros the song doesn't have, so runtimes aren't held against each other.
  // With no artist known, the title search still runs but the runtime is
  // held against the playing cut, so a same-named song can't stand in.
  const target = {
    title: track.title,
    artist,
    durationSec: artist ? null : track.durationSec,
    isVideo: info.isVideo,
  };
  const title = searchableTitle(track.title, artist) || track.title;
  // Phone order: pairing, then the artist's own Videos list, then search.
  // Official video first; official lyrics video only as the ranked fallback
  // inside officialVideoOf; never a third-party/wrong twin.
  if (wantVideo && artist) {
    const ids = [...new Set(track.artists.map((a) => a.id).filter((id): id is string => Boolean(id)))].slice(0, 3);
    if (!ids.length) { const id = await findArtistPageId(primaryArtist(artist)).catch(() => null); if (id) ids.push(id); }
    for (const id of ids) {
      const shelf = await fetchArtistVideos(id).catch(() => [] as Track[]);
      const picked = officialVideoOf(shelf, track, artist, true);
      if (picked) {
        trackLog.d(`versions: artist Videos list -> '${picked.title}' (${picked.videoId})`, track.videoId);
        rememberPair(track, info.isVideo, picked, null);
        const diff = (picked.durationSec ?? 0) - (track.durationSec ?? 0);
        return { track: { ...picked, video: true }, isVideo: true, map: null,
          lyricsOffsetSec: diff >= 3 && diff <= 90 ? diff : 0 };
      }
    }
  }
  const searchQueries = [
    ...queries(target),
    // The catalogue query alone often shelves only the song; naming the
    // official video is what surfaces the label-channel upload.
    ...(wantVideo
      ? [
          artist ? `${title} ${primaryArtist(artist)} official video` : `${title} official video`,
          artist ? `${primaryArtist(artist)} ${title} official music video` : `${title} official music video`,
          `${title} official video`,
        ]
      : []),
  ].filter((q, i, all) => q.trim() && all.indexOf(q) === i);
  for (const query of searchQueries) {
    const found = await (wantVideo ? searchVideos(query) : searchSongs(query)).catch((error: unknown) => {
      trackLog.w(
        `versions: ${wantVideo ? 'video' : 'song'} search '${query}' failed (${error instanceof Error ? error.message : String(error)})`,
        track.videoId,
      );
      return [] as Track[];
    });
    const candidates = found
      .filter((t) => t.videoId && t.videoId !== track.videoId)
      .map((t) => ({ title: t.title, artist: artistLine(t), durationSec: t.durationSec, album: t.album?.name ?? null, track: t }));
    const best = ranked(candidates, target)[0];
    // Video: identity gate decides, ranked search alone never does.
    const picked = wantVideo ? officialVideoOf(found, track, artist) : (best?.track ?? null);
    if (picked) {
      trackLog.d(
        `versions: no official pair; '${track.title}' -> '${picked.title}' (${picked.videoId}) by search '${query}'`,
        track.videoId,
      );
      rememberPair(track, info.isVideo, picked, null);
      const diff = (picked.durationSec ?? 0) - (track.durationSec ?? 0);
      return { track: { ...picked, video: wantVideo }, isVideo: wantVideo, map: null,
        lyricsOffsetSec: wantVideo && diff >= 3 && diff <= 90 ? diff : 0 };
    }
    trackLog.d(`versions: search '${query}' gave ${found.length} ${wantVideo ? 'videos' : 'songs'}, none the other cut`, track.videoId);
  }
  trackLog.w(`versions: no ${wantVideo ? 'video' : 'song'} version of '${track.title}'`, track.videoId);
  return null;
}

// ── State the menu reads ─────────────────────────────────────────────────────────────

export const useVersionSwitch = create<{
  /** The track a switch is running for: its menu row says so and waits. */
  switching: string | null;
  /** Tracks with no other cut to switch to, found by trying. */
  missing: string[];
}>()(() => ({ switching: null, missing: [] }));

export function markMissing(videoId: string): void {
  const { missing } = useVersionSwitch.getState();
  if (!missing.includes(videoId)) useVersionSwitch.setState({ missing: [...missing, videoId].slice(-200) });
}

/** A fresh convert attempt clears the old verdict first. */
export function clearMissing(videoId: string): void {
  const { missing } = useVersionSwitch.getState();
  if (missing.includes(videoId)) useVersionSwitch.setState({ missing: missing.filter((id) => id !== videoId) });
}
