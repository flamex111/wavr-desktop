import { Heart } from 'lucide-react';
import { useLikeStatus, useSetLiked, useSignedIn } from '@/data/music/queries';

interface FavoriteButtonProps {
  videoId: string | null;
  className?: string;
  size?: number;
}

/**
 * Heart button backed by YouTube Music's like (and Spotify when synced).
 * Only shown when signed in; the state is read from the track's watch page.
 */
export function FavoriteButton({ videoId, className, size = 18 }: FavoriteButtonProps) {
  const signedIn = useSignedIn();
  const status = useLikeStatus(videoId);
  const setLiked = useSetLiked();
  if (!signedIn || !videoId) return null;
  const liked = status.data === 'LIKE';
  return (
    <button
      className={className}
      aria-label={liked ? 'Unlike' : 'Like'}
      aria-pressed={liked}
      disabled={status.isPending}
      onClick={(event) => {
        event.stopPropagation();
        setLiked.mutate({ videoId, liked: !liked });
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
