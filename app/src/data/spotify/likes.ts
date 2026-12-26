import { useSyncExternalStore } from 'react';
import { getBridge } from '@/extension/bridge';

/**
 * Optimistic Spotify Liked Songs store synced to the linked Spotify account
 * via Spotishit's `addToLibrary` / `removeFromLibrary` / `areEntitiesInLibrary`.
 * Keeps hearts consistent across PlayerBar, TrackList, and FullScreenPlayer
 * even when YouTube Music is signed out.
 */
const likedSet = new Set<string>();
const listeners = new Set<() => void>();
let seeded = false;
let seeding: Promise<void> | null = null;
const checking = new Set<string>();
let version = 0;

function emit() {
  version++;
  listeners.forEach((fn) => fn());
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function cleanId(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const id = raw.replace(/^sp:/, '').replace(/^spotify:track:/, '').trim();
  return id || null;
}

export function seedSpotifyLikesOnce(): void {
  if (seeded || seeding) return;
  const bridge = getBridge();
  if (!bridge) return;
  seeding = (async () => {
    try {
      const page = await bridge.call('spotify.tracks', { playlistId: 'liked', offset: 0 }, { timeoutMs: 20_000 });
      for (const track of page.items ?? []) {
        const id = cleanId(track.id);
        if (id) likedSet.add(id);
      }
      seeded = true;
      emit();
    } catch {
      // Signed out or transient error; retry later on next check.
    } finally {
      seeding = null;
    }
  })();
}

export function checkSpotifyLiked(rawId: string | null | undefined): void {
  const id = cleanId(rawId);
  if (!id || likedSet.has(id) || checking.has(id)) return;
  const bridge = getBridge();
  if (!bridge) return;
  checking.add(id);
  void bridge
    .call('spotify.areLiked', { trackIds: [id] }, { timeoutMs: 12_000 })
    .then((map) => {
      if (map[id]) {
        likedSet.add(id);
        emit();
      }
    })
    .catch(() => {})
    .finally(() => {
      checking.delete(id);
    });
}

export function useSpotifyLiked(rawId: string | null | undefined): boolean {
  const id = cleanId(rawId);
  useSyncExternalStore(subscribe, () => version);
  return id ? likedSet.has(id) : false;
}

export async function toggleSpotifyLiked(rawId: string | null | undefined, liked: boolean): Promise<boolean> {
  const id = cleanId(rawId);
  if (!id) return false;
  const bridge = getBridge();
  if (!bridge) return false;
  const was = likedSet.has(id);
  if (liked) likedSet.add(id);
  else likedSet.delete(id);
  emit();
  try {
    await bridge.call('spotify.setLiked', { trackId: id, liked }, { timeoutMs: 15_000 });
    return true;
  } catch {
    // Roll back on failure so the heart stays honest.
    if (was) likedSet.add(id);
    else likedSet.delete(id);
    emit();
    return false;
  }
}
