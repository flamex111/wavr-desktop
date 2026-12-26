import { Search, X } from 'lucide-react';
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { config } from '@/config';
import { loadRecentSearches, recordRecentSearch } from '@/data/recentSearches';
import { useSuggestions } from '@/data/music/queries';
import { warmSpotifySearch } from '@/data/spotify/api';
import { useCatalogueActive } from '@/data/spotify/catalogue';
import { useSpotifySearch } from '@/data/spotify/queries';

/**
 * The prominent search bar across the top of the window (every page but
 * Search itself, which has the same field in its sticky header). Typing
 * starts suggestions at once (Krishna, 25 Dec: letter likhte hi, Enter
 * nahi); Enter, the magnifier, or a picked suggestion goes to Search.
 * Ctrl/⌘+K, Ctrl/⌘+F and "/" focus
 * it (useKeyboardShortcuts finds the first search field).
 */
export function TopSearchBar() {
  const location = useLocation();
  const navigate = useNavigate();
  const [value, setValue] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const input = useRef<HTMLInputElement>(null);
  const catalogue = useCatalogueActive();
  // Instant per letter, max 2 in flight, latest pending (Spotishit
  // gate inside the hooks). Spotify mode suggests from Spotify's light
  // searchSuggestions, not YouTube's completions.
  const suggestions = useSuggestions(!catalogue && open ? value : '');
  const spotify = useSpotifySearch(catalogue && open ? value : '', true);
  const [recents, setRecents] = useState<string[]>([]);
  const options = value.trim()
    ? (catalogue
        ? [
            ...(spotify.data?.tracks ?? []).map((t) => t.title),
            ...(spotify.data?.artists ?? []).map((a) => a.title),
            ...(spotify.data?.albums ?? []).map((a) => a.title),
          ]
        : [
            ...(suggestions.data?.queries ?? []).map((q) => q.text),
            ...(suggestions.data?.items ?? []).map((item) => item.title),
          ]
      ).filter((text, i, all) => all.indexOf(text) === i).slice(0, 8)
    : recents;
  const showList = open && options.length > 0;

  // Coming back from a search, the bar still says what was searched.
  const searched = location.pathname === '/search' ? (new URLSearchParams(location.search).get('q') ?? '') : null;
  useEffect(() => {
    if (searched !== null) setValue(searched);
  }, [searched]);

  if (location.pathname === '/search') return null;

  const submit = (picked?: string) => {
    const query = (picked ?? value).trim();
    setOpen(false);
    setActive(-1);
    if (query) recordRecentSearch(query);
    navigate(query ? `/search?q=${encodeURIComponent(query)}&full=1` : '/search');
  };

  return (
    <div
      className={`pointer-events-none fixed top-3 left-(--web-navigation-width) z-(--z-web-chrome) flex justify-center px-6 max-sm:hidden ${
        config.desktop ? 'right-44' : 'right-6'
      }`}
      style={{ WebkitAppRegion: 'no-drag' } as CSSProperties}
    >
      <form
        role="search"
        className="pointer-events-auto relative w-[min(560px,100%)] [app-region:no-drag] [&_*]:[app-region:no-drag]"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <button
          type="submit"
          aria-label="Search"
          className="absolute top-1/2 left-2 grid size-7 -translate-y-1/2 cursor-pointer place-items-center rounded-full text-secondary transition-colors hover:bg-quinary hover:text-primary"
        >
          <Search size={16} strokeWidth={2.4} aria-hidden="true" />
        </button>
        <input
          ref={input}
          type="search"
          value={value}
          onChange={(event) => {
            setValue(event.target.value);
            setOpen(true);
            setActive(-1);
          }}
          onFocus={() => {
            setRecents(loadRecentSearches());
            if (catalogue) warmSpotifySearch();
            setOpen(true);
          }}
          onBlur={() => setTimeout(() => setOpen(false), 120)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              setOpen(false);
              setValue('');
              input.current?.blur();
            } else if (event.key === 'ArrowDown') {
              event.preventDefault();
              setActive((i) => Math.min(i + 1, options.length - 1));
            } else if (event.key === 'ArrowUp') {
              event.preventDefault();
              setActive((i) => Math.max(i - 1, -1));
            } else if (event.key === 'Enter' && active >= 0 && options[active]) {
              event.preventDefault();
              submit(options[active]);
            }
          }}
          placeholder="Search artists, songs, albums…"
          aria-label="Search"
          autoComplete="off"
          spellCheck={false}
          className="h-11 w-full rounded-pill border border-white/14 bg-(--wavr-glass-background) pr-10 pl-11 type-body text-primary shadow-[0_10px_30px_rgb(0_0_0/0.24),inset_0_0.5px_0_rgb(255_255_255/0.2)] outline-none [backdrop-filter:saturate(1.9)_blur(var(--wavr-glass-blur))] transition-[box-shadow,border-color,background-color] duration-200 placeholder:text-tertiary focus:border-white/25 focus:shadow-[0_12px_34px_rgb(0_0_0/0.32),0_0_0_2px_color-mix(in_srgb,var(--keyColor)_55%,transparent)] [&::-webkit-search-cancel-button]:hidden"
        />
        {value && (
          <button
            type="button"
            aria-label="Clear search"
            className="absolute top-1/2 right-2.5 grid size-6 -translate-y-1/2 cursor-pointer place-items-center rounded-full bg-tertiary text-page"
            onClick={() => {
              setValue('');
              input.current?.focus();
            }}
          >
            <X size={13} strokeWidth={3} />
          </button>
        )}
        {showList && (
          <ul
            role="listbox"
            aria-label="Search suggestions"
            className="absolute top-[calc(100%+6px)] left-0 z-(--z-contextual-menus) w-full overflow-hidden rounded-[14px] border border-white/14 bg-(--wavr-glass-background) py-1.5 shadow-[0_18px_50px_rgb(0_0_0/0.45)] [backdrop-filter:saturate(1.9)_blur(var(--wavr-glass-blur))]"
          >
            {options.map((text, i) => (
              <li key={text} role="option" aria-selected={i === active}>
                <button
                  type="button"
                  className={`flex w-full items-center gap-2.5 px-4 py-2 text-left type-body ${i === active ? 'bg-quinary text-primary' : 'text-secondary hover:bg-quinary hover:text-primary'}`}
                  onMouseDown={(event) => event.preventDefault()}
                  onMouseEnter={() => setActive(i)}
                  onClick={() => submit(text)}
                >
                  <Search size={14} strokeWidth={2.4} aria-hidden="true" className="flex-none" />
                  <span className="truncate">{text}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </form>
    </div>
  );
}
