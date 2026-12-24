import { ArrowUpRight, CircleArrowDown, ListMusic, PanelLeftClose, PanelLeftOpen, Settings } from 'lucide-react';
import type { CSSProperties, MouseEvent } from 'react';
import { MdOutlineExtension } from 'react-icons/md';
import { SiSpotify } from 'react-icons/si';
import { useLocation, useNavigate } from 'react-router';
import { PrefetchLink, PrefetchNavLink } from '@/components/PrefetchLink';
import { LogoMark } from '@/components/icons/LogoMark';
import {
  AlbumsIcon,
  AllPlaylistsIcon,
  ArtistsIcon,
  DownloadsNavIcon,
  HomeIcon,
  MadeForYouIcon,
  NewIcon,
  RecentlyAddedIcon,
  SearchIcon,
  SongsIcon,
  StatsIcon,
  type NavIconProps,
} from '@/components/icons/NavIcons';
import { Artwork } from '@/components/music/Artwork';
import { hrefFor } from '@/components/music/links';
import { isQueueSourceCurrent } from '@/components/music/nowPlayingMatch';
import { PlayingIndicator } from '@/components/music/PlayingIndicator';
import { config } from '@/config';
import { desktop } from '@/desktop';
import { LIBRARY_SECTIONS, type LibrarySection } from '@/data/music/library';
import { useLibraryPlaylists, useSignedIn } from '@/data/music/queries';
import { useSpotifyPlaylists } from '@/data/spotify/queries';
import { useCatalogueActive } from '@/data/spotify/catalogue';
import { useExtensionUpdate } from '@/extension/useExtensionUpdate';
import { useSpotifySignedIn } from '@/extension/useSpotifyAuth';
import { usePlayer } from '@/state/player';
import { useUi } from '@/state/ui';
import { AccountButton } from './AccountButton';
import { openUpdateDialog, useSoftwareUpdate } from './softwareUpdate';
import {
  getLastNonSettingsHref,
  getLastSearchHref,
  isSettingsPath,
  scrollPageToTop,
} from './navigationMemory';

interface NavItem {
  to: string;
  label: string;
  Icon: (props: NavIconProps) => React.ReactNode;
}

function SpotifyIcon({ size = 24, className }: NavIconProps) {
  return (
    <span className={className} aria-hidden="true">
      <SiSpotify size={Math.round(size * 0.82)} />
    </span>
  );
}

// Spotify sits right under Home, as in the Android app: it is wavr's only
// login and its library source, so it is never buried or hidden signed-out.
const PRIMARY: NavItem[] = [
  { to: '/home', label: 'Home', Icon: HomeIcon },
  { to: '/spotify', label: 'Spotify', Icon: SpotifyIcon },
  { to: '/for-you', label: 'For You', Icon: MadeForYouIcon },
  { to: '/search', label: 'Search', Icon: SearchIcon },
  { to: '/new', label: 'New', Icon: NewIcon },
  { to: '/stats', label: 'Stats / Replay', Icon: StatsIcon },
];

const LIBRARY_ICONS: Record<Exclude<LibrarySection, 'playlists'>, NavItem['Icon']> = {
  recent: RecentlyAddedIcon,
  artists: ArtistsIcon,
  albums: AlbumsIcon,
  songs: SongsIcon,
  'made-for-you': MadeForYouIcon,
};

const LIBRARY: NavItem[] = [
  ...(Object.keys(LIBRARY_ICONS) as (keyof typeof LIBRARY_ICONS)[]).map((section) => ({
    to: `/library/${section}`,
    label: LIBRARY_SECTIONS[section].title,
    Icon: LIBRARY_ICONS[section],
  })),
  { to: '/downloads', label: 'Downloads', Icon: DownloadsNavIcon },
];

const DOWNLOADS_ONLY: NavItem[] = [{ to: '/downloads', label: 'Downloads', Icon: DownloadsNavIcon }];
/** Catalogue on: Library is Spotify's (playlists + Liked Songs), plus Downloads. */
const SPOTIFY_LIBRARY: NavItem[] = [
  { to: '/library/playlists', label: 'All Playlists', Icon: SongsIcon },
  { to: '/library/songs', label: 'Liked Songs', Icon: RecentlyAddedIcon },
  { to: '/downloads', label: 'Downloads', Icon: DownloadsNavIcon },
];

// A sidebar row; NavLink sets aria-current on the page's own row.
const item =
  'group flex h-9 [app-region:no-drag] [&>*]:pointer-events-none items-center gap-2.5 mb-0.5 px-2.5 py-1 rounded-[11px] type-body-reduced text-primary transition-[background-color] duration-150 hover:bg-quinary aria-[current=page]:bg-[color-mix(in_srgb,var(--systemPrimary)_10%,transparent)]';
// Apple's glyphs, drawn at 24px (their 24-unit box), which the user preferred to Apple's own 28px.
const icon =
  'inline-grid size-6 flex-none place-items-center transition-colors duration-200 [color:var(--artist-icon,var(--systemPrimary))] group-aria-[current=page]:[color:var(--artist-icon,var(--keyColor))]';
const navLabel = 'nav-label min-w-0 truncate';
// "Library", "Playlists" (report §1: 12px/15px 600, secondary, padding 4px 8px).
const sectionHeader = 'nav-section mt-4 px-2 py-1 type-callout-emphasized text-secondary';
const list = 'flex flex-col';

function SectionNavLink({
  to,
  end,
  className,
  onNavigate,
  children,
}: {
  to: string;
  end?: boolean;
  className: string;
  onNavigate: () => void;
  children: React.ReactNode;
}) {
  const location = useLocation();
  const target = to === '/search' && location.pathname !== '/search' ? getLastSearchHref() : to;
  const targetPath = target.split(/[?#]/)[0] ?? target;
  const sameHref = `${location.pathname}${location.search}` === target;

  return (
    <PrefetchNavLink
      to={target}
      end={end}
      state={{ restoreScroll: true }}
      className={className}
      onClick={(e: MouseEvent<HTMLAnchorElement>) => {
        if (sameHref) {
          e.preventDefault();
          scrollPageToTop();
          if (targetPath === '/search') {
            document.querySelector<HTMLInputElement>('main input[type="search"]')?.focus();
          }
        }
        onNavigate();
      }}
    >
      {children}
    </PrefetchNavLink>
  );
}

function NavList({ items, onNavigate }: { items: NavItem[]; onNavigate: () => void }) {
  return (
    <ul className={list}>
      {items.map(({ to, label, Icon }) => (
        <li key={to}>
          <SectionNavLink to={to} className={item} onNavigate={onNavigate}>
            <Icon size={24} className={icon} />
            <span className={navLabel}>{label}</span>
          </SectionNavLink>
        </li>
      ))}
    </ul>
  );
}

/** Library and Playlists (report §1), once YouTube requests are made as the user. */
function LibraryNav({ onNavigate }: { onNavigate: () => void }) {
  const playlists = useLibraryPlaylists();
  const activeSource = usePlayer((s) => (s.nowPlaying ? (s.queue[s.index]?.source ?? null) : null));
  const playing = usePlayer((s) => s.status === 'playing' || s.status === 'buffering');
  return (
    <>
      <h2 className={sectionHeader}>Library</h2>
      <NavList items={LIBRARY} onNavigate={onNavigate} />
      <h2 className={sectionHeader}>Playlists</h2>
      <ul className={list}>
        <li>
          <SectionNavLink to="/library/playlists" className={item} onNavigate={onNavigate}>
            <AllPlaylistsIcon size={24} className={icon} />
            <span className={navLabel}>{LIBRARY_SECTIONS.playlists.title}</span>
          </SectionNavLink>
        </li>
        {playlists.data?.map((playlist) => {
          const isCurrent = isQueueSourceCurrent(activeSource, 'playlist', playlist.id);
          return (
            <li key={playlist.id}>
              <SectionNavLink to={hrefFor(playlist) ?? '/library/playlists'} className={item} onNavigate={onNavigate}>
                <span className={playlist.thumbnail ? 'size-6 flex-none overflow-hidden rounded-[6px]' : icon}>
                  {playlist.thumbnail ? (
                    <Artwork src={playlist.thumbnail} displayWidth={48} radius="6px" />
                  ) : (
                    <ListMusic size={17} strokeWidth={1.8} />
                  )}
                </span>
                <span className={navLabel}>{playlist.title}</span>
                {isCurrent && (
                  <PlayingIndicator
                    playing={playing}
                    plate={false}
                    className="ml-auto shrink-0 [color:var(--artist-icon,var(--keyColor))]"
                  />
                )}
              </SectionNavLink>
            </li>
          );
        })}
      </ul>
    </>
  );
}

/** Spotify's playlists; signed out, the section still shows the way in. */
function SpotifyNav({ onNavigate }: { onNavigate: () => void }) {
  const signedIn = useSpotifySignedIn();
  const playlists = useSpotifyPlaylists();
  const activeSource = usePlayer((s) => (s.nowPlaying ? (s.queue[s.index]?.source ?? null) : null));
  const playing = usePlayer((s) => s.status === 'playing' || s.status === 'buffering');
  return (
    <>
      <h2 className={sectionHeader}>Spotify</h2>
      <ul className={list}>
        <li>
          <SectionNavLink to="/spotify" end className={item} onNavigate={onNavigate}>
            <SpotifyIcon size={24} className={icon} />
            <span className={navLabel}>{signedIn ? 'All Spotify Playlists' : 'Sign in to Spotify'}</span>
          </SectionNavLink>
        </li>
        {playlists.data?.map((playlist) => {
          const isCurrent = isQueueSourceCurrent(activeSource, 'spotify-playlist', playlist.id);
          return (
            <li key={playlist.id}>
              <SectionNavLink to={`/spotify/playlist/${encodeURIComponent(playlist.id)}`} className={item} onNavigate={onNavigate}>
                <span className={icon}>
                  <ListMusic size={17} strokeWidth={1.8} />
                </span>
                <span className={navLabel}>{playlist.name}</span>
                {isCurrent && (
                  <PlayingIndicator
                    playing={playing}
                    plate={false}
                    className="ml-auto shrink-0 [color:var(--artist-icon,var(--keyColor))]"
                  />
                )}
              </SectionNavLink>
            </li>
          );
        })}
      </ul>
    </>
  );
}

/**
 * macOS draws its own window buttons (the traffic lights) at the top-left of
 * the window, at desktop/src/main.ts's trafficLightPosition; the sidebar
 * keeps that strip clear, and draggable, so the logo sits below them.
 */
const MAC_TRAFFIC_LIGHTS = desktop?.platform === 'darwin';

/** The left glass sidebar (report §1). */
export function Sidebar() {
  const location = useLocation();
  const navigate = useNavigate();
  const drawerOpen = useUi((s) => s.drawerOpen);
  const collapsed = useUi((s) => s.sidebarCollapsed);
  const toggleCollapsed = useUi((s) => s.toggleSidebarCollapsed);
  const setDrawerOpen = useUi((s) => s.setDrawerOpen);
  const update = useExtensionUpdate();
  const softwareUpdate = useSoftwareUpdate();
  const signedIn = useSignedIn();
  const catalogue = useCatalogueActive();
  const close = () => setDrawerOpen(false);
  const inSettings = isSettingsPath(location.pathname);

  return (
    <>
      {/* Below 484px the sidebar is a drawer opened from the top bar's menu button. */}
      <nav
        className="glass-pill absolute inset-y-0 left-0 text-primary opacity-100 visible z-(--z-web-chrome) flex w-(--web-navigation-width) flex-col overflow-hidden rounded-r-[22px] shadow-none! transition-[width] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] will-change-[width] [contain:layout_style] after:shadow-[inset_-1px_0_0_var(--glassMaterialInnerStroke)]! max-sm:w-[min(280px,100vw)] max-sm:-translate-x-full max-sm:transition-transform max-sm:duration-(--duration-panel) max-sm:ease-panel max-sm:will-change-transform max-sm:data-[open=true]:translate-none"
        data-open={drawerOpen}
        data-collapsed={collapsed}
        style={{ WebkitAppRegion: 'no-drag' } as CSSProperties}
        aria-label="Main"
      >
        {MAC_TRAFFIC_LIGHTS && (
          <div className="relative z-1 h-10 flex-none" data-drag-region style={{ WebkitAppRegion: 'drag' } as CSSProperties} aria-hidden="true" />
        )}
        {/* Collapsed rail is 76px: the wordmark alone is ~78px wide at size 24,
            so side-by-side it pushed the expand button past the rail's edge,
            where overflow-hidden clipped it away — collapse was one-way.
            Stacked (small wordmark over the button) both stay inside. */}
        <div
          className={
            collapsed
              ? 'relative z-1 flex flex-col items-center justify-center gap-1.5 px-2 py-2.5'
              : `relative z-1 flex items-center px-4.5 ${MAC_TRAFFIC_LIGHTS ? 'h-12' : 'mt-1 h-15'}`
          }
          data-drag-region
          style={{ WebkitAppRegion: 'drag' } as CSSProperties}
        >
          <PrefetchLink
            to="/home"
            state={{ restoreScroll: true }}
            className="inline-flex items-center gap-2 rounded-[6px] [app-region:no-drag] [&>*]:pointer-events-none"
            aria-label="wavr, Home"
            onClick={(e) => {
              if (location.pathname === '/home') {
                e.preventDefault();
                scrollPageToTop();
              }
              close();
            }}
          >
            {/* White on dark, as Apple's own wordmark; tints to the artist's colour on artist pages while leaving the text primary. */}
            <LogoMark size={collapsed ? 13 : 24} className="transition-colors duration-200 [color:var(--artist-icon,var(--systemPrimary))]" />
          </PrefetchLink>
          <button
            type="button"
            className={`${collapsed ? '' : 'ml-auto'} grid size-8 flex-none cursor-pointer place-items-center rounded-nav [app-region:no-drag] [&>*]:pointer-events-none text-secondary hover:bg-quinary hover:text-primary max-sm:hidden`}
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            aria-expanded={!collapsed}
            title={collapsed ? 'Expand sidebar (Ctrl+B)' : 'Collapse sidebar (Ctrl+B)'}
            onClick={toggleCollapsed}
          >
            {collapsed ? <PanelLeftOpen size={17} /> : <PanelLeftClose size={17} />}
          </button>
        </div>
        <div className="relative z-1 min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-1 [mask-image:linear-gradient(180deg,transparent_0%,#000_10px,#000_calc(100%-12px),transparent_100%)] [scrollbar-width:none]">
          <NavList items={PRIMARY} onNavigate={close} />
          {catalogue ? (
            <>
              <h2 className={sectionHeader}>Library</h2>
              <NavList items={SPOTIFY_LIBRARY} onNavigate={close} />
            </>
          ) : signedIn ? (
            <LibraryNav onNavigate={close} />
          ) : (
            <>
              <h2 className={sectionHeader}>Library</h2>
              <NavList items={DOWNLOADS_ONLY} onNavigate={close} />
            </>
          )}
          <SpotifyNav onNavigate={close} />
        </div>
        <div className="relative z-1 flex flex-col gap-2 px-3 pt-2.5 pb-4">
          {!config.desktop && (
            <SectionNavLink to="/extension" className={item} onNavigate={close}>
              {/* Chrome's own toolbar glyph for extensions (Material "extension"). */}
              <span className={icon}>
                <MdOutlineExtension size={18} />
              </span>
              <span className={navLabel}>wavr Extension</span>
              {update.state === 'available' && (
                <span className="ml-auto rounded-[10px] bg-key px-[7px] py-0.5 type-subhead-emphasized text-(--wavr-on-accent)" title={`Version ${update.latest.version} is available`}>
                  Update
                </span>
              )}
            </SectionNavLink>
          )}
          {config.desktop && softwareUpdate?.available && (
            <button type="button" className={`${item} w-full text-left`} onClick={openUpdateDialog}>
              <span className={icon}>
                <CircleArrowDown size={18} />
              </span>
              <span className={navLabel}>
                {softwareUpdate.download.state === 'ready'
                  ? 'Install Update'
                  : softwareUpdate.download.state === 'downloading'
                    ? 'Downloading Update…'
                    : 'Software Update'}
              </span>
              <span className="ml-auto rounded-[10px] bg-key px-[7px] py-0.5 type-subhead-emphasized text-(--wavr-on-accent)" title={`wavr ${softwareUpdate.available.version} is available`}>
                {softwareUpdate.available.version}
              </span>
            </button>
          )}
          {!config.desktop && <AccountButton />}
          <div className={collapsed ? 'flex flex-col items-center gap-2' : 'flex items-center justify-between gap-2'}>
            {config.desktop ? (
              <div className={collapsed ? 'w-full min-w-0' : 'min-w-0 flex-1'}>
                <AccountButton />
              </div>
            ) : (
              <a className="inline-flex items-center gap-1 ps-1 [app-region:no-drag] [&>*]:pointer-events-none type-callout text-primary hover:underline" href={config.androidAppUrl} target="_blank" rel="noreferrer">
                <span>Get the Android app</span>
                <ArrowUpRight size={14} strokeWidth={2} className="transition-colors duration-200 [color:var(--artist-icon,currentColor)]" />
              </a>
            )}
            <PrefetchNavLink
              to="/settings"
              className="grid size-7 flex-none place-items-center rounded-nav [app-region:no-drag] [&>*]:pointer-events-none text-secondary hover:bg-quinary hover:text-primary aria-[current=page]:bg-quinary aria-[current=page]:text-primary"
              aria-label={inSettings ? 'Close Settings' : 'Settings'}
              title={inSettings ? 'Back to previous page' : 'Settings'}
              onClick={(e) => {
                if (inSettings) {
                  e.preventDefault();
                  navigate(getLastNonSettingsHref(), { state: { restoreScroll: true } });
                }
                close();
              }}
            >
              <Settings size={17} strokeWidth={1.9} className="transition-colors duration-200 [color:var(--artist-icon,currentColor)]" />
            </PrefetchNavLink>
          </div>
        </div>
      </nav>
      {drawerOpen && <div className="absolute inset-0 z-[calc(var(--z-web-chrome)-1)] hidden bg-scrim max-sm:block" onClick={close} aria-hidden="true" />}
    </>
  );
}
