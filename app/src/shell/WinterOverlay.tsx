import { useEffect, useRef, useState } from 'react';
import { inNewYearWindow, inWinterSeason, useWinterTheme } from '@/data/winterTheme';
import { useUi } from '@/state/ui';

/**
 * Christmas / New Year decoration, matched to the phone's WinterOverlay:
 * soft bokeh snow in depth layers (big blurred flakes near, tiny sharp ones
 * far), one subtle string of warm lights along the top, a faint snow drift
 * at the bottom. New Year window swaps snow for sparse gold sparkles.
 *
 * Smoothness rules (the old version felt glitchy):
 * - No shadowBlur anywhere: glows are pre-rendered sprites drawn with
 *   drawImage, so a frame is just blits, never per-bulb shadow passes.
 * - Flake count scales with window width and is capped; DPR is capped.
 * - Motion uses smoothed dt and per-flake sway, so a dropped frame does
 *   not make the snow jump.
 * - Pauses when the window is hidden; honours prefers-reduced-motion
 *   with a single static frame; fades in instead of popping.
 * Pure decoration: pointer-events none, below modals. Auto-off 6 Jan 2027.
 * Never in the player: the moment the full-screen player starts opening
 * the overlay unmounts (animation stopped too), and it only returns once
 * the player is fully closed.
 */
export function WinterOverlay() {
  const on = useWinterTheme((s) => s.on);
  const playerOpen = useUi((s) => s.fullScreenPhase !== 'closed');
  const ref = useRef<HTMLCanvasElement>(null);
  const [shown, setShown] = useState(false);

  useEffect(() => {
    if (!on || playerOpen || !inWinterSeason()) return;
    const canvas = ref.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    const newYear = inNewYearWindow();
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    // Pre-rendered soft-dot sprite: radial falloff, drawn scaled per flake.
    const sprite = document.createElement('canvas');
    sprite.width = sprite.height = 64;
    const sctx = sprite.getContext('2d')!;
    const grad = sctx.createRadialGradient(32, 32, 0, 32, 32, 32);
    grad.addColorStop(0, 'rgba(255,255,255,1)');
    grad.addColorStop(0.45, 'rgba(255,255,255,0.55)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    sctx.fillStyle = grad;
    sctx.fillRect(0, 0, 64, 64);
    const goldSprite = document.createElement('canvas');
    goldSprite.width = goldSprite.height = 64;
    const gctx = goldSprite.getContext('2d')!;
    const gg = gctx.createRadialGradient(32, 32, 0, 32, 32, 32);
    gg.addColorStop(0, 'rgba(255,220,150,1)');
    gg.addColorStop(0.45, 'rgba(212,175,55,0.55)');
    gg.addColorStop(1, 'rgba(212,175,55,0)');
    gctx.fillStyle = gg;
    gctx.fillRect(0, 0, 64, 64);

    // Warm bulb sprites, one per colour, glow baked in.
    const bulbColors = ['#ffd9a0', '#ffb3c1', '#a7e8d5', '#a8d8ff', '#ffc4a3'];
    const bulbs = bulbColors.map((c) => {
      const b = document.createElement('canvas');
      b.width = b.height = 48;
      const bctx = b.getContext('2d')!;
      const g = bctx.createRadialGradient(24, 24, 0, 24, 24, 24);
      g.addColorStop(0, c);
      g.addColorStop(0.22, c);
      g.addColorStop(1, 'rgba(0,0,0,0)');
      bctx.globalAlpha = 0.9;
      bctx.fillStyle = g;
      bctx.fillRect(0, 0, 48, 48);
      return b;
    });

    let w = 0;
    let h = 0;
    let wire: { x: number; y: number }[] = [];
    let drift: CanvasGradient | null = null;
    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 1.25);
      w = window.innerWidth;
      h = window.innerHeight;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      // One gentle sagging wire across the top, points precomputed once.
      wire = [];
      for (let x = 0; x <= w; x += 6) {
        wire.push({ x, y: 4 + Math.sin((x / Math.max(w, 1)) * Math.PI * 3) ** 2 * 12 });
      }
      drift = ctx.createLinearGradient(0, h - 46, 0, h);
      drift.addColorStop(0, 'rgba(255,255,255,0)');
      drift.addColorStop(1, 'rgba(255,255,255,0.09)');
    };
    resize();
    window.addEventListener('resize', resize);

    type Flake = { x: number; y: number; r: number; v: number; sway: number; phase: number; a: number; depth: number };
    const count = Math.max(56, Math.min(newYear ? 64 : 110, Math.round(window.innerWidth / 13)));
    const flakes: Flake[] = Array.from({ length: count }, () => {
      const depth = Math.random(); // 0 far .. 1 near
      return {
        x: Math.random(),
        y: Math.random(),
        r: 1.2 + depth * depth * 7, // near flakes are big soft bokeh, like the phone
        v: 0.008 + depth * 0.03,
        sway: 4 + depth * 14,
        phase: Math.random() * Math.PI * 2,
        a: 0.14 + depth * 0.5,
        depth,
      };
    });

    let raf = 0;
    let last = performance.now();
    let smoothDt = 1 / 60;
    const draw = (now: number) => {
      const rawDt = Math.min(0.05, Math.max(0.001, (now - last) / 1000));
      last = now;
      smoothDt += (rawDt - smoothDt) * 0.12; // no jumps after a dropped frame
      const dt = reduced ? 0 : smoothDt;
      ctx.clearRect(0, 0, w, h);

      // Light string: wire + sprite bulbs, slow breathing twinkle.
      ctx.strokeStyle = 'rgba(255,255,255,0.13)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      wire.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
      ctx.stroke();
      const step = 64;
      for (let x = step / 2, i = 0; x < w; x += step, i++) {
        const y = 4 + Math.sin((x / Math.max(w, 1)) * Math.PI * 3) ** 2 * 12 + 6;
        ctx.globalAlpha = 0.55 + 0.3 * Math.sin(now / 1400 + i * 1.9);
        ctx.drawImage(bulbs[i % bulbs.length]!, x - 11, y - 11, 22, 22);
      }
      ctx.globalAlpha = 1;

      // Snow / gold sparkles, far layer first so near bokeh sits on top.
      for (const f of flakes) {
        f.y += f.v * dt;
        if (f.y > 1.03) { f.y = -0.03; f.x = Math.random(); }
        const x = f.x * w + Math.sin(now / 2600 + f.phase) * f.sway;
        const y = f.y * h;
        const size = f.r * 4;
        ctx.globalAlpha = newYear ? f.a * (0.7 + 0.3 * Math.sin(now / 900 + f.phase)) : f.a;
        ctx.drawImage(newYear ? goldSprite : sprite, x - size / 2, y - size / 2, size, size);
      }
      ctx.globalAlpha = 1;

      // Snow drift: one soft gradient band, no hard edge.
      if (!newYear && drift) {
        ctx.fillStyle = drift;
        ctx.fillRect(0, h - 46, w, 46);
      }
      if (!reduced && !document.hidden) raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    const onVis = () => {
      if (!document.hidden && !reduced) {
        last = performance.now();
        cancelAnimationFrame(raf);
        raf = requestAnimationFrame(draw);
      }
    };
    document.addEventListener('visibilitychange', onVis);
    const fade = requestAnimationFrame(() => setShown(true));
    return () => {
      cancelAnimationFrame(raf);
      cancelAnimationFrame(fade);
      window.removeEventListener('resize', resize);
      document.removeEventListener('visibilitychange', onVis);
      setShown(false);
    };
  }, [on, playerOpen]);

  if (!on || playerOpen || !inWinterSeason()) return null;
  return (
    <canvas
      ref={ref}
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-40 transition-opacity duration-1000"
      style={{ opacity: shown ? 1 : 0 }}
    />
  );
}
