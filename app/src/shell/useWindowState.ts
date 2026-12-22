import { useEffect, useState } from 'react';
import { desktop } from '@/desktop';

export interface WindowState {
  maximized: boolean;
  fullscreen: boolean;
}

const WINDOWED: WindowState = { maximized: false, fullscreen: false };

function applyDataset(state: WindowState) {
  document.documentElement.dataset.window = state.fullscreen
    ? 'fullscreen'
    : state.maximized
      ? 'maximized'
      : 'windowed';
}

/**
 * The OS window's maximized/fullscreen state (desktop only; windowed on web).
 * Main broadcasts maximize/unmaximize/enter-/leave-full-screen
 * (desktop/src/main.ts); a resize re-read covers snap/tiling paths that
 * change the state without one of those events reaching us first.
 * Mirrors the state onto <html data-window> so global.css can kill the
 * drag regions while maximized/fullscreen — dragging a maximized window
 * by its title strip must not move/restore it.
 */
export function useWindowState(): WindowState {
  const [state, setState] = useState<WindowState>(WINDOWED);

  useEffect(() => {
    const win = desktop?.window;
    if (!win) return;
    let live = true;
    const take = (next: WindowState) => {
      if (!live || !next) return;
      applyDataset(next);
      setState((prev) =>
        prev.maximized === next.maximized && prev.fullscreen === next.fullscreen ? prev : next,
      );
    };
    void win.state().then(take).catch(() => {});
    const off = win.onStateChange?.(take);
    let frame = 0;
    const onResize = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => void win.state().then(take).catch(() => {}));
    };
    window.addEventListener('resize', onResize);
    return () => {
      live = false;
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', onResize);
      off?.();
    };
  }, []);

  return state;
}

/**
 * Minimize with a short scale/fade first (the OS minimize itself has no
 * animation on a frameless transparent window). The class stays on until
 * the window is visible again, so restore can play the reverse entrance
 * instead of flashing the un-animated frame.
 */
let minimizing = false;
export function minimizeWithAnimation(minimize: () => void): void {
  if (minimizing) return;
  const root = document.documentElement;
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    minimize();
    return;
  }
  minimizing = true;
  root.classList.remove('wavr-restoring');
  root.classList.add('wavr-minimizing');
  window.setTimeout(() => {
    minimize();
    const restore = () => {
      if (document.visibilityState !== 'visible') return;
      document.removeEventListener('visibilitychange', restore);
      window.removeEventListener('focus', restore);
      minimizing = false;
      root.classList.remove('wavr-minimizing');
      root.classList.add('wavr-restoring');
      window.setTimeout(() => root.classList.remove('wavr-restoring'), 320);
    };
    document.addEventListener('visibilitychange', restore);
    window.addEventListener('focus', restore);
    // If the OS refused the minimize, don't leave the app faded out.
    window.setTimeout(() => {
      if (minimizing && document.visibilityState === 'visible' && document.hasFocus()) restore();
    }, 900);
  }, 190);
}
