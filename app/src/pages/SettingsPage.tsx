import { useEffect, useState, type ComponentType, type ReactNode } from 'react';
import { ChevronRight, Download, ExternalLink, Laptop, Monitor, Palette, PlayCircle, Puzzle, Search, User, Users, Video, X } from 'lucide-react';
import { LogoMark } from '@/components/icons/LogoMark';
import { ensureAddonsLoaded, useAddons } from '@/addons/store';
import { config } from '@/config';
import { desktop } from '@/desktop';
import { PageHeader } from '@/components/PageHeader';
import { PrefetchLink } from '@/components/PrefetchLink';
import { useParty } from '@/party/useParty';
import { useConnect } from '@/connect/session';
import { useSoftwareUpdate } from '@/shell/softwareUpdate';
import { VersionNotesDialog } from '@/shell/VersionNotesDialog';
import { settingsUi } from './settingsStyles';
import { PlaybackSourceRow } from './PlaybackSourceRow';

export function Glyph({ Icon, color, ink }: { Icon: ComponentType<{ size?: number }>; color: string; ink?: string }) {
  return (
    <span className={settingsUi.integrationIcon} style={{ backgroundColor: color, ...(ink && { color: ink }) }}>
      <Icon size={15} />
    </span>
  );
}

export function LinkRow({ to, icon, title, value }: { to: string; icon?: ReactNode; title: string; value?: string | null }) {
  return (
    <PrefetchLink to={to} className={`${icon ? settingsUi.integration : settingsUi.integrationPlain} ${settingsUi.linkRow}`}>
      {icon}
      <span className={settingsUi.integrationName}>{title}</span>
      <span className={settingsUi.value}>
        {value}
        <ChevronRight size={16} />
      </span>
    </PrefetchLink>
  );
}

/** A grouped card of navigation rows. */
function Card({ children, className = 'mb-4' }: { children: ReactNode; className?: string }) {
  return <section className={`${settingsUi.group} ${className}`.trim()}>{children}</section>;
}

/** Settings -> Addons, with how many are on. */
function AddonsLinkRow() {
  const sources = useAddons((s) => s.sources);
  const loaded = useAddons((s) => s.loaded);
  useEffect(() => void ensureAddonsLoaded(), []);
  const on = sources.filter((s) => s.enabled).length;
  const value = !loaded ? null : sources.length === 0 ? 'None' : on === 1 ? '1 on' : `${on} on`;
  return <LinkRow to="/settings/addons" icon={<Puzzle size={20} />} title="Addons" value={value} />;
}

/** Settings -> Connect to Phone, under Listen Together as on the phone. */
function ConnectLinkRow() {
  const snapshot = useConnect((s) => s.snapshot);
  const connected = snapshot?.devices.filter((d) => d.connected) ?? [];
  const value = !snapshot?.enabled
    ? 'Off'
    : connected.length
      ? `Connected to ${connected.map((d) => d.name).join(', ')}`
      : 'Play on your phone over Wi-Fi, hotspot or USB';
  return <LinkRow to="/settings/connect" icon={<Laptop size={20} />} title="Connect to Phone" value={value} />;
}

const DESKTOP_DETAIL = desktop?.platform === 'darwin' ? 'Menu bar' : 'System tray';
const DEVELOPER_HREF = 'https://github.com/flamex111';
const DESKTOP_DEVELOPER_HREF = 'https://github.com/flamex111';
const COLOPHON_LINKS = [
  { label: 'GitHub', href: 'https://github.com/flamex111/wavr-desktop' },
  { label: 'Developer', href: desktop || config.desktop ? DESKTOP_DEVELOPER_HREF : DEVELOPER_HREF },
  { label: 'Discord', href: 'https://discord.gg/s6CJGHwfEP' },
] as const;
const CONTRIBUTORS = [
  { label: 'flamex111', href: 'https://github.com/flamex111' },
  { label: 'ftgamer2', href: 'https://github.com/ftgamer2' },
] as const;

/** Main settings page, mirroring the Android SettingsSheet layout. */
export default function SettingsPage() {
  const party = useParty();
  // The desktop app's own version (from the main process); null on the web.
  const appVersion = useSoftwareUpdate()?.currentVersion ?? null;
  const [notesOpen, setNotesOpen] = useState(false);
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();
  // Search by what a setting is called inside its page, not only the row
  // title: "blur" and "theme" live under Appearance, "automix"/"karaoke"
  // under Playback, and so on. (match() used to test title.includes(q),
  // so those searches found nothing.)
  const match = (...keywords: string[]) =>
    !q || keywords.some((keyword) => keyword.toLowerCase().includes(q) || q.includes(keyword.toLowerCase()));
  const accountMatch = match('Accounts', 'Account & Integrations', 'Spotify', 'Discord', 'Login', 'Sign in');
  const listenTogetherMatch = match('Listen Together', 'Party');
  const addonsMatch =
    config.desktop && match('Addons', 'Sources', 'Monochrome', 'Tidal', 'Qobuz', 'Lossless', 'Extensions');
  const desktopMatch = config.desktop && match('Desktop', 'Tray', 'Menu Bar', 'Mini Player', 'Window', 'Startup');
  const playbackMatch = match(
    'Playback', 'Autoplay', 'Crossfade', 'Automix', 'Karaoke', 'Models', 'Download Models',
    'Bit-Perfect', 'Bit Perfect', 'DAC', 'WASAPI', 'Volume', 'Stats for Nerds',
  );
  const downloadsMatch = match('Downloads', 'Offline', 'Storage');
  const contentMatch = match('Content Preference', 'Music-only', 'Video');
  const appearanceMatch = match(
    'Appearance', 'Theme', 'Dark', 'Light', 'Glass', 'Blur', 'Glass Blur', 'Transparency',
    'Album Art', 'Animated Artwork', 'Canvas', 'Lyrics', 'Full Screen Theme',
  );
  const generalMatch =
    addonsMatch || desktopMatch || playbackMatch || downloadsMatch || contentMatch || appearanceMatch;
  const connectMatch = config.desktop && match('Connect to Phone', 'Phone', 'Wi-Fi');
  const anyMatch = accountMatch || listenTogetherMatch || connectMatch || generalMatch;

  return (
    <div className={settingsUi.centered}>
      <PageHeader title="Settings" />
      <div className={settingsUi.body}>
        <div className="relative mb-3">
          <form className="relative flex items-center" role="search" onSubmit={(e) => e.preventDefault()}>
            <Search size={15} strokeWidth={2.4} className="pointer-events-none absolute left-2.5 text-secondary" aria-hidden="true" />
            <input
              className="h-[38px] w-full rounded-pill border border-search-border bg-page pt-1.5 pr-[30px] pb-[5px] pl-7 type-body text-primary placeholder:text-tertiary [&::-webkit-search-cancel-button]:hidden"
              type="search"
              value={query}
              placeholder="Search settings"
              aria-label="Search settings"
              autoComplete="off"
              spellCheck={false}
              onChange={(e) => setQuery(e.currentTarget.value)}
            />
            {query && (
              <button
                type="button"
                className="absolute right-[9px] grid size-4 place-items-center rounded-full bg-tertiary text-page"
                aria-label="Clear"
                onClick={() => setQuery('')}
              >
                <X size={12} strokeWidth={3} />
              </button>
            )}
          </form>
        </div>

        {/* Accounts */}
        {(accountMatch || listenTogetherMatch || connectMatch) && (
          <>
            <h2 className={settingsUi.sectionHeaderFirst}>Accounts</h2>
            <Card>
              {accountMatch && (
                <LinkRow to="/settings/account" icon={<User size={20} />} title="Account & Integrations" value="Spotify, Discord and more" />
              )}
              {listenTogetherMatch && (
                <LinkRow to="/settings/listen-together" icon={<Users size={20} />} title="Listen Together" value={party.code ? `In party ${party.code}` : 'Listen in sync with friends'} />
              )}
              {connectMatch && <ConnectLinkRow />}
            </Card>
          </>
        )}

        {/* General settings */}
        {generalMatch && (
          <Card>
            {addonsMatch && <AddonsLinkRow />}
            {addonsMatch && <PlaybackSourceRow />}
            {downloadsMatch && (
              <LinkRow to="/settings/downloads" icon={<Download size={20} />} title="Downloads" value="Offline playback" />
            )}
            {playbackMatch && (
              <LinkRow to="/settings/playback" icon={<PlayCircle size={20} />} title="Playback" value="Autoplay, crossfade, Automix" />
            )}
            {contentMatch && (
              <LinkRow to="/settings/content" icon={<Video size={20} />} title="Content Preference" value="Music-only playback" />
            )}
            {appearanceMatch && (
              <LinkRow to="/settings/appearance" icon={<Palette size={20} />} title="Appearance" value="Theme, glass blur and artwork" />
            )}
            {desktopMatch && (
              <LinkRow to="/settings/desktop" icon={<Monitor size={20} />} title="Desktop" value={DESKTOP_DETAIL} />
            )}
          </Card>
        )}

        {q && !anyMatch && (
          <p className="py-10 text-center type-body text-secondary">No settings match “{query.trim()}”</p>
        )}

        {!q && (
          <footer className={`mt-6 mb-2 ${settingsUi.group} px-5 py-4`}>
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="flex min-w-0 items-center gap-3">
                <div className="flex items-center gap-2.5">
                  <LogoMark size={20} className="text-primary" />
                  {appVersion ? (
                    <button
                      type="button"
                      onClick={() => setNotesOpen(true)}
                      className="cursor-pointer rounded-pill border border-white/12 bg-white/8 px-2.5 py-0.5 type-footnote font-medium text-secondary tabular-nums transition-[background-color,color,border-color] duration-150 hover:border-white/22 hover:bg-white/14 hover:text-primary"
                      title="What’s new in this version"
                    >
                      v{appVersion}
                    </button>
                  ) : null}
                </div>
                <span className="h-3.5 w-px bg-white/12 max-sm:hidden" aria-hidden="true" />
                <span className="type-callout text-secondary max-sm:hidden">by flamex111</span>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {COLOPHON_LINKS.map((link) => (
                  <a
                    key={link.label}
                    href={link.href}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex h-8 items-center gap-1.5 rounded-pill border border-white/12 bg-white/6 px-3.5 type-callout-emphasized text-primary transition-[background-color,border-color,transform] duration-150 ease-out hover:-translate-y-px hover:border-white/22 hover:bg-white/12 active:scale-[0.97]"
                    onClick={(e) => {
                      if (desktop?.openExternal) {
                        e.preventDefault();
                        desktop.openExternal(link.href);
                      }
                    }}
                  >
                    <span>{link.label}</span>
                    <ExternalLink size={12} strokeWidth={2.2} className="text-secondary" aria-hidden="true" />
                  </a>
                ))}
                <a
                  href="https://www.instagram.com/ftgamerv2/"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex h-8 items-center gap-1.5 rounded-pill border border-white/12 bg-white/6 px-3.5 type-callout-emphasized text-primary transition-[background-color,border-color,transform] duration-150 ease-out hover:-translate-y-px hover:border-white/22 hover:bg-white/12 active:scale-[0.97]"
                  onClick={(e) => {
                    if (desktop?.openExternal) {
                      e.preventDefault();
                      desktop.openExternal('https://www.instagram.com/ftgamerv2/');
                    }
                  }}
                >
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="text-secondary">
                    <rect x="2" y="2" width="20" height="20" rx="5" ry="5" />
                    <path d="M16 11.37A4 4 0 1 1 12.63 8 4 4 0 0 1 16 11.37z" />
                    <line x1="17.5" y1="6.5" x2="17.51" y2="6.5" />
                  </svg>
                  <span>@ftgamerv2</span>
                </a>
              </div>
            </div>

            <div className="mt-3.5 flex flex-wrap items-center justify-between gap-2.5 border-t border-white/10 pt-3.5">
              <span className="type-callout text-secondary">Contributors</span>
              <div className="flex flex-wrap items-center gap-2">
                {CONTRIBUTORS.map((person) => (
                  <a
                    key={person.label}
                    href={person.href}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex h-7 items-center rounded-pill border border-white/10 bg-white/5 px-3 type-callout-medium text-primary transition-[background-color,border-color,color] duration-150 hover:border-white/22 hover:bg-white/12"
                    onClick={(e) => {
                      if (desktop?.openExternal) {
                        e.preventDefault();
                        desktop.openExternal(person.href);
                      }
                    }}
                  >
                    @{person.label}
                  </a>
                ))}
              </div>
            </div>
          </footer>
        )}
      </div>
      {notesOpen && appVersion && <VersionNotesDialog version={appVersion} onClose={() => setNotesOpen(false)} />}
    </div>
  );
}
