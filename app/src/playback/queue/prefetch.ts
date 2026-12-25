import type { QueueEntry } from './timeline';

/** Grace period after a track starts or the queue changes before pre-fetching the next track. */
export const PREFETCH_GRACE_MS = 400;

/** How many upcoming queue tracks are resolved ahead while the current one plays. */
export const PREFETCH_AHEAD = 5;

/** The next [PREFETCH_AHEAD] queue entries after [index], wrapping only on repeat-all. */
export function pickUpcomingEntries(queue: QueueEntry[], index: number, repeat: string): QueueEntry[] {
  const out: QueueEntry[] = [];
  for (let step = 1; step <= PREFETCH_AHEAD && queue.length > 1; step++) {
    let at = index + step;
    if (at >= queue.length) {
      if (repeat !== 'all') break;
      at %= queue.length;
      if (at === index) break;
    }
    const entry = queue[at];
    if (entry && !out.includes(entry)) out.push(entry);
  }
  return out;
}

export type NextPrefetchPlan = { kind: 'repeat-one' } | { kind: 'index'; queue: QueueEntry[]; index: number } | null;

export interface NextPrefetchTarget {
  queue: QueueEntry[];
  index: number;
  entry: QueueEntry;
}

/**
 * Returns the next upcoming queue entry to pre-buffer on the spare deck while
 * the current track plays, or `null` when pre-fetching should stay idle.
 */
export function pickNextPrefetchEntry({
  status,
  automix,
  inParty,
  stopAfterTrack,
  fadeActive,
  mixing,
  nextPlan,
}: {
  status: string;
  automix: boolean;
  inParty: boolean;
  stopAfterTrack: boolean;
  fadeActive: boolean;
  mixing: boolean;
  nextPlan: NextPrefetchPlan;
}): NextPrefetchTarget | null {
  if (status !== 'playing') return null;
  if (stopAfterTrack || fadeActive || mixing) return null;
  // AutoMix already preloads the next track on the back deck for its own blend.
  if (automix && !inParty) return null;
  if (!nextPlan || nextPlan.kind !== 'index') return null;
  const entry = nextPlan.queue[nextPlan.index];
  if (!entry) return null;
  return { queue: nextPlan.queue, index: nextPlan.index, entry };
}
