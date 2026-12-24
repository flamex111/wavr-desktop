import { createPortal } from 'react-dom';
import { useToast } from '@/state/toast';

/** Mounted once in AppShell: the current toast, above the player and any menu. */
export function Toaster() {
  const current = useToast((s) => s.current);
  const dismiss = useToast((s) => s.dismiss);
  if (!current) return null;
  return createPortal(
    <div className="pointer-events-none fixed inset-x-0 bottom-[96px] z-(--z-modal) flex justify-center px-4">
      <div
        key={current.id}
        role="status"
        aria-live="polite"
        className="pointer-events-auto flex max-w-[min(480px,100%)] animate-zoom items-center gap-3 rounded-pill glass-material border border-white/14 py-2.5 ps-5 pe-5 type-callout-medium text-primary shadow-[0_12px_34px_rgba(0,0,0,0.38),inset_0_0.5px_0_rgba(255,255,255,0.22)] has-[button]:py-1.5 has-[button]:pe-1.5"
      >
        <span className="min-w-0 truncate">{current.message}</span>
        {current.action ? (
          <button
            className="shrink-0 rounded-pill bg-white/14 px-3.5 py-1.5 type-callout-emphasized text-white hover:bg-white/22"
            onClick={() => {
              current.action!.run();
              dismiss();
            }}
          >
            {current.action.label}
          </button>
        ) : null}
      </div>
    </div>,
    document.body,
  );
}
