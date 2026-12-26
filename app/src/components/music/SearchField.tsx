import { Search, X } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { useSuggestions } from '@/data/music/queries';
import { recordRecentSearch } from '@/data/recentSearches';
import { preloadRoute } from '@/pageRegistry';
import { useCatalogueActive } from '@/data/spotify/catalogue';
import { useSpotifySearch } from '@/data/spotify/queries';
import { warmSpotifySearch } from '@/data/spotify/api';
import type { MusicItem } from '@/data/music/types';
import { Artwork } from './Artwork';
import { hrefFor } from './links';
import { playTrack, toTrack } from './play';
import { TrackMenu } from './TrackMenu';

type Option = { kind: 'query'; text: string; typed: string; rest: string } | { kind: 'item'; item: MusicItem };

/**
 * The centred search field and its suggestions (report §6): a pill field, and
 * a glass dropdown of completions, then artist, album and song suggestions.
 * Arrow keys move through it; Enter picks; Escape closes.
 */
export function SearchField({
  initial,
  onSearch,
}: {
  initial: string;
  /** full = a committed search (Enter / picked suggestion), not typing. */
  onSearch: (query: string, full?: boolean) => void;
}) {
  const [value, setValue] = useState(initial);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const input = useRef<HTMLInputElement>(null);
  const listId = useId();
  const navigate = useNavigate();
  const catalogue = useCatalogueActive();
  // Spotishit typing (credit to Spotishit by obeliskbots, with
  // permission; mechanism reimplemented): NO debounce — every letter
  // emits at once, and the max-2 gate in useSpotifySearch /
  // useSuggestions collapses the backlog to the latest text. In
  // Spotify mode the dropdown reads the SAME fast search the page
  // shows (one request, deduped by query key); it used to also fire
  // YouTube suggestions, the wrong catalogue and a second load.
  const suggestions = useSuggestions(!catalogue && open ? value : '');
  const spotify = useSpotifySearch(catalogue && open ? value : '', true);
  const lastEmittedRef = useRef<string | null>(null);
  const emitSearch = useCallback((q: string, full = false) => {
    lastEmittedRef.current = q.trim();
    onSearchRef.current(q, full);
  }, []);
  const onSearchRef = useRef(onSearch); onSearchRef.current = onSearch;
  // A suggestion's track menu takes focus when it opens (Menu focuses its
  // first item), which would otherwise read as the field blurring and close
  // the dropdown under the open menu. While a menu is open the blur close is
  // held off; when the menu closes, its pick is done, so the dropdown
  // closes with it.
  const menuOpen = useRef(false);
  const onMenuOpenChange = useCallback((isOpen: boolean) => {
    const wasOpen = menuOpen.current;
    menuOpen.current = isOpen;
    if (!isOpen && wasOpen) setOpen(false);
  }, []);

  // Only sync URL -> input for external changes (e.g. clicking a recent search
  // or browser Back/Forward). Never overwrite the user's live typing/backspace
  // with the delayed echo of our own debounced onSearch call.
  useEffect(() => {
    const next = initial.trim();
    if (lastEmittedRef.current !== null && next === lastEmittedRef.current) {
      lastEmittedRef.current = null;
      return;
    }
    if (document.activeElement === input.current) return;
    setValue(initial);
  }, [initial]);

  const options: Option[] = catalogue
    ? [
        ...(value.trim() ? [{ kind: 'query' as const, text: value.trim(), typed: value.trim(), rest: '' }] : []),
        ...(spotify.data?.artists ?? []).slice(0, 3).map((a) => ({
          kind: 'item' as const,
          item: {
            kind: 'spotify-artist' as const,
            id: a.id,
            title: a.title,
            subtitle: 'Artist',
            artists: [],
            album: null,
            thumbnail: a.imageUrl,
            wide: false,
            durationSec: null,
            explicit: false,
          },
        })),
        ...(spotify.data?.tracks ?? []).slice(0, 5).map((t) => ({
          kind: 'item' as const,
          item: {
            kind: 'song' as const,
            id: `sp:${t.id}`,
            title: t.title,
            subtitle: t.artist ? `Song · ${t.artist}` : 'Song',
            artists: t.artist ? [{ id: null, name: t.artist }] : [],
            album: t.album ? { id: null, name: t.album } : null,
            thumbnail: t.imageUrl,
            wide: false,
            durationSec: t.durationMs > 0 ? Math.round(t.durationMs / 1000) : null,
            explicit: false,
          },
        })),
        ...(spotify.data?.albums ?? []).slice(0, 2).map((a) => ({
          kind: 'item' as const,
          item: {
            kind: 'spotify-album' as const,
            id: a.id,
            title: a.title,
            subtitle: a.subtitle ? `Album · ${a.subtitle}` : 'Album',
            artists: [],
            album: null,
            thumbnail: a.imageUrl,
            wide: false,
            durationSec: null,
            explicit: false,
          },
        })),
      ]
    : [
        ...(suggestions.data?.queries ?? []).map((q) => ({ kind: 'query' as const, ...q })),
        ...(suggestions.data?.items ?? []).map((item) => ({ kind: 'item' as const, item })),
      ];
  const showList = open && value.trim().length > 0 && options.length > 0;

  const pick = (option: Option | undefined) => {
    if (menuOpen.current) return;
    setOpen(false);
    setActive(-1);
    if (!option) {
      recordRecentSearch(value);
      return emitSearch(value.trim(), true);
    }
    if (option.kind === 'query') {
      recordRecentSearch(option.text);
      setValue(option.text);
      return emitSearch(option.text, true);
    }
    recordRecentSearch(value);
    const href = hrefFor(option.item);
    if (href) navigate(href);
    else playTrack(option.item);
  };

  return (
    <div className="relative w-[min(492px,100%)] min-w-0">
      <form
        className="relative flex items-center"
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          pick(active >= 0 ? options[active] : undefined);
        }}
      >
        <Search size={15} strokeWidth={2.4} className="pointer-events-none absolute left-2.5 text-secondary" aria-hidden="true" />
        <input
          ref={input}
          className="h-[38px] w-full rounded-pill border border-search-border bg-page pt-1.5 pr-[30px] pb-[5px] pl-7 type-body text-primary placeholder:text-tertiary [&::-webkit-search-cancel-button]:hidden"
          type="search"
          value={value}
          placeholder="Artists, Songs, Lyrics, and More"
          aria-label="Search"
          role="combobox"
          aria-expanded={showList}
          aria-controls={listId}
          aria-activedescendant={active >= 0 ? `${listId}-${active}` : undefined}
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => {
            setValue(e.target.value);
            setOpen(true);
            setActive(-1);
            emitSearch(e.target.value.trim());
          }}
          onFocus={() => { if (catalogue) warmSpotifySearch(); setOpen(true); }}
          onBlur={() => setTimeout(() => { if (!menuOpen.current) setOpen(false); }, 120)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setActive((i) => Math.min(i + 1, options.length - 1));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setActive((i) => Math.max(i - 1, -1));
            } else if (e.key === 'Escape') {
              setOpen(false);
            }
          }}
        />
        {value && (
          <button
            type="button"
            className="absolute right-[9px] grid size-4 place-items-center rounded-full bg-tertiary text-page"
            aria-label="Clear"
            onClick={() => {
              setValue('');
              emitSearch('');
              input.current?.focus();
            }}
          >
            <X size={12} strokeWidth={3} />
          </button>
        )}
      </form>
      {showList && (
        // The dropdown: 302px of glass, 3px under the field.
        <ul
          id={listId}
          className="absolute top-[calc(100%+3px)] left-0 z-(--z-contextual-menus) max-h-[min(700px,70vh)] w-[min(302px,100%)] overflow-y-auto rounded-[9px] border border-[#00000033] bg-thick-material py-1.5 shadow-[inset_0_0_0_1px_#ffffff33,0_8px_40px_#0000008c] [backdrop-filter:blur(min(calc(var(--wavr-glass-blur)*3.75),72px))_saturate(2.2)]"
          role="listbox"
        >
          {options.map((option, i) => {
            const item = option.kind === 'item' ? option.item : null;
            const playable = item !== null && (item.kind === 'song' || item.kind === 'video');
            return (
            <li
              key={option.kind === 'query' ? `q-${option.text}` : `i-${option.item.id}`}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === active}
              className={option.kind === 'query' ? hint : `${lockup} ${playable ? lockupMenuCols : lockupCols}`}
              data-active={i === active || undefined}
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => {
                setActive(i);
                // Warm the page behind a suggestion before it is picked.
                const href = item ? hrefFor(item) : null;
                if (href) preloadRoute(href);
              }}
              onClick={() => pick(option)}
            >
              {option.kind === 'query' ? (
                <>
                  <Search size={13} strokeWidth={2.4} aria-hidden="true" />
                  <span className="truncate">
                    <span className="text-primary group-data-active/option:text-white">{option.typed}</span>
                    <span>{option.rest}</span>
                  </span>
                </>
              ) : (
                <>
                  <div className="w-[46px]">
                    <Artwork
                      src={option.item.thumbnail}
                      displayWidth={46}
                      aspect={option.item.wide ? 16 / 9 : 1}
                      radius={option.item.kind === 'artist' || option.item.kind === 'spotify-artist' ? '50%' : 'var(--radius-artwork-small)'}
                    />
                  </div>
                  <div className="flex min-w-0 flex-col">
                    <span className="truncate type-body">{option.item.title}</span>
                    <span className="mt-px truncate type-callout text-secondary group-data-active/option:text-white">{option.item.subtitle || kindLabel(option.item.kind)}</span>
                  </div>
                  {playable && item && (
                    <TrackMenu
                      track={toTrack(item)}
                      onOpenChange={onMenuOpenChange}
                      className="grid size-7 place-items-center rounded-full text-secondary opacity-0 transition-opacity duration-100 ease-in group-hover/option:opacity-100 group-data-active/option:text-white focus-visible:opacity-100 hover:bg-quinary group-data-active/option:hover:bg-white/20 data-open:opacity-100"
                    />
                  )}
                </>
              )}
            </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

// A suggestion row; hover or keyboard selection paints it in the key colour, white text.
const optionRow = 'group/option mx-1.5 cursor-default rounded-[3px] data-active:bg-key-bg data-active:text-(--wavr-on-accent)';
const hint = `${optionRow} grid grid-cols-[16px_minmax(0,1fr)] items-center p-1 type-body text-secondary`;
const lockup = `${optionRow} mt-1.5 grid items-center gap-x-2.5 p-1.5`;
const lockupCols = 'grid-cols-[46px_minmax(0,1fr)]';
const lockupMenuCols = 'grid-cols-[46px_minmax(0,1fr)_auto]';

function kindLabel(kind: MusicItem['kind']): string {
  return { song: 'Song', video: 'Video', album: 'Album', playlist: 'Playlist', 'spotify-playlist': 'Spotify Playlist', 'spotify-album': 'Album', 'spotify-artist': 'Artist', artist: 'Artist', episode: 'Episode', podcast: 'Podcast', unknown: '' }[kind];
}
