import { lazy, Suspense } from 'react';
import { ChevronRight } from 'lucide-react';
import { useLyricsAutoOpen } from '@/lyrics/autoOpen';
import { useUi } from '@/state/ui';
import { UpNext } from './UpNext';

// am-lyrics is large; it loads the first time the panel opens (prompt §3).
const LyricsPanel = lazy(() => import('./LyricsPanel').then((m) => ({ default: m.LyricsPanel })));

/** Up Next / Lyrics glass panel (report §7). */
export function SidePanel({ suppressed = false }: { suppressed?: boolean }) {
  // A song starting opens the lyrics panel (lyrics/autoOpen.ts).
  useLyricsAutoOpen();
  const panel = useUi((s) => s.sidePanel);
  const closeSidePanel = useUi((s) => s.closeSidePanel);
  // Hidden under the full-screen player, which has its own lyrics: one am-lyrics at a time.
  const fullScreen = useUi((s) => s.fullScreen);
  if (!panel || fullScreen || suppressed) return null;

  return (
    <aside
      className="absolute inset-y-0 right-0 z-(--z-web-chrome) flex w-(--side-panel-width) animate-slide-in flex-col glass-material shadow-glass will-change-transform [contain:layout_style] max-sm:w-full"
      aria-label={panel === 'up-next' ? 'Up Next' : 'Lyrics'}
    >
      <button
        type="button"
        className="absolute top-3 left-3 z-10 grid size-7 place-items-center rounded-full glass-pill text-secondary hover:text-primary [app-region:no-drag] [&>*]:pointer-events-none"
        aria-label="Minimize side panel"
        title="Minimize side panel"
        onClick={closeSidePanel}
      >
        <ChevronRight size={16} />
      </button>
      {panel === 'up-next' ? (
        <UpNext sidePanel />
      ) : (
        <Suspense fallback={null}>
          <LyricsPanel />
        </Suspense>
      )}
    </aside>
  );
}
