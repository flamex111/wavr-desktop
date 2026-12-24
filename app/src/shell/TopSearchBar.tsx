import { Search, X } from 'lucide-react';
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { config } from '@/config';
import { recordRecentSearch } from '@/data/recentSearches';

/**
 * The prominent search bar across the top of the window (every page but
 * Search itself, which has the same field in its sticky header). Enter — or
 * the magnifier — goes to Search with the query; typing alone never yanks
 * the listener off the page they are on. Ctrl/⌘+K, Ctrl/⌘+F and "/" focus
 * it (useKeyboardShortcuts finds the first search field).
 */
export function TopSearchBar() {
  const location = useLocation();
  const navigate = useNavigate();
  const [value, setValue] = useState('');
  const input = useRef<HTMLInputElement>(null);

  // Coming back from a search, the bar still says what was searched.
  const searched = location.pathname === '/search' ? (new URLSearchParams(location.search).get('q') ?? '') : null;
  useEffect(() => {
    if (searched !== null) setValue(searched);
  }, [searched]);

  if (location.pathname === '/search') return null;

  const submit = () => {
    const query = value.trim();
    if (query) recordRecentSearch(query);
    navigate(query ? `/search?q=${encodeURIComponent(query)}` : '/search');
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
          onChange={(event) => setValue(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              setValue('');
              input.current?.blur();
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
      </form>
    </div>
  );
}
