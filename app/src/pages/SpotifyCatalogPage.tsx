import { useParams } from 'react-router';
import { DetailHeader } from '@/components/music/DetailHeader';
import { playList, shuffleList } from '@/components/music/play';
import { EmptyState, LoadError } from '@/components/music/States';
import { TrackList } from '@/components/music/TrackList';
import type { HeaderInfo } from '@/data/music/types';
import { useSpotifyCatalogPage } from '@/data/spotify/queries';
import { useSpotifySignedIn } from '@/extension/useSpotifyAuth';
import { useAppleArtistArt } from '@/data/apple/artistArt';
import { useArtistSignature } from '@/data/artistSignature';
import { useArtworkColor } from '@/lib/artworkColor';
import { usePageTint } from '@/lib/usePageTint';
import { PlaylistSkeleton } from '@/skeletons/PageSkeletons';
import { detailFooter } from './pageStyles';

/** A Spotify album / artist, catalogue rows matched to YouTube Music. */
export default function SpotifyCatalogPage({ kind }: { kind: 'album' | 'artist' }) {
  const id = decodeURIComponent(useParams().id ?? '');
  const signedIn = useSpotifySignedIn();
  const { info, rows } = useSpotifyCatalogPage(kind, id);
  const appleArt = useAppleArtistArt(kind === 'artist' ? info.data?.name : null);
  const signature = useArtistSignature(kind === 'artist' ? info.data?.name : undefined);
  usePageTint(useArtworkColor(info.data?.imageUrl));
  if (!signedIn) return <EmptyState title="Sign in to Spotify" detail="Open Spotify in the sidebar to connect your account." />;
  if (info.isError && !info.data) return <LoadError error={info.error} onRetry={() => void info.refetch()} />;
  if (!info.data) return <PlaylistSkeleton />;
  const playable = rows.rows.filter((t) => !t.unavailable);
  const headerInfo: HeaderInfo = {
    title: info.data.name, subtitle: kind === 'album' ? 'Spotify Album' : 'Spotify Artist',
    meta: `${rows.rows.length} songs${rows.matching ? ` • finding on YouTube Music, ${rows.rows.length - rows.matching} of ${rows.rows.length}` : ''}`,
    description: signature ? 'Artist signature on' : null, thumbnail: appleArt?.heroUrl ?? info.data.imageUrl, artists: [], explicit: false, library: null,
  };
  const source = { title: info.data.name, type: 'playlist' as const, id: `spotify-${kind}:${id}` };
  return (
    <>
      <DetailHeader info={headerInfo} source={source} canPlay={playable.length > 0}
        onPlay={() => playList(playable, 0, { source })} onShuffle={() => shuffleList(playable, { source })} />
      {rows.status === 'error' && !rows.rows.length ? (
        <LoadError error={rows.error} onRetry={rows.retry} />
      ) : info.data && !rows.rows.length && rows.status === 'ready' ? (
        <EmptyState title="No songs here" detail="Spotify returned no tracks for this page." />
      ) : (
        <TrackList tracks={rows.rows} variant="playlist" source={source} />
      )}
      <footer className={detailFooter}><p>From Spotify. Songs are matched to YouTube Music by title, artist and length.</p></footer>
    </>
  );
}
