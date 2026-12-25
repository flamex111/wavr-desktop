import { useEffect, useRef } from 'react';
import { inNewYearWindow, inWinterSeason, useWinterTheme } from '@/data/winterTheme';

/**
 * Christmas theme, as on the phone (WinterOverlay.kt): layered falling snow,
 * festive light strings along the top, gold sparkles and a soft snow drift
 * along the bottom, over the app. Pure decoration, pointer-events none.
 * New Year window swaps snow for sparse gold confetti, no drift.
 * Removes itself for good on 5 January 2027; toggle in Appearance.
 */
export function WinterOverlay() {
  const on = useWinterTheme((s) => s.on);
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    if (!on || !inWinterSeason()) return;
    const canvas = ref.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    const newYear = inNewYearWindow();
    let raf = 0;
    let w = 0;
    let h = 0;
    const resize = () => {
      w = canvas.width = window.innerWidth;
      h = canvas.height = window.innerHeight;
    };
    resize();
    window.addEventListener('resize', resize);
    type Flake = { x: number; y: number; r: number; v: number; sway: number; phase: number; a: number };
    const flakes: Flake[] = Array.from({ length: newYear ? 70 : 150 }, () => ({
      x: Math.random(),
      y: Math.random(),
      r: 1 + Math.random() * 2.6,
      v: 0.018 + Math.random() * 0.05,
      sway: 6 + Math.random() * 16,
      phase: Math.random() * Math.PI * 2,
      a: 0.35 + Math.random() * 0.6,
    }));
    const bulbColors = ['#ffd166', '#ef476f', '#06d6a0', '#4cc9f0', '#f78c6b'];
    let last = performance.now();
    const draw = (now: number) => {
      const dt = Math.min(50, now - last) / 1000;
      last = now;
      ctx.clearRect(0, 0, w, h);
      // Festive light strings: two sagging rows of glowing bulbs.
      for (let row = 0; row < 2; row++) {
        const yBase = 6 + row * 16;
        const sag = 14 + row * 6;
        ctx.strokeStyle = 'rgba(255,255,255,0.18)';
        ctx.beginPath();
        for (let x = 0; x <= w; x += 8) {
          const y = yBase + Math.sin((x / w) * Math.PI * 4 + row) ** 2 * sag;
          x === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
        }
        ctx.stroke();
        const step = 56;
        for (let x = step / 2, i = 0; x < w; x += step, i++) {
          const y = yBase + Math.sin((x / w) * Math.PI * 4 + row) ** 2 * sag + 5;
          const c = bulbColors[(i + row * 2) % bulbColors.length]!;
          const tw = 0.75 + 0.25 * Math.sin(now / 600 + i * 1.7);
          ctx.globalAlpha = tw;
          ctx.fillStyle = c;
          ctx.shadowColor = c;
          ctx.shadowBlur = 10;
          ctx.beginPath();
          ctx.arc(x, y, 3.2, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.globalAlpha = 1;
        ctx.shadowBlur = 0;
      }
      // Snow / gold confetti.
      for (const f of flakes) {
        f.y += f.v * dt;
        if (f.y > 1.02) { f.y = -0.02; f.x = Math.random(); }
        const x = f.x * w + Math.sin(now / 1600 + f.phase) * f.sway;
        const y = f.y * h;
        ctx.globalAlpha = f.a;
        ctx.fillStyle = newYear ? '#d4af37' : '#ffffff';
        ctx.beginPath();
        ctx.arc(x, y, f.r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
      // Snow drift along the bottom (not in the New Year window).
      if (!newYear) {
        ctx.fillStyle = 'rgba(255,255,255,0.10)';
        ctx.beginPath();
        ctx.moveTo(0, h);
        for (let x = 0; x <= w; x += 16) {
          ctx.lineTo(x, h - 10 - Math.sin(x / 180) * 6 - Math.sin(x / 47) * 3);
        }
        ctx.lineTo(w, h);
        ctx.closePath();
        ctx.fill();
      }
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', resize);
    };
  }, [on]);

  if (!on || !inWinterSeason()) return null;
  return <canvas ref={ref} aria-hidden="true" className="pointer-events-none fixed inset-0 z-[60]" />;
}
