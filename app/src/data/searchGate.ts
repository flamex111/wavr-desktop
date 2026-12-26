/**
 * The Spotishit typing gate (credit to Spotishit by obeliskbots, with
 * permission; mechanism reimplemented, as on the phone): NO debounce.
 * Every keystroke asks at once, at most two requests fly together, and
 * the pending slot holds only the latest text — a fast typist never
 * queues a letter at a time, and a slow answer for an old prefix never
 * blocks the current one. A superseded pending request rejects with
 * SupersededSearchError instead of resolving empty, so it never paints
 * or caches a false "no results" for a prefix the listener may return to.
 */
export class SupersededSearchError extends Error {
  constructor() {
    super('superseded by a newer search');
    this.name = 'SupersededSearchError';
  }
}

export function isSupersededSearchError(error: unknown): boolean {
  return error instanceof SupersededSearchError;
}

export interface SearchGate {
  run<T>(key: string, task: () => Promise<T>): Promise<T>;
}

export function makeSearchGate(maxInFlight = 2): SearchGate {
  let flying = 0;
  let pending: { key: string; start: () => void; supersede: () => void } | null = null;
  const pump = () => {
    if (flying >= maxInFlight || !pending) return;
    const next = pending;
    pending = null;
    next.start();
  };
  return {
    run<T>(key: string, task: () => Promise<T>): Promise<T> {
      return new Promise<T>((resolve, reject) => {
        const start = () => {
          flying++;
          task().then(resolve, reject).finally(() => {
            flying--;
            pump();
          });
        };
        if (flying < maxInFlight) {
          start();
          return;
        }
        pending?.supersede();
        pending = { key, start, supersede: () => reject(new SupersededSearchError()) };
      });
    },
  };
}

/** Typing search against Spotify's light searchSuggestions operation. */
export const spotifyTypeaheadGate = makeSearchGate(2);
/** YouTube Music text completions (the light suggestions endpoint). */
export const ytSuggestionsGate = makeSearchGate(2);
/** Full YouTube Music search while typing (heavier; same discipline). */
export const ytSearchGate = makeSearchGate(2);
