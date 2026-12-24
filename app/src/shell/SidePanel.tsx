import { lazy, Suspense, useEffect, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { useLyricsAutoOpen } from '@/lyrics/autoOpen';
import { useUi, type SidePanel as SidePanelKind } from '@/state/ui';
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
  const active = !fullScreen && !suppressed ? panel : null;

  const [rendered, setRendered] = useState<SidePanelKind>(active);
  const [closing, setClosing] = useState(false);

  useEffect(() => {
    if (active) {
      setRendered(active);
      setClosing(false);
      return;
    }
    if (!rendered) return;
    if (fullScreen || suppressed) {
      setRendered(null);
      setClosing(false);
      return;
    }
    setClosing(true);
    const id = window.setTimeout(() => {
      setRendered(null);
      setClosing(false);
    }, 220);
    return () => window.clearTimeout(id);
  }, [active, rendered, fullScreen, suppressed]);

  if (!rendered) return null;

  return (
    <aside
      className={`absolute inset-y-0 right-0 z-(--z-web-chrome) flex w-(--side-panel-width) flex-col glass-material border-l border-white/12 shadow-[-12px_0_38px_rgba(0,0,0,0.32)] will-change-transform [contain:layout_style] max-sm:w-full ${
        closing ? 'pointer-events-none animate-slide-out' : 'animate-slide-in'
      }`}
      aria-label={rendered === 'up-next' ? 'Up Next' : 'Lyrics'}
    >
      <button
        type="button"
        className="absolute top-3 left-3 z-10 grid size-7 place-items-center rounded-full glass-pill text-secondary transition-[color,transform] duration-150 ease-out hover:scale-105 hover:text-primary active:scale-95 [app-region:no-drag] [&>*]:pointer-events-none"
        aria-label="Minimize side panel"
        title="Minimize side panel"
        onClick={closeSidePanel}
      >
        <ChevronRight size={16} />
      </button>
      {rendered === 'up-next' ? (
        <UpNext sidePanel />
      ) : (
        <Suspense fallback={null}>
          <LyricsPanel />
        </Suspense>
      )}
    </aside>
  );
}
