import { useEffect, useRef } from 'react';
import { Navigate, useParams } from 'react-router';
import { PageHeader } from '@/components/PageHeader';
import { CircleLockup, SquareLockup, VideoLockup } from '@/components/music/Lockups';
import { EmptyState, LoadError, LoadMoreError, NeedsExtension } from '@/components/music/States';
import { TrackList } from '@/components/music/TrackList';
import { isLibrarySection, LIBRARY_SECTIONS } from '@/data/music/library';
import { useLibrary, useSignedIn, useYouTubeReady } from '@/data/music/queries';
import { useYtAuth } from '@/extension/useYtAuth';
import { useCatalogueActive } from '@/data/spotify/catalogue';
import { useSpotifyPlaylists, useSpotifyRows } from '@/data/spotify/queries';
import type { MusicItem } from '@/data/music/types';
import { PlainSkeleton } from '@/skeletons/PageSkeletons';
import { seeAllGrid, seeAllTracks } from './pageStyles';

/** Asks for the next page when [target] scrolls into view. */
function useLoadMore(onVisible: (() => void) | null) {
  const target = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const node = target.current;
    if (!node || !onVisible) return;
    const observer = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && onVisible(), {
      rootMargin: '600px 0px',
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [onVisible]);
  return target;
}

/** A library section (prompt §5.3): Recently Played, Artists, Albums, Songs, Made for You, All Playlists. */
function SpotifyLibrary({ section }: { section: string }) {
  const playlists = useSpotifyPlaylists();
  const likedSection = section === 'songs' || section === 'recent';
  // Only on the Liked section: asking unconditionally fetched and
  // YouTube-matched the whole Liked list on every Library visit.
  const liked = useSpotifyRows(likedSection ? 'liked' : null);
  const title = likedSection ? 'Liked Songs' : 'Library';
  if (likedSection) {
    if (liked.status === 'error' && !liked.rows.length) {
      return (<><PageHeader title={title} /><LoadError error={liked.error} onRetry={liked.retry} /></>);
    }
    if (liked.status === 'loading' && !liked.rows.length) {
      return (<><PageHeader title={title} /><PlainSkeleton /></>);
    }
    return (
      <>
        <PageHeader title={title} />
        {!liked.rows.length && <EmptyState title="No Liked Songs yet" detail="Songs you like on Spotify will show up here." />}
        <div className={seeAllTracks}><TrackList tracks={liked.rows} variant="playlist" source={{ title, type: 'library', id: 'spotify:liked' }} /></div>
      </>
    );
  }
  if (playlists.isError && !playlists.data) return <LoadError error={playlists.error} onRetry={() => void playlists.refetch()} />;
  if (!playlists.data) return <PlainSkeleton />;
  const items: MusicItem[] = playlists.data
    .map((p) => ({ kind: 'spotify-playlist' as const, id: p.id, title: p.name, subtitle: p.owner ?? 'Spotify', artists: [], album: null, thumbnail: p.imageUrl, wide: false, durationSec: null, explicit: false }))
    // Liked Songs sits among the playlists, never first.
    .sort((a, b) => Number(a.id === 'liked' || a.title.trim().toLowerCase() === 'liked songs') - Number(b.id === 'liked' || b.title.trim().toLowerCase() === 'liked songs'));
  return (
    <><PageHeader title={title} />
      <h2 className="mx-(--body-gutter) mb-2 type-title-2-emphasized">Playlists</h2>
      {!items.length && <EmptyState title="Nothing here yet" />}
      <ul className={seeAllGrid}>{items.map((item) => <li key={item.id}><SquareLockup item={item} /></li>)}</ul>
    </>
  );
}

export default function LibraryPage() {
  const catalogue = useCatalogueActive();
  const section = useParams().section ?? '';
  const { missing } = useYouTubeReady();
  const auth = useYtAuth();
  const signedIn = useSignedIn();
  const library = useLibrary(isLibrarySection(section) ? section : 'playlists');
  const loadMore = useLoadMore(
    library.hasNextPage && !library.isFetchingNextPage && !library.isFetchNextPageError
      ? () => void library.fetchNextPage()
      : null,
  );

  if (!isLibrarySection(section)) return <Navigate to="/home" replace />;
  if (catalogue) return <SpotifyLibrary section={section} />;
  const title = LIBRARY_SECTIONS[section].title;
  if (missing) return <NeedsExtension what="your library" />;
  if (auth.state === 'ready' && !signedIn) {
    return (
      <>
        <PageHeader title={title} />
        <EmptyState
          title="Your library is on Spotify"
          detail="wavr doesn't use a YouTube login. Sign in to Spotify for playlists and Liked Songs; downloads live under Downloads."
        />
      </>
    );
  }
  if (library.isError && !library.data) return <LoadError error={library.error} onRetry={() => void library.refetch()} />;
  if (!library.data) return <PlainSkeleton />;

  const grid = library.data.pages.flatMap((page) => page.data.grid);
  const tracks = library.data.pages.flatMap((page) => page.data.tracks);
  return (
    <>
      <PageHeader title={title} />
      {!grid.length && !tracks.length && <EmptyState title="Nothing here yet" />}
      {grid.length > 0 && (
        <ul className={seeAllGrid} data-wide={grid.every((i) => i.wide) || undefined}>
          {grid.map((item, i) => (
            <li key={`${item.id}-${i}`}>
              {item.kind === 'artist' ? (
                <CircleLockup item={item} />
              ) : item.wide ? (
                <VideoLockup item={item} />
              ) : (
                <SquareLockup item={item} />
              )}
            </li>
          ))}
        </ul>
      )}
      {tracks.length > 0 && (
        <div className={seeAllTracks}>
          <TrackList
            tracks={tracks}
            variant="playlist"
            source={{ title, type: 'library', id: section }}
            onNearEnd={
              library.hasNextPage && !library.isFetchingNextPage && !library.isFetchNextPageError
                ? () => void library.fetchNextPage()
                : undefined
            }
          />
        </div>
      )}
      {grid.length > 0 && <div ref={loadMore} aria-hidden="true" />}
      {library.isFetchNextPageError && <LoadMoreError onRetry={() => void library.fetchNextPage()} />}
    </>
  );
}
