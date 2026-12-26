import { useQuery } from '@tanstack/react-query';
import { History, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import { searchAddons } from '@/addons/resolve';
import { addonName, ensureAddonsLoaded, useAddons } from '@/addons/store';
import { TrackList } from '@/components/music/TrackList';
import { config } from '@/config';
import type { Track } from '@/data/music/types';
import { PrefetchLink } from '@/components/PrefetchLink';
import { Artwork } from '@/components/music/Artwork';
import { CategoryTiles } from '@/components/music/CategoryTiles';
import { hrefFor } from '@/components/music/links';
import { playList, playTrack, toTrack } from '@/components/music/play';
import { SearchField } from '@/components/music/SearchField';
import { Shelves } from '@/components/music/ShelfView';
import { TrackMenu } from '@/components/music/TrackMenu';
import { EmptyState, LoadError, NeedsExtension, stateStyles } from '@/components/music/States';
import { useCategories, prefetchSearch, useSearch, useYouTubeReady } from '@/data/music/queries';
import {
  clearRecentSearches,
  loadRecentSearches,
  recordRecentSearch,
  removeRecentSearch,
  subscribeRecentSearches,
} from '@/data/recentSearches';
import { isBusySearchError } from '@/data/searchRanking';
import { entryToItem, useCatalogueActive } from '@/data/spotify/catalogue';
import { prefetchSpotifySearch, useSpotifySearch, useSpotifyTrackRows } from '@/data/spotify/queries';
import type { MusicItem, SearchResults, Shelf } from '@/data/music/types';
import { isMusicItemCurrent, isTrackRowCurrent } from '@/components/music/nowPlayingMatch';
import { PlayingIndicator } from '@/components/music/PlayingIndicator';
import { SkeletonBlock, SkeletonLine } from '@/components/Skeleton';
import { ShelfSkeleton } from '@/skeletons/ShelfSkeleton';
import { usePlayer } from '@/state/player';

const KIND_LABEL: Record<MusicItem['kind'], string> = {
  song: 'Song',
  video: 'Video',
  album: 'Album',
  playlist: 'Playlist',
  'spotify-playlist': 'Spotify Playlist', 'spotify-album': 'Album', 'spotify-artist': 'Artist',
  artist: 'Artist',
  episode: 'Episode',
  podcast: 'Podcast',
  unknown: '',
};

/** Apple's result shelves, in its order, from results grouped by kind. */
function shelvesFor(results: SearchResults): Shelf[] {
  const shelf = (title: string, items: MusicItem[], layout: Shelf['layout']): Shelf | null =>
    items.length ? { title, strapline: null, layout, items, seeAll: null } : null;
  return ([
    shelf('Artists', results.artists, 'circle'),
    shelf('Albums', results.albums, 'square'),
    shelf('Songs', results.songs, 'tracks'),
    shelf('Playlists', results.playlists, 'square'),
    shelf('Videos', results.videos, 'video'),
  ] as (Shelf | null)[]).filter((s): s is Shelf => !!s);
}

const sectionTitle = 'mx-(--body-gutter) mt-3 type-title-2-emphasized';
// Top Results: 3 columns, gap 20px; 118px cards with 90px artwork. Columns
// follow the CONTENT width (container queries, AppShell), not the window:
// with the sidebar expanded the window can be wide while the page is not,
// and viewport breakpoints squeezed card text into its neighbour.
const topGrid =
  'mx-(--body-gutter) mt-3 mb-8 grid grid-cols-3 gap-5 @max-[1060px]:grid-cols-2 @max-[640px]:grid-cols-[minmax(0,1fr)] @max-[640px]:gap-2';
// The card is a relative box and the play/link layer fills it: a playable
// item's track menu is a sibling over the card's bottom-right corner, because a
// button can't be nested inside the card's own link or button.
const topCard = 'group/top relative min-w-0 overflow-hidden rounded-[8px] bg-quinary hover:bg-quaternary';
const top =
  'grid min-h-[118px] w-full grid-cols-[90px_minmax(0,1fr)] items-center gap-x-3.5 px-3 py-3.5 text-left';
const topMenu =
  'absolute right-2 bottom-2 z-3 grid size-7 place-items-center rounded-full text-key opacity-0 transition-opacity duration-100 ease-in group-hover/top:opacity-100 focus-visible:opacity-100 hover:bg-quinary data-open:opacity-100';
const topText = 'flex min-w-0 flex-col gap-0.5';

function TopResult({ item }: { item: MusicItem }) {
  const href = hrefFor(item);
  const playable = item.kind === 'song' || item.kind === 'video';
  const current = usePlayer((s) => {
    const activeSource = s.nowPlaying ? (s.queue[s.index]?.source ?? null) : null;
    if (isMusicItemCurrent(s.nowPlaying?.videoId, activeSource, item, s.nowPlaying?.aliasVideoIds)) return true;
    return playable
      ? isTrackRowCurrent(s.nowPlaying, activeSource, {
          videoId: item.id,
          title: item.title,
          artists: item.artists,
          durationSec: item.durationSec,
        })
      : false;
  });
  const playing = usePlayer((s) => current && (s.status === 'playing' || s.status === 'buffering'));
  const body = (
    <>
      <div className="relative w-[90px]">
        <Artwork
          src={item.thumbnail}
          displayWidth={90}
          aspect={item.wide ? 16 / 9 : 1}
          radius={item.kind === 'artist' ? '50%' : 'var(--radius-artwork-small)'}
        />
        {current && (
          <PlayingIndicator
            playing={playing}
            className="pointer-events-none absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2"
          />
        )}
      </div>
      <div className={playable ? `${topText} pr-9` : topText}>
        <span className="line-clamp-2 type-title-3">{item.title}</span>
        <span className="truncate type-callout text-secondary">
          {[KIND_LABEL[item.kind], item.kind === 'artist' ? null : item.artists.map((a) => a.name).join(', ')].filter(Boolean).join(' · ')}
        </span>
      </div>
    </>
  );
  return (
    <div className={topCard}>
      {href ? (
        <PrefetchLink to={href} className={top}>
          {body}
        </PrefetchLink>
      ) : (
        <button className={top} onClick={() => playTrack(item)}>
          {body}
        </button>
      )}
      {playable && <TrackMenu track={toTrack(item)} className={topMenu} />}
    </div>
  );
}

/**
 * A failed search, worded kindly. A busy/429 answer NEVER reaches the
 * listener as a busy error (Spotishit waits and retries internally):
 * previous/prefix rows stay up, and with nothing to show the skeleton
 * stays while the search quietly re-asks itself.
 */
function SearchError({ error: _error, onRetry }: { error: unknown; onRetry: () => void }) {
  return (
    <div className={stateStyles.state}>
      <p className={stateStyles.title}>Couldn’t search</p>
      <p className={stateStyles.detail}>Something went wrong while searching. Check your connection and try again.</p>
      <button className={stateStyles.button} onClick={onRetry}>
        Try Again
      </button>
    </div>
  );
}

function BusyRetry({ onRetry }: { onRetry: () => void }) {
  useEffect(() => {
    const timer = setInterval(onRetry, 8_000);
    return () => clearInterval(timer);
  }, [onRetry]);
  return <ResultsSkeleton />;
}

/** Recent searches on top, above the categories, when the field is empty. */
function RecentSearches({
  recents,
  onPick,
  onPrefetch,
}: {
  recents: string[];
  onPick: (query: string) => void;
  onPrefetch: (query: string) => void;
}) {
  if (!recents.length) return null;
  return (
    <section aria-label="Recent Searches" className="mx-(--body-gutter) mt-4 min-w-0">
      <div className="flex min-w-0 items-center justify-between gap-3">
        <h2 className="truncate type-title-2-emphasized">Recent Searches</h2>
        <button
          type="button"
          className="flex-none type-callout-emphasized text-key hover:underline"
          onClick={() => clearRecentSearches()}
        >
          Clear
        </button>
      </div>
      <ul className="mt-2 flex min-w-0 flex-col">
        {recents.map((recent) => (
          <li key={recent.toLowerCase()} className="group/recent flex min-w-0 items-center rounded-[8px] hover:bg-quinary">
            <button
              type="button"
              className="flex min-w-0 flex-1 items-center gap-3 px-2.5 py-2 text-left"
              onClick={() => onPick(recent)}
              onMouseEnter={() => onPrefetch(recent)}
              onFocus={() => onPrefetch(recent)}
            >
              <History size={16} strokeWidth={2} className="flex-none text-secondary" aria-hidden="true" />
              <span className="min-w-0 truncate type-body">{recent}</span>
            </button>
            <button
              type="button"
              className="mr-1.5 grid size-7 flex-none place-items-center rounded-full text-secondary opacity-0 transition-opacity group-hover/recent:opacity-100 focus-visible:opacity-100 hover:bg-quinary hover:text-primary"
              aria-label={`Remove “${recent}” from recent searches`}
              onClick={() => removeRecentSearch(recent)}
            >
              <X size={14} strokeWidth={2.4} />
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function ResultsSkeleton() {
  return (
    <div aria-busy="true">
      <div className={sectionTitle}>
        <SkeletonLine lineHeight={22} fontSize={17} width={130} />
      </div>
      <div className={topGrid} aria-hidden="true">
        {Array.from({ length: 6 }, (_, i) => (
          <div key={i} className={`${topCard} ${top}`}>
            <SkeletonBlock width={90} height={90} radius="var(--radius-artwork-small)" />
            <div className={topText}>
              <SkeletonLine lineHeight={20} fontSize={15} width="70%" />
              <SkeletonLine lineHeight={15} fontSize={12} width="40%" />
            </div>
          </div>
        ))}
      </div>
      <ShelfSkeleton kind="circle" />
      <ShelfSkeleton kind="square" />
    </div>
  );
}

function Results({ query }: { query: string }) {
  const search = useSearch(query);
  // Previous results stay up through a failed narrower search; the error
  // only replaces the page when there is nothing to show.
  if (search.isError && !search.data)
    return isBusySearchError(search.error) ? (
      <BusyRetry onRetry={() => void search.refetch()} />
    ) : (
      <SearchError error={search.error} onRetry={() => void search.refetch()} />
    );
  if (!search.data) return <ResultsSkeleton />;
  const results = search.data;
  const shelves = shelvesFor(results);
  if (!results.top.length && !shelves.length) {
    return <EmptyState title="No Results" detail={`Try a new search for something other than “${query}”.`} />;
  }
  return (
    <>
      {results.top.length > 0 && (
        <section aria-label="Top Results">
          <h2 className={sectionTitle}>Top Results</h2>
          <div className={topGrid}>
            {results.top.map((item) => (
              <TopResult key={item.id} item={item} />
            ))}
          </div>
        </section>
      )}
      <Shelves shelves={shelves} />
    </>
  );
}

function SpotifyResults({ query, full }: { query: string; full: boolean }) {
  const search = useSpotifySearch(query, !full);
  const rows = useSpotifyTrackRows(`search:${query}`, search.data?.tracks, 3);
  // Coming back to the window re-matches rows that settled missing
  // while YouTube search was busy.
  useEffect(() => {
    const onVisible = () => { if (!document.hidden) rows.retry(); };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
  }, [rows.retry]);
  if (search.isError && !search.data)
    return isBusySearchError(search.error) ? (
      <BusyRetry onRetry={() => void search.refetch()} />
    ) : (
      <SearchError error={search.error} onRetry={() => void search.refetch()} />
    );
  if (!search.data) return <ResultsSkeleton />;
  const { albums, artists, playlists } = search.data;
  if (!search.data.tracks.length && !albums.length && !artists.length && !playlists.length)
    return <EmptyState title="No Results" detail={`Spotify has nothing for “${query}”.`} />;
  const shelves = ([
    artists.length ? { title: 'Artists', strapline: null, layout: 'circle' as const, items: artists.map(entryToItem), seeAll: null } : null,
    albums.length ? { title: 'Albums', strapline: null, layout: 'square' as const, items: albums.map(entryToItem), seeAll: null } : null,
    playlists.length ? { title: 'Playlists', strapline: null, layout: 'square' as const, items: playlists.map(entryToItem), seeAll: null } : null,
  ] as (Shelf | null)[]).filter((s): s is Shelf => !!s);
  return (
    <>
      {rows.rows.length > 0 && (
        <section aria-label="Songs" className="mt-3 min-w-0">
          <h2 className={sectionTitle}>Songs</h2>
          <div className="mx-(--body-gutter) mt-1 min-w-0">
            <TrackList
              tracks={rows.rows}
              variant="playlist"
              source={{ title: `Spotify: ${query}`, type: 'search' }}
              onUnavailablePlay={(_track, index) =>
                rows.requestPlay(index, (matched, at) => {
                  const playable = matched.filter((t) => !t.unavailable);
                  playList(playable, Math.max(0, playable.indexOf(matched[at]!)), {
                    source: { title: `Spotify: ${query}`, type: 'search' },
                  });
                })
              }
            />
          </div>
        </section>
      )}
      <Shelves shelves={shelves} />
    </>
  );
}

function Landing() {
  const categories = useCategories();
  if (categories.isError) return <LoadError error={categories.error} onRetry={() => void categories.refetch()} />;
  if (!categories.data) {
    return (
      <div className="mx-(--body-gutter) mt-[46px] mb-8 grid grid-cols-4 gap-5 @max-[980px]:grid-cols-3 @max-[600px]:grid-cols-2" aria-busy="true">
        {Array.from({ length: 12 }, (_, i) => (
          <SkeletonBlock key={i} aspectRatio="16 / 9" radius="var(--radius-artwork-large)" />
        ))}
      </div>
    );
  }
  return <CategoryTiles groups={categories.data.map((g) => ({ ...g, title: g.title || 'Browse Categories' }))} />;
}

/**
 * The enabled addons' rows for [query], played as they are (the phone's Addons
 * search). Each addon's rows in its own order, addons in theirs.
 */
function AddonResults({ query }: { query: string }) {
  const results = useQuery({
    queryKey: ['addons', 'search', query],
    queryFn: () => searchAddons(query),
    staleTime: 5 * 60_000,
    placeholderData: (previous) => previous,
    retry: (count, error) => isBusySearchError(error) && count < 2,
    retryDelay: (count) => Math.min(8_000, 3_000 * 2 ** count),
  });
  if (results.isError && !results.data)
    return isBusySearchError(results.error) ? (
      <BusyRetry onRetry={() => void results.refetch()} />
    ) : (
      <SearchError error={results.error} onRetry={() => void results.refetch()} />
    );
  if (!results.data) return <ResultsSkeleton />;
  if (!results.data.length) {
    return <EmptyState title="No Results" detail={`None of your addons has anything for “${query}”.`} />;
  }
  const tracks: Track[] = results.data.map(({ key, row, source }) => ({
    videoId: key,
    title: row.title,
    artists: row.artist ? [{ name: row.artist, id: null }] : [{ name: addonName(source), id: null }],
    album: row.album ? { name: row.album, id: null } : null,
    durationSec: row.durationSec,
    explicit: false,
    thumbnail: row.artwork,
    index: null,
    plays: [addonName(source), row.isHiRes ? 'Hi-Res' : row.audioQuality].filter(Boolean).join(' · ') || null,
  }));
  return (
    <section aria-label="Addon results" className="mx-(--body-gutter) mt-3 min-w-0">
      <TrackList tracks={tracks} variant="playlist" source={{ title: `Addons: ${query}`, type: 'search' }} />
    </section>
  );
}

const scopeButton =
  'rounded-[7px] px-3 py-[3px] type-callout-emphasized text-secondary aria-pressed:bg-segmented-selected aria-pressed:text-primary aria-pressed:shadow-[0_1px_3px_rgb(0_0_0/0.12)]';

/** YouTube Music or your addons, under the field (the phone's search source chips). Desktop, with an addon on. */
function ScopePicker({ scope, onChange }: { scope: 'music' | 'addons'; onChange: (scope: 'music' | 'addons') => void }) {
  const catalogue = useCatalogueActive();
  // The built-ins are sources too (Monochrome, Tidal, Qobuz): Addons search
  // was hidden for a listener with no addon of their own, though they answer.
  const anyAddon = useAddons((s) => s.sources.some((x) => x.enabled) || config.desktop);
  useEffect(() => void ensureAddonsLoaded(), []);
  if (!config.desktop || !anyAddon) return null;
  return (
    <div className="mx-(--body-gutter) mt-1 flex">
      <div className="inline-flex gap-0.5 rounded-[9px] bg-segmented p-0.5" role="group" aria-label="Search in">
        <button className={scopeButton} aria-pressed={scope === 'music'} onClick={() => onChange('music')}>
          {catalogue ? 'Spotify' : 'Music'}
        </button>
        <button className={scopeButton} aria-pressed={scope === 'addons'} onClick={() => onChange('addons')}>
          Addons
        </button>
      </div>
    </div>
  );
}

/** Search (report §6): a sticky bar with the field, then categories or grouped results. */
export default function SearchPage() {
  const catalogue = useCatalogueActive();
  const { missing } = useYouTubeReady();
  const [params, setParams] = useSearchParams();
  const query = params.get('q') ?? '';
  const full = params.get('full') === '1';
  const scope = config.desktop && params.get('in') === 'addons' ? 'addons' : 'music';
  const setSearch = (q: string, nextScope = scope, nextFull = false) =>
    setParams(
      {
        ...(q ? { q } : {}),
        ...(nextScope === 'addons' ? { in: 'addons' } : {}),
        ...(q && nextFull ? { full: '1' } : {}),
      },
      { replace: true },
    );
  const [recents, setRecents] = useState<string[]>(loadRecentSearches);
  useEffect(() => subscribeRecentSearches(() => setRecents(loadRecentSearches())), []);
  // A typed search the listener settles on (still there after 2s) joins the
  // history; partial words typed straight through never do. Enter / a
  // picked suggestion records at once, in SearchField.
  useEffect(() => {
    if (query.trim().length < 2) return;
    const timer = setTimeout(() => recordRecentSearch(query), 2_000);
    return () => clearTimeout(timer);
  }, [query]);
  const recentSection = !query ? (
    <RecentSearches
      recents={recents}
      onPick={(q) => {
        recordRecentSearch(q);
        setSearch(q, scope, true);
      }}
      onPrefetch={(q) => (catalogue ? prefetchSpotifySearch(q) : prefetchSearch(q))}
    />
  ) : null;

  return (
    <>
      {/*
        The sticky scope bar holding the field (report §6: 62px, padding 12px 0). Its glass sits on
        a layer behind it, not on the bar: an element with a backdrop-filter is a backdrop root, so
        the suggestions inside it could only blur the bar itself and showed the page underneath unblurred.
      */}
      <div className="sticky top-0 z-[calc(var(--z-default)+5)] flex justify-center px-(--body-gutter) py-3 before:absolute before:inset-0 before:-z-1 before:bg-header-material before:[backdrop-filter:saturate(180%)_blur(calc(var(--wavr-glass-blur)*1.25))]">
        <SearchField initial={query} onSearch={(q, nextFull) => setSearch(q, scope, nextFull)} />
      </div>
      <ScopePicker scope={scope} onChange={(next) => setSearch(query, next, full)} />
      {recentSection}
      {scope === 'addons' ? (
        query ? (
          <AddonResults query={query} />
        ) : recents.length ? null : (
          <EmptyState title="Search Your Addons" detail="Songs straight from your addons, in the quality they offer." />
        )
      ) : catalogue ? (
        query ? (
          <SpotifyResults query={query} full={full} />
        ) : recents.length ? null : (
          <EmptyState title="Search Spotify" detail="Home, Search and Library come from Spotify." />
        )
      ) : missing ? (
        <NeedsExtension what="and search YouTube Music" />
      ) : query ? (
        <Results query={query} />
      ) : (
        <Landing />
      )}
    </>
  );
}
