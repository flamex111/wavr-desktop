/**
 * Recent searches, newest first, in localStorage: they survive app updates
 * (the phone's search history rule) and never leave the device. Recording a
 * query that is already there moves it back to the top instead of
 * duplicating it.
 */

const KEY = 'wavr:recent-searches';
const MAX = 12;
const EVENT = 'wavr:recent-searches-changed';

export function loadRecentSearches(): string[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((q): q is string => typeof q === 'string' && q.trim().length > 0).slice(0, MAX);
  } catch {
    return [];
  }
}

function save(queries: string[]): string[] {
  try {
    localStorage.setItem(KEY, JSON.stringify(queries));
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
