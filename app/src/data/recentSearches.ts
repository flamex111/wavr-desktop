/**
 * Recent searches, newest first, in localStorage: they survive app updates
 * (the phone's search history rule) and never leave the device. Recording a
 * query that is already there moves it back to the top instead of
 * duplicating it.
 */

const KEY = 'wavr:recent-searches';
// Mirror copy in its own key (the phone's SearchHistory rule): if the
// main copy ever comes back empty/corrupt while the mirror holds
// entries, the mirror is restored instead of showing empty history.
// Clearing from the UI clears both, so an explicit clear sticks.
const MIRROR_KEY = 'wavr:recent-searches:mirror';
const MAX = 20;
const EVENT = 'wavr:recent-searches-changed';

function decode(raw: string | null): string[] {
  try {
    const parsed: unknown = JSON.parse(raw ?? '[]');
    if (!Array.isArray(parsed)) return [];
    // Tolerant per entry: one unreadable row costs that row, never the
    // history; a future shape ({query} objects) still reads.
    return parsed
      .map((entry) =>
        typeof entry === 'string'
          ? entry
          : entry && typeof entry === 'object'
            ? String((entry as { query?: unknown; text?: unknown }).query ?? (entry as { text?: unknown }).text ?? '')
            : '',
      )
      .filter((q) => q.trim().length > 0)
      .slice(0, MAX);
  } catch {
    return [];
  }
}

export function loadRecentSearches(): string[] {
  const main = decode(localStorage.getItem(KEY));
  if (main.length) return main;
  const mirror = decode(localStorage.getItem(MIRROR_KEY));
  if (mirror.length) {
    try {
      localStorage.setItem(KEY, JSON.stringify(mirror));
    } catch {
      // Restoring is best-effort; the mirror itself still answers.
    }
  }
  return mirror;
}

function save(queries: string[]): string[] {
  try {
    localStorage.setItem(KEY, JSON.stringify(queries));
    localStorage.setItem(MIRROR_KEY, JSON.stringify(queries));
  } catch {
    // Storage full or blocked: history is a nicety, never an error.
  }
  window.dispatchEvent(new Event(EVENT));
  return queries;
}

export function recordRecentSearch(query: string): string[] {
  const trimmed = query.trim().replace(/\s+/g, ' ');
  if (trimmed.length < 2) return loadRecentSearches();
  const rest = loadRecentSearches().filter((q) => q.toLowerCase() !== trimmed.toLowerCase());
  return save([trimmed, ...rest].slice(0, MAX));
}

export function removeRecentSearch(query: string): string[] {
  return save(loadRecentSearches().filter((q) => q.toLowerCase() !== query.trim().toLowerCase()));
}

export function clearRecentSearches(): string[] {
  return save([]);
}

/** Fires after any change above (and on cross-window storage writes). */
export function subscribeRecentSearches(listener: () => void): () => void {
  window.addEventListener(EVENT, listener);
  window.addEventListener('storage', listener);
  return () => {
    window.removeEventListener(EVENT, listener);
    window.removeEventListener('storage', listener);
  };
}
