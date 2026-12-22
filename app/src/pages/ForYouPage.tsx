import { SiSpotify } from 'react-icons/si';
import { PageHeader } from '@/components/PageHeader';
import { Shelves, TrackShelf } from '@/components/music/ShelfView';
import { EmptyState, LoadError } from '@/components/music/States';
import { entryToItem, entryToTrack } from '@/data/spotify/catalogue';
import { useSpotifyHome, useSpotifyTrackRows } from '@/data/spotify/queries';
import type { SpotifyCatalogEntry } from '@wavr/shared/bridge';
import type { Shelf } from '@/data/music/types';
import { openSpotifySignIn, useSpotifyAuth } from '@/extension/useSpotifyAuth';
import { HomeSkeleton } from '@/skeletons/PageSkeletons';

/**
 * For You: recommendations from the listener's own Spotify history. The
 * Spotify home feed is personalised per account (recently played, made-for-you
 * mixes, because-you-listened shelves), so this page is that feed presented
 * as recommendations -- no YouTube login involved. It used to exist only as
 * the YouTube Music "Made for You" library section, which vanished from the
 * sidebar whenever the Spotify catalogue was on.
 */
function TrackRecommendations({ title, entries }: { title: string; entries: SpotifyCatalogEntry[] }) {
  const tracks = entries.map(entryToTrack).filter((t) => t !== null).slice(0, 12);
  const rows = useSpotifyTrackRows(`for-you:${title}`, tracks);
  const playable = rows.rows.filter((t) => !t.unavailable);
  if (!playable.length) return null;
  return <TrackShelf title={title} tracks={playable} source={{ title, type: 'home' }} />;
}

export default function ForYouPage() {
  const auth = useSpotifyAuth();
  const signedIn = auth.state === 'ready' && auth.auth.signedIn;
  const home = useSpotifyHome();

  if (!signedIn) {
    return (
      <div className="for-you-page">
        <PageHeader title="For You" />
        <section className="mx-(--body-gutter) mt-2 rounded-[18px] border border-(--wavr-glass-border) bg-(--wavr-glass-background) bg-[image:var(--wavr-glass-image)] [backdrop-filter:saturate(1.8)_blur(var(--wavr-glass-blur))] p-5">
          <h2 className="type-title-2-emphasized text-primary">Recommendations from your listening</h2>
          <p className="mt-1 type-body-tall text-secondary">
            Sign in to Spotify and wavr will recommend music based on what you listen to — mixes and
            shelves made from your own history.
          </p>
          <button
            type="button"
            onClick={openSpotifySignIn}
            className="mt-4 inline-flex h-9 items-center gap-2 rounded-pill bg-key-bg px-4 type-body-emphasized text-(--wavr-on-accent)"
          >
            <SiSpotify size={16} aria-hidden="true" />
            Continue with Spotify
          </button>
        </section>
      </div>
    );
  }

  if (home.isError && !home.data) {
    return (
      <div className="for-you-page">
        <PageHeader title="For You" />
        <LoadError error={home.error} onRetry={() => void home.refetch()} />
      </div>
    );
  }
  if (!home.data) return <HomeSkeleton />;

  // Proper recommendations, not the Home feed again (in any order):
  // keep shelves Spotify made from listening (Made For You, mixes,
  // because-you-listened, discovery), drop history/library shelves
  // (Recently played, Jump back in, Your playlists...), de-duplicate
  // items across shelves, and rank the most personal shelves first.
  const RECOMMEND = /made for you|because you|daily mix|discover|release radar|on repeat|repeat rewind|for you|recommend|based on|similar|more like|fresh finds|new music|mix/i;
  const NOT_RECOMMEND = /recently|jump back|your (playlists|library|top)|top songs|charts|popular right now|good (morning|afternoon|evening)|welcome/i;
  const score = (title: string) =>
    /made for you/i.test(title) ? 0 : /because you|based on|more like/i.test(title) ? 1 : /daily mix|discover|release radar/i.test(title) ? 2 : 3;
  const seen = new Set<string>();
  const dedupe = <T extends { id: string }>(items: T[]) =>
    items.filter((i) => !seen.has(i.id) && (seen.add(i.id), true));
  const picked = home.data
    .filter((s) => RECOMMEND.test(s.title) && !NOT_RECOMMEND.test(s.title))
    .sort((a, b) => score(a.title) - score(b.title));
  // If Spotify named nothing recognisable, fall back to everything that
  // is not plain history/library rather than showing an empty page.
  const source = picked.length ? picked : home.data.filter((s) => !NOT_RECOMMEND.test(s.title));
  const shelves: Shelf[] = source
    .map((s) => ({
      title: s.title,
      strapline: null,
      layout: s.items.every((i) => i.kind === 'artist') ? ('circle' as const) : ('square' as const),
      items: dedupe(s.items.filter((i) => i.kind !== 'track')).map(entryToItem),
      seeAll: null,
    }))
    .filter((s) => s.items.length);
  const trackShelves = source
    .map((s) => ({ title: s.title, entries: dedupe(s.items.filter((i) => i.kind === 'track')) }))
    .filter((s) => s.entries.length);

  return (
    <div className="for-you-page">
      <PageHeader title="For You" />
      <p className="mx-(--body-gutter) -mt-2 mb-2 type-body-tall text-secondary">
        Mixes and shelves Spotify made from your listening — not your Home feed repeated.
      </p>
      {!shelves.length && !trackShelves.length ? (
        <EmptyState
          title="Nothing to recommend yet"
          detail="Play some music first — recommendations build from your listening."
        />
      ) : (
        <>
          <Shelves shelves={shelves} />
          {trackShelves.map((s) => (
            <TrackRecommendations key={`${s.title}|${s.entries[0]?.id}`} title={s.title} entries={s.entries} />
          ))}
        </>
      )}
    </div>
  );
}
