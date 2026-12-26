import { useEffect } from 'react';
import { Heart } from 'lucide-react';
import { useLikeStatus, useSetLiked, useSignedIn } from '@/data/music/queries';
import { useSpotifyAuth } from '@/extension/useSpotifyAuth';
import { checkSpotifyLiked, seedSpotifyLikesOnce, toggleSpotifyLiked, useSpotifyLiked } from '@/data/spotify/likes';

interface FavoriteButtonProps {
  videoId: string | null;
  spotifyId?: string | null;
  className?: string;
  size?: number;
}

/**
 * Heart button backed by linked Spotify Liked Songs (Spotishit Like Sync)
 * and YouTube Music when signed in. Shows whenever either account is linked.
 */
export function FavoriteButton({ videoId, spotifyId, className, size = 18 }: FavoriteButtonProps) {
  const ytSignedIn = useSignedIn();
  const spotifyAuth = useSpotifyAuth();
  const spSignedIn = spotifyAuth.state === 'ready' && spotifyAuth.auth.signedIn;
  const effectiveSpotifyId =
    spotifyId ?? (videoId?.startsWith('sp:') ? videoId.slice(3) : null);

  useEffect(() => {
    if (!spSignedIn) return;
    seedSpotifyLikesOnce();
    if (effectiveSpotifyId) checkSpotifyLiked(effectiveSpotifyId);
  }, [spSignedIn, effectiveSpotifyId]);

  const ytStatus = useLikeStatus(ytSignedIn && videoId && !videoId.startsWith('sp:') ? videoId : null);
  const setYtLiked = useSetLiked();
  const spLiked = useSpotifyLiked(spSignedIn ? effectiveSpotifyId : null);

  const canSpotify = spSignedIn && Boolean(effectiveSpotifyId);
  const canYouTube = ytSignedIn && Boolean(videoId) && !videoId?.startsWith('sp:');
  if (!canSpotify && !canYouTube) return null;

  const liked = canSpotify ? spLiked : ytStatus.data === 'LIKE';
  return (
    <button
      className={className}
      aria-label={liked ? 'Unlike' : 'Like'}
      aria-pressed={liked}
      disabled={!canSpotify && ytStatus.isPending}
      onClick={(event) => {
        event.stopPropagation();
        const next = !liked;
        if (canSpotify) void toggleSpotifyLiked(effectiveSpotifyId, next);
        if (canYouTube && videoId) setYtLiked.mutate({ videoId, liked: next });
      }}
    >
      <Heart
        size={size}
        strokeWidth={2}
        className={liked ? 'fill-[#fa2d48] text-[#fa2d48]' : undefined}
      />
    </button>
  );
}
