import { useEffect, useRef, useState } from 'react';
import { PageHeader } from '@/components/PageHeader';
import { Shelves, TrackShelf } from '@/components/music/ShelfView';
import { EmptyState, LoadError, LoadMoreError, NeedsExtension } from '@/components/music/States';
import { useHome, useLibrary, useYouTubeReady } from '@/data/music/queries';
import { useSpotifyHome, useSpotifyPlaylists, useSpotifyTrackRows } from '@/data/spotify/queries';
import { entryToItem, entryToTrack, useCatalogueActive } from '@/data/spotify/catalogue';
import type { SpotifyCatalogEntry } from '@wavr/shared/bridge';
import type { Shelf } from '@/data/music/types';
import { openSpotifySignIn, useSpotifyAuth } from '@/extension/useSpotifyAuth';
import { SiSpotify } from 'react-icons/si';
import { Link, useNavigate } from 'react-router';
import { hrefFor } from '@/components/music/links';
import { playTrack } from '@/components/music/play';
import type { MusicItem, Track } from '@/data/music/types';
import { HomeSkeleton } from '@/skeletons/PageSkeletons';
import { ShelfSkeleton } from '@/skeletons/ShelfSkeleton';

const RECENT_TITLE = 'Recently Played';
const RECENT_LIMIT = 20;
const RECENT_SOURCE = { title: RECENT_TITLE, type: 'home' as const };

/**
 * The account's listening history, newest first, one row per song
 * (YtMusicRepository.recentlyPlayed): the first 20, signed in only. The same
 * query as Library's Recently Played, so either page warms the other.
 */
function useRecentlyPlayed(): Track[] {
  const history = useLibrary('recent');
  const first = history.data?.pages[0]?.data.tracks ?? [];
  const seen = new Set<string>();
  return first.filter((t) => !seen.has(t.videoId) && seen.add(t.videoId)).slice(0, RECENT_LIMIT);
}

/**
 * Spotify first on Home, as in the Android app: signed in, your playlists;
 * signed out, the one login wavr offers. The catalogue below needs no login.
 */
function SpotifyHomeCard() {
  const auth = useSpotifyAuth();
  const playlists = useSpotifyPlaylists();
  const signedIn = auth.state === 'ready' && auth.auth.signedIn;
  return (
    <section
      aria-label="Spotify"
      className="mx-(--body-gutter) mt-2 mb-6 rounded-[18px] border border-(--wavr-glass-border) bg-(--wavr-glass-background) bg-[image:var(--wavr-glass-image)] [backdrop-filter:saturate(1.8)_blur(var(--wavr-glass-blur))] p-5"
    >
      <div className="flex flex-wrap items-center gap-3">
        <SiSpotify size={26} className="text-[#1ed760]" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <h2 className="type-title-2-emphasized text-primary">
            {signedIn ? 'Your Spotify library' : 'Bring your Spotify library'}
          </h2>
          <p className="type-body-tall text-secondary">
            {signedIn
              ? 'Playlists and Liked Songs, matched and played in wavr.'
              : 'Sign in to Spotify for your playlists, Liked Songs and Canvas. Everything else in wavr plays without any login.'}
          </p>
        </div>
        {signedIn ? (
          <Link
            to="/spotify"
            className="inline-flex h-9 items-center rounded-pill bg-key-bg px-4 type-body-emphasized text-(--wavr-on-accent)"
          >
            Open Spotify
          </Link>
        ) : (
          <button
            type="button"
            onClick={openSpotifySignIn}
            className="inline-flex h-9 items-center gap-2 rounded-pill bg-key-bg px-4 type-body-emphasized text-(--wavr-on-accent)"
          >
            <SiSpotify size={16} aria-hidden="true" />
            Continue with Spotify
          </button>
        )}
      </div>
      {signedIn && !!playlists.data?.length && (
        <ul className="mt-4 flex gap-3 overflow-x-auto pb-1 [scrollbar-width:none]">
          {[...playlists.data].sort((a, b) => Number(a.id === 'liked') - Number(b.id === 'liked')).slice(0, 12).map((playlist) => (
            <li key={playlist.id} className="w-[132px] flex-none">
              <Link to={`/spotify/playlist/${encodeURIComponent(playlist.id)}`} className="block">
                {playlist.imageUrl ? (
                  <img
                    src={playlist.imageUrl}
                    alt=""
                    width={132}
                    height={132}
                    className="aspect-square w-full rounded-[10px] object-cover"
                    referrerPolicy="no-referrer"
                  />
                ) : (
                  <span className="grid aspect-square w-full place-items-center rounded-[10px] bg-quinary">
                    <SiSpotify size={28} className="text-secondary" aria-hidden="true" />
                  </span>
                )}
                <span className="mt-1.5 block truncate type-callout-emphasized text-primary">{playlist.name}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}


/** Krishna's desktop Home: Import pill + fanned coverflow + ranked cards (Kotlin HomeScreen). */
// Liked Songs leads the Spotify playlist list, so it used to take the big
// Home card. It stays in the normal shelves (Your Playlists / Library);
// only the big-card surfaces below skip it.
const isLikedSongs = (i: MusicItem) => i.id === 'liked' || i.title.trim().toLowerCase() === 'liked songs';

function CoverflowHero({ items }: { items: MusicItem[] }) {
  const navigate = useNavigate();
  const auth = useSpotifyAuth();
  const signedIn = auth.state === 'ready' && auth.auth.signedIn;
  const [active, setActive] = useState(0);
  const cards = items.filter((i) => i.thumbnail && !isLikedSongs(i)).slice(0, 7);
  if (!cards.length) return null;
  const idx = Math.min(active, cards.length - 1);
  const cur = cards[idx]!;
  const off = [0, 128, 222, 298];
  return (
    <section aria-label="Featured" className="flex flex-col items-center pt-2 pb-2">
      <button type="button" onClick={signedIn ? () => navigate('/spotify') : openSpotifySignIn}
        className="inline-flex items-center gap-[7px] rounded-full border border-(--wavr-glass-border) bg-(--wavr-glass-background) bg-[image:var(--wavr-glass-image)] [backdrop-filter:saturate(1.8)_blur(var(--wavr-glass-blur))] px-4 py-[7px] text-[12px] font-medium text-secondary">
        <SiSpotify size={14} className="text-[#1ed760]" aria-hidden="true" /> Import Spotify Playlist
      </button>
      <div className="relative mt-4 h-[268px] w-full max-w-[900px]">
        {cards.map((item, i) => {
          const d = i - idx; const ad = Math.min(Math.abs(d), 3);
          return (
            <button key={item.id + i} type="button" onClick={() => setActive(i)} aria-label={item.title}
              className="absolute top-0 left-1/2 h-[226px] w-[226px] overflow-hidden rounded-[24px] shadow-2xl transition-all duration-500"
              style={{ transform: `translateX(calc(-50% + ${Math.sign(d) * (off[ad] ?? 0)}px)) translateY(${[0,8,18,28][ad]}px) scale(${[1,.86,.74,.63][ad]}) rotate(${d * 6.5}deg)`, opacity: [1,.94,.82,.66][ad], zIndex: 10 - ad }}>
              <img src={item.thumbnail!} alt="" className="h-full w-full object-cover" referrerPolicy="no-referrer" />
            </button>
          );
        })}
      </div>
      <p className="mt-1 max-w-[520px] truncate text-[13px] text-secondary">{cur.artists.map(a=>a.name).join(', ') || cur.subtitle}</p>
      <h2 className="max-w-[560px] truncate text-[20px] font-bold text-primary">{cur.title}</h2>
      <p className="text-[12px] text-secondary">{cur.subtitle}</p>
      <div className="mt-3 inline-flex items-center gap-4 rounded-full border border-(--wavr-glass-border) bg-(--wavr-glass-background) bg-[image:var(--wavr-glass-image)] [backdrop-filter:saturate(1.8)_blur(var(--wavr-glass-blur))] px-4 py-1.5">
        <button type="button" aria-label="Previous" onClick={() => setActive(Math.max(0, idx - 1))} className="text-secondary">⏮</button>
        <button
          type="button"
          aria-label={`Open ${cur.title}`}
          onClick={() => {
            const href = hrefFor(cur);
            if (href) navigate(href);
            else playTrack(cur);
          }}
          className="grid h-[38px] w-[38px] cursor-pointer place-items-center rounded-full bg-key-bg text-(--wavr-on-accent)"
        >
          ▶
        </button>
        <button type="button" aria-label="Next" onClick={() => setActive(Math.min(cards.length - 1, idx + 1))} className="text-secondary">⏭</button>
      </div>
    </section>
  );
}

function RankedRow({ items }: { items: MusicItem[] }) {
  const cards = items.filter((i) => i.thumbnail && !isLikedSongs(i)).slice(0, 10);
  if (!cards.length) return null;
  return (
    <section aria-label="Most Played and Trending" className="py-4">
      <div className="px-8"><p className="text-[10px] font-semibold tracking-[1.6px] text-[#8fa5b8]">TOP ROTATION</p>
      <h2 className="text-[20px] font-bold text-primary">Most Played &amp; Trending</h2></div>
      <div className="mt-3 flex gap-4 overflow-x-auto px-8 pb-2 [scrollbar-width:none]">
        {cards.map((item, i) => (
          <Link key={item.id + i} to={hrefFor(item) ?? '#'} onClick={hrefFor(item) ? undefined : (e) => { e.preventDefault(); playTrack(item); }} className="relative block h-[216px] w-[178px] flex-none overflow-hidden rounded-[22px]">
            <img src={item.thumbnail!} alt="" className="absolute inset-0 h-full w-full object-cover" referrerPolicy="no-referrer" />
            <div className="absolute inset-0 bg-gradient-to-b from-black/40 via-transparent to-black/80" />
            <span className="absolute top-2 left-3.5 font-serif text-[30px] font-semibold text-[#f6f3ec] italic">{i + 1}</span>
            <div className="absolute right-3.5 bottom-3.5 left-3.5">
              <p className="truncate text-[14px] font-bold text-[#f6f3ec]">{item.title}</p>
              <p className="truncate text-[11px] text-[#8fa5b8]">{item.subtitle}</p>
            </div>
          </Link>
        ))}
      </div>
    </section>
  );
}

/**
 * A Home shelf of Spotify tracks, matched to YouTube Music like Search's
 * songs (capped: matching is a YouTube search per row). Only matched rows
 * are shown/playable; the shelf appears as its first matches land. These
 * entries used to be filtered out, so track-only shelves vanished.
 */
function SpotifyTrackShelf({ title, entries }: { title: string; entries: SpotifyCatalogEntry[] }) {
  const tracks = entries.map(entryToTrack).filter((t) => t !== null).slice(0, 12);
  const rows = useSpotifyTrackRows(`home:${title}`, tracks);
  const playable = rows.rows.filter((t) => !t.unavailable);
  if (!playable.length) return null;
  return <TrackShelf title={title} tracks={playable} source={{ title, type: 'home' }} />;
}

/** The home feed: Spotify on top, then shelf after shelf, more as you scroll. */
function SpotifyHome() {
  const home = useSpotifyHome();
  const playlists = useSpotifyPlaylists();
  const playlistItems: MusicItem[] = (playlists.data ?? [])
    .map((p) => ({ kind: 'spotify-playlist' as const, id: p.id, title: p.name, subtitle: p.owner ?? 'Spotify', artists: [], album: null, thumbnail: p.imageUrl, wide: false, durationSec: null, explicit: false }))
    // Liked Songs is a normal playlist here, never first/hero.
    .sort((a, b) => Number(isLikedSongs(a)) - Number(isLikedSongs(b)));
  if (home.isError && !home.data && !playlistItems.length) return <><PageHeader title="Home" /><LoadError error={home.error} onRetry={() => void home.refetch()} /></>;
  if (!home.data && !playlistItems.length) return <HomeSkeleton />;
  const shelves: Shelf[] = (home.data ?? []).map((s) => ({
    title: s.title, strapline: null,
    layout: s.items.every((i) => i.kind === 'artist') ? 'circle' as const : 'square' as const,
    items: s.items.filter((i) => i.kind !== 'track').map(entryToItem), seeAll: null,
  })).filter((s) => s.items.length);
  const trackShelves = (home.data ?? [])
    .map((s) => ({ title: s.title, entries: s.items.filter((i) => i.kind === 'track') }))
    .filter((s) => s.entries.length);
  if (home.data && !shelves.length && !trackShelves.length && !playlistItems.length) {
    return (
      <>
        <PageHeader title="Home" />
        <EmptyState title="Nothing from Spotify yet" detail="Spotify returned an empty home feed. Search still works." />
      </>
    );
  }
  return (
    <>
      <PageHeader title="Home" />
      <CoverflowHero items={playlistItems.length ? playlistItems : shelves.flatMap((s) => s.items)} />
      <RankedRow items={shelves.flatMap((s) => s.items)} />
      <Shelves shelves={shelves} />
      {trackShelves.map((s) => (
        <SpotifyTrackShelf key={`${s.title}|${s.entries[0]?.id}`} title={s.title} entries={s.entries} />
      ))}
      {playlistItems.length > 0 && <Shelves shelves={[{ title: 'Your Playlists', strapline: null, layout: 'square', items: playlistItems, seeAll: null }]} />}
    </>
  );
}

export default function HomePage() {
  const catalogue = useCatalogueActive();
  const { missing } = useYouTubeReady();
  const home = useHome();
  const recent = useRecentlyPlayed();
  const sentinel = useRef<HTMLDivElement>(null);

  // Loads the next shelves before the bottom comes into view; after a failed
  // page it waits for Try Again rather than retrying on every scroll.
  useEffect(() => {
    const el = sentinel.current;
    if (!el || !home.hasNextPage || home.isFetchNextPageError) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting && !home.isFetchingNextPage) void home.fetchNextPage();
      },
      { root: document.getElementById('scrollable-page'), rootMargin: '600px' },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [home.hasNextPage, home.isFetchingNextPage, home.isFetchNextPageError, home.fetchNextPage]);

  if (catalogue) return <SpotifyHome />;
  if (missing) {
    return (
      <>
        <PageHeader title="Home" />
        <NeedsExtension />
      </>
    );
  }
  // Only a failed first page replaces the feed; a later one is shown under it.
  if (home.isError && !home.data) {
    return (
      <>
        <PageHeader title="Home" />
        <SpotifyHomeCard />
        <LoadError error={home.error} onRetry={() => void home.refetch()} />
      </>
    );
  }
  if (!home.data) return <HomeSkeleton />;

  // YouTube's feed can carry its own, older Recently Played; the history wins, as on the phone.
  const shelves = home.data.pages
    .flatMap((page) => page.data)
    .filter((shelf) => !(recent.length > 0 && shelf.title.trim().toLowerCase() === RECENT_TITLE.toLowerCase()));
  return (
    <>
      <PageHeader title="Home" />
      <CoverflowHero items={shelves.flatMap((sh) => sh.items)} />
      <RankedRow items={shelves.slice(1).flatMap((sh) => sh.items).length ? shelves.slice(1).flatMap((sh) => sh.items) : shelves.flatMap((sh) => sh.items)} />
      {recent.length > 0 && <TrackShelf title={RECENT_TITLE} to="/library/recent" tracks={recent} source={RECENT_SOURCE} />}
      <Shelves shelves={shelves} />
      <div ref={sentinel} />
      {home.isFetchingNextPage && <ShelfSkeleton kind="square" />}
      {home.isFetchNextPageError && <LoadMoreError onRetry={() => void home.fetchNextPage()} />}
    </>
  );
}
