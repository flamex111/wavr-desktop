/**
 * Client-side re-ranking for search results (the phone's rule): the official
 * song by its artist comes first, above sped-up / slowed / karaoke / cover
 * twins, without the listener having to type the artist's name. The server
 * order is kept as the tiebreak, so results the query says nothing about
 * stay where Spotify / YouTube Music put them. A variant the listener
 * actually asked for ("starboy slowed") is never penalised.
 */

export interface RankableText {
  title: string;
  artist?: string | null;
  /** Album, subtitle, channel — anything else that can betray a twin. */
  extra?: string | null;
}

function normalize(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    // Unicode letters survive: [^a-z0-9] erased Devanagari titles,
    // so a Hindi query ranked nothing and server order (twins first)
    // stood.
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

/** Variant markers and how far they sink a result the query didn't ask for. */
const VARIANTS: { pattern: RegExp; penalty: number }[] = [
  { pattern: /\b(sped up|speed up|spedup|nightcore)\b/, penalty: 70 },
  { pattern: /\b(slowed|reverb|8d audio|bass boosted|phonk)\b/, penalty: 70 },
  { pattern: /\bkaraoke\b/, penalty: 80 },
  { pattern: /\b(instrumental|backing track|minus one)\b/, penalty: 55 },
  { pattern: /\b(cover|tribute|originally performed|in the style of|made famous by)\b/, penalty: 60 },
  { pattern: /\b(lo ?fi|mashup|ringtone|chipmunk)\b/, penalty: 45 },
  { pattern: /\bremix\b/, penalty: 25 },
  { pattern: /\b(live|acoustic|unplugged)\b/, penalty: 18 },
];

function score(text: RankableText, query: string, tokens: string[]): number {
  const title = normalize(text.title);
  const artist = normalize(text.artist ?? '');
  const extra = normalize(text.extra ?? '');
  const haystack = `${title} ${artist} ${extra}`;
  let points = 0;

  // The song itself: exact title, then a title that starts with the query,
  // then every query word in the title. An artist named in the query counts
  // for the official row and against nobody else.
  if (title === query) points += 120;
  else if (title.startsWith(`${query} `)) points += 80;
  else if (title.includes(query)) points += 55;
  const inTitle = tokens.filter((t) => title.split(' ').includes(t)).length;
  points += (inTitle / tokens.length) * 40;
  const inArtist = tokens.filter((t) => artist.split(' ').includes(t)).length;
  points += (inArtist / tokens.length) * 35;
  if (artist && query.includes(artist)) points += 30;
  // Every artist word named in the query (any order) is the official row.
  if (artist && artist.split(' ').every((word) => tokens.includes(word))) points += 30;

  // Twins sink — unless the listener asked for that variant by name.
  for (const { pattern, penalty } of VARIANTS) {
    if (pattern.test(haystack) && !pattern.test(query)) points -= penalty;
  }
  return points;
}

/** [items] re-ordered for [query]; a blank query leaves the order alone. */
export function rankSearchResults<T>(items: readonly T[], query: string, text: (item: T) => RankableText): T[] {
  const normalized = normalize(query);
  if (!normalized || items.length < 2) return [...items];
  const tokens = normalized.split(' ');
  return items
    .map((item, index) => ({ item, index, points: score(text(item), normalized, tokens) }))
    .sort((a, b) => b.points - a.points || a.index - b.index)
    .map(({ item }) => item);
}

/**
 * A busy / rate-limited answer (Spotify's 429, a host "busy", a 503): the
 * kind worth waiting out quietly instead of showing the listener raw.
 */
export function isBusySearchError(error: unknown): boolean {
  const status = (error as { status?: unknown; statusCode?: unknown } | null)?.status
    ?? (error as { statusCode?: unknown } | null)?.statusCode;
  if (status === 429 || status === 503) return true;
  const message = error instanceof Error ? error.message : String(error ?? '');
  return /\b(429|503)\b|busy|rate.?limit|too many requests|temporarily unavailable|overloaded|try again later/i.test(message);
}
