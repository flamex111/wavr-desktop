import { ChevronsUpDown } from 'lucide-react';
import { useCallback, useState } from 'react';
import { SiSpotify } from 'react-icons/si';
import { Link } from 'react-router';
import { Menu, MenuItem } from '@/components/Menu';
import {
  openSpotifySignIn,
  useRefreshSpotifyAuth,
  useSetSpotifyConnected,
  useSpotifyAuth,
} from '@/extension/useSpotifyAuth';

/**
 * The sidebar's account control. Spotify is wavr's only login (as in the
 * Android app): signed out it offers Spotify sign-in, signed in it shows
 * the Spotify account with Disconnect. There is deliberately no
 * YouTube/Google sign-in here — the catalogue and playback work logged out.
 */
const spotifyPill =
  'inline-flex h-10 w-full max-w-full items-center justify-center gap-2.5 rounded-pill bg-key px-4 type-[600_12px/16px] text-(--wavr-on-accent) shadow-[0_1px_4px_rgb(0_0_0/0.16)] transition-[filter,transform] duration-150 hover:brightness-105 active:scale-[0.98] disabled:opacity-60';
const avatar =
  'inline-grid flex-none place-items-center rounded-full bg-quinary object-cover type-[600_11px/1] text-secondary';

function Avatar({ src, name, size }: { src: string | null; name: string; size: number }) {
  return src ? (
    <img className={avatar} src={src} alt="" width={size} height={size} referrerPolicy="no-referrer" />
  ) : (
    <span className={avatar} style={{ width: size, height: size }} aria-hidden="true">
      {name.slice(0, 1).toUpperCase()}
    </span>
  );
}

export function AccountButton() {
  const status = useSpotifyAuth();
  const connect = useSetSpotifyConnected();
  const refresh = useRefreshSpotifyAuth();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const close = useCallback(() => setAnchor(null), []);

  if (status.state === 'checking') return null;
  if (status.state === 'unavailable') {
    // Web build without the bridge: the Spotify page explains what's needed.
    return (
      <Link className={spotifyPill} to="/spotify">
        <SiSpotify size={18} aria-hidden="true" />
        <span>Continue with Spotify</span>
      </Link>
    );
  }
  const { auth } = status;

  if (!auth.browserSignedIn) {
    return (
      <button type="button" className={spotifyPill} onClick={openSpotifySignIn}>
        <SiSpotify size={18} aria-hidden="true" />
        <span>Continue with Spotify</span>
      </button>
    );
  }
  if (!auth.connected) {
    return (
      <button
        type="button"
        className={spotifyPill}
        onClick={() => connect.mutate(true)}
        disabled={connect.isPending}
      >
        <SiSpotify size={18} aria-hidden="true" />
        <span>Connect Spotify</span>
      </button>
    );
  }
  if (!auth.signedIn || !auth.user) {
    return (
      <button
        type="button"
        className={spotifyPill}
        title={auth.problem ?? undefined}
        onClick={() => refresh.mutate()}
        disabled={refresh.isPending}
      >
        <SiSpotify size={18} aria-hidden="true" />
        <span>{refresh.isPending ? 'Reading account…' : 'Retry Spotify Sign-In'}</span>
      </button>
    );
  }
  const user = auth.user;
  return (
    <>
      <button
        type="button"
        className="flex w-full min-w-0 items-center gap-2 rounded-nav px-1 py-1.5 text-start type-body-reduced text-primary hover:bg-quinary aria-expanded:bg-quinary"
        aria-haspopup="menu"
        aria-expanded={anchor !== null}
        onClick={(event) => setAnchor(anchor ? null : event.currentTarget)}
      >
        <Avatar src={user.avatarUrl} name={user.name} size={24} />
        <span className="min-w-0 flex-1 truncate">{user.name}</span>
        <SiSpotify size={14} className="flex-none text-[#1ed760]" aria-hidden="true" />
        <ChevronsUpDown size={14} strokeWidth={2} className="flex-none text-secondary" />
      </button>
      {anchor && (
        <Menu anchor={anchor} placement="above-start" onClose={close} label="Spotify account">
          <MenuItem
            destructive
            onSelect={() => {
              close();
              connect.mutate(false);
            }}
          >
            Disconnect Spotify
          </MenuItem>
        </Menu>
      )}
    </>
  );
}
