import { Copy, Minus, Square, X } from 'lucide-react';
import { useEffect } from 'react';
import { desktop } from '@/desktop';
import { useCurrentPageTint } from '@/lib/usePageTint';
import { useUi } from '@/state/ui';
import { minimizeWithAnimation, useWindowState } from './useWindowState';

/**
 * Custom window controls for the frameless Electron desktop app.
 * Renders minimize, maximize and close buttons that follow the
 * app's colour scheme and active artwork/artist page tint
 * (`data-tint` tokens in tokens.css).
 *
 * On the web (no desktop API) or on macOS (which keeps its own
 * traffic-light controls in titleBarStyle: 'hidden'), nothing
 * renders.
 */
export function WindowControls() {
  const pageTint = useCurrentPageTint();
  const fullScreen = useUi((s) => s.fullScreen);
  const fullScreenPhase = useUi((s) => s.fullScreenPhase);
  const mac = desktop?.platform === 'darwin';
  const { maximized, fullscreen: windowFullScreen } = useWindowState();
  // macOS keeps its native traffic lights even with the title bar hidden. They sit
  // over the page, so the full-screen player (with chrome of its own) hides them
  // while it is open. Entering or leaving OS full screen is when macOS resets them,
  // so the choice is applied again then; OS full screen alone never hides them, or
  // the menu-bar reveal would have no buttons to leave it with.
  useEffect(() => {
    if (mac) desktop?.windowControls?.setVisible?.(!fullScreen);
    // windowFullScreen is a dependency only to re-apply the choice after macOS resets it.
  }, [mac, fullScreen, windowFullScreen]);

  if (!desktop?.windowControls) return null;
  // The full-screen player has its own close/full-screen/quality controls in
  // this corner; these fixed controls sat on top of them (z-10002), eating
  // the first click and hiding the quality button underneath.
  if (fullScreen || fullScreenPhase !== 'closed') return null;
  // macOS uses its native traffic lights even with titleBarStyle:'hidden'.
  if (mac) return null;

  const controls = desktop.windowControls;

  const btn =
    'inline-grid size-11 cursor-pointer place-items-center rounded-[12px] text-primary transition-colors duration-150 hover:bg-white/15 [app-region:no-drag]';

  return (
    <div
      className="fixed top-1.5 right-1.5 z-[10002] flex rounded-[14px] border border-white/15 bg-black/70 shadow-lg [backdrop-filter:saturate(1.8)_blur(var(--wavr-glass-blur))]"
      data-tint={pageTint ? (pageTint.dark ? 'dark' : 'light') : undefined}
      style={
        {
          WebkitAppRegion: 'no-drag',
          ...(pageTint ? { '--page-tint': pageTint.background } : {}),
        } as React.CSSProperties
      }
    >
      <button className={btn} onClick={() => minimizeWithAnimation(() => controls.minimize())} aria-label="Minimize" title="Minimize">
        <Minus size={16} strokeWidth={1.5} />
      </button>
      <button
        className={btn}
        onClick={() => controls.maximize()}
        aria-label={maximized ? 'Restore' : 'Maximize'}
        title={maximized ? 'Restore' : 'Maximize'}
      >
        {maximized ? <Copy size={13} strokeWidth={1.5} /> : <Square size={13} strokeWidth={1.5} />}
      </button>
      <button
        className="inline-grid size-11 cursor-pointer place-items-center rounded-[12px] text-primary transition-colors duration-150 hover:bg-red hover:text-white [app-region:no-drag]"
        onClick={() => controls.close()}
        aria-label="Close" title="Close"
      >
        <X size={16} strokeWidth={1.5} />
      </button>
    </div>
  );
}
