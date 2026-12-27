import { useEffect, useMemo, useRef, useState } from 'react';
import { FALLBACK_TRIO, loadBackdropTrio, type BackdropTrio } from '@/lib/meshPalette';
import { useLyricsSettings, type AmbientColorMode } from '@/lyrics/settings';
import { usePlayer } from '@/state/player';

function toRgbTuple(vec: [number, number, number]): [number, number, number] {
  const maxC = Math.max(vec[0], vec[1], vec[2]);
  if (maxC <= 0.02) return [143, 165, 184]; // wavr ice silver fallback
  const lift = maxC < 0.65 ? 0.78 / maxC : 1;
  return [
    Math.min(255, Math.round(vec[0] * lift * 255)),
    Math.min(255, Math.round(vec[1] * lift * 255)),
    Math.min(255, Math.round(vec[2] * lift * 255)),
  ];
}

function mixRgb(a: [number, number, number], b: [number, number, number], t: number): [number, number, number] {
  return [
    Math.round(a[0] + (b[0] - a[0]) * t),
    Math.round(a[1] + (b[1] - a[1]) * t),
    Math.round(a[2] + (b[2] - a[2]) * t),
  ];
}

function cssRgb(rgb: [number, number, number], alpha: number): string {
  return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${alpha.toFixed(3)})`;
}

export function resolveEdgeColors(trio: BackdropTrio, mode: AmbientColorMode): { primary: string; secondary: string; pRgb: [number, number, number]; sRgb: [number, number, number] } {
  const silver: [number, number, number] = [201, 214, 226];
  const acc = toRgbTuple(trio.acc);
  const prim = toRgbTuple(trio.prim);
  let pRgb = acc;
  let sRgb = mixRgb(prim, acc, 0.35);
  if (mode === 'single') {
    sRgb = acc;
  } else if (mode === 'album') {
    pRgb = mixRgb(acc, silver, 0.24);
    sRgb = mixRgb(sRgb, silver, 0.16);
  }
  return {
    primary: `rgb(${pRgb[0]}, ${pRgb[1]}, ${pRgb[2]})`,
    secondary: `rgb(${sRgb[0]}, ${sRgb[1]}, ${sRgb[2]})`,
    pRgb,
    sRgb,
  };
}

/**
 * Lumn-inspired ambient screen-edge glow powered by the playing album's palette.
 * Reacts smoothly to playback energy/beat via CSS custom property updates with
 * zero React re-renders per frame and zero pointer interception.
 */
export function AmbientEdgeGlow({ artworkUrl, paused = false }: { artworkUrl: string | null | undefined; paused?: boolean }) {
  const enabled = useLyricsSettings((s) => s.ambientEnabled);
  const intensity = useLyricsSettings((s) => s.ambientIntensity);
  const mode = useLyricsSettings((s) => s.ambientMode);
  const colorMode = useLyricsSettings((s) => s.ambientColorMode);
  const status = usePlayer((s) => s.status);
  const playing = status === 'playing' && !paused;
  const [trio, setTrio] = useState<BackdropTrio>(FALLBACK_TRIO);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!enabled || !artworkUrl) {
      setTrio(FALLBACK_TRIO);
      return;
    }
    let cancelled = false;
    void loadBackdropTrio(artworkUrl)
      .then((next) => {
        if (!cancelled) setTrio(next);
      })
      .catch(() => {
        if (!cancelled) setTrio(FALLBACK_TRIO);
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, artworkUrl]);

  const colors = useMemo(() => resolveEdgeColors(trio, colorMode), [trio, colorMode]);

  useEffect(() => {
    const el = rootRef.current;
    if (!enabled || !el) return;
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    if (reduced || mode === 'static' || !playing) {
      el.style.setProperty('--edge-pulse', playing ? '0.42' : '0.20');
      el.style.setProperty('--edge-drift-x', '0px');
      el.style.setProperty('--edge-drift-y', '0px');
      return;
    }

    let raf = 0;
    let smoothed = 0.35;
    let last = performance.now();
    const start = last;

    const frame = (now: number) => {
      const dt = Math.min(0.08, Math.max(0.004, (now - last) / 1000));
      last = now;
      const t = (now - start) / 1000;

      let target = 0.42;
      if (mode === 'beat') {
        const beatPhase = (t * 112 / 60) % 1;
        const kick = Math.pow(1 - beatPhase, 3.6);
        const swell = 0.5 + 0.5 * Math.sin(t * Math.PI * 0.44);
        target = Math.min(1, 0.16 + kick * 0.64 + swell * 0.2);
      } else if (mode === 'breathing') {
        target = 0.28 + 0.44 * (0.5 + 0.5 * Math.sin(t * Math.PI * 0.36));
      }

      const speed = target > smoothed ? 14 : 4;
      const k = 1 - Math.exp(-speed * dt);
      smoothed += (target - smoothed) * k;

      el.style.setProperty('--edge-pulse', smoothed.toFixed(3));
      el.style.setProperty('--edge-drift-x', `${(Math.sin(t * 0.65) * 32).toFixed(1)}px`);
      el.style.setProperty('--edge-drift-y', `${(Math.cos(t * 0.52) * 20).toFixed(1)}px`);
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [enabled, mode, playing]);

  if (!enabled) return null;

  const strength = Math.max(0.1, Math.min(0.95, intensity));
  const topGlow = cssRgb(colors.pRgb, strength * 0.58);
  const bottomGlow = cssRgb(colors.sRgb, strength * 0.62);
  const rimTop = cssRgb(colors.pRgb, strength * 0.46);
  const rimBot = cssRgb(colors.sRgb, strength * 0.46);

  return (
    <div
      ref={rootRef}
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 z-[1] overflow-hidden"
      style={
        {
          '--edge-pulse': '0.35',
          '--edge-drift-x': '0px',
          '--edge-drift-y': '0px',
          opacity: `calc(0.46 + 0.54 * var(--edge-pulse))`,
          mixBlendMode: 'screen',
        } as React.CSSProperties
      }
    >
      {/* Top edge glow */}
      <div
        className="absolute inset-x-0 top-0"
        style={{
          height: `${Math.round(110 + intensity * 140)}px`,
          background: `linear-gradient(180deg, ${topGlow} 0%, transparent 100%)`,
          borderTop: `1.5px solid ${rimTop}`,
        }}
      />
      {/* Bottom edge glow */}
      <div
        className="absolute inset-x-0 bottom-0"
        style={{
          height: `${Math.round(120 + intensity * 150)}px`,
          background: `linear-gradient(0deg, ${bottomGlow} 0%, transparent 100%)`,
          borderBottom: `1.5px solid ${rimBot}`,
        }}
      />
      {/* Left edge glow */}
      <div
        className="absolute inset-y-0 left-0"
        style={{
          width: `${Math.round(90 + intensity * 130)}px`,
          background: `linear-gradient(90deg, ${topGlow} 0%, transparent 100%)`,
          borderLeft: `1.5px solid ${rimTop}`,
        }}
      />
      {/* Right edge glow */}
      <div
        className="absolute inset-y-0 right-0"
        style={{
          width: `${Math.round(90 + intensity * 130)}px`,
          background: `linear-gradient(270deg, ${bottomGlow} 0%, transparent 100%)`,
          borderRight: `1.5px solid ${rimBot}`,
        }}
      />
      {/* Crisp Lumn-style neon perimeter rim hugging all four screen edges */}
      <div
        className="absolute inset-[1px] rounded-[inherit]"
        style={{
          border: `2px solid ${cssRgb(colors.pRgb, Math.min(0.96, strength * 1.15))}`,
          boxShadow: [
            `inset 0 0 ${Math.round(14 + intensity * 26)}px ${cssRgb(colors.pRgb, Math.min(0.85, strength * 0.95))}`,
            `inset 0 0 ${Math.round(4 + intensity * 8)}px ${cssRgb(colors.sRgb, Math.min(0.95, strength * 1.1))}`,
            `0 0 ${Math.round(12 + intensity * 18)}px ${cssRgb(colors.pRgb, Math.min(0.65, strength * 0.72))}`,
          ].join(', '),
        }}
      />
      {/* Corner drifting blooms */}
      <div
        className="absolute -top-24 -left-24 size-[42vw] max-h-[460px] max-w-[460px] rounded-full blur-[90px]"
        style={{
          background: cssRgb(colors.pRgb, strength * 0.42),
          transform: 'translate3d(var(--edge-drift-x), var(--edge-drift-y), 0)',
        }}
      />
      <div
        className="absolute -right-24 -bottom-24 size-[42vw] max-h-[460px] max-w-[460px] rounded-full blur-[90px]"
        style={{
          background: cssRgb(colors.sRgb, strength * 0.44),
          transform: 'translate3d(calc(var(--edge-drift-x) * -1), calc(var(--edge-drift-y) * -1), 0)',
        }}
      />
    </div>
  );
}
