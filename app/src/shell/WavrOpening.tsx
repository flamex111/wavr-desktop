import { useEffect, useRef, useState } from 'react';
import { usePlayer } from '@/state/player';
import { OPENING_SOUND_START_MS, startOpeningSound, type OpeningSound } from './wavrOpeningSound';
import {
  PEN_LINE_WIDTH,
  WORDMARK_HEIGHT,
  WORDMARK_WIDTH,
  buildPenRoute,
  parseContours,
  penAt,
  sm,
  wr,
  type PenState,
} from './wavrOpeningPen';

/**
 * The opening animation: black woven fabric, a silver line crosses it, then
 * light writes the cursive `wavr` wordmark — silver first, cooling to ivory
 * behind the pen — over the tagline, and the whole overlay fades to the app
 * already loaded underneath. A click (or Escape/Enter/Space) skips straight
 * to the fade.
 *
 * Timeline is the Android one (WavrOpening.kt): 3.25 s total, pen reveal
 * 1.15–2.55 s, ivory lagging 350 ms, final 300 ms fade. Everything is driven
 * by elapsed milliseconds from the first frame, never by frame count, so a
 * slow frame skips ahead instead of stretching the sequence.
 * `prefers-reduced-motion` runs the same timeline 4x faster, as the
 * original HTML opening did, and silences the sound. The synth SFX
 * (wavrOpeningSound.ts) starts at the 1.15 s reveal, stays silent if
 * music is already playing, and a click skip fades it out over 300 ms.
 */

const TOTAL_MS = 3250;
const FADE_MS = 300;
const REVEAL_START_MS = 1150;
const REVEAL_MS = 1400;
const INK_LAG_MS = 350;

const LINE_START_MS = 350;
const TAGLINE_START_MS = 2250;
const SHEEN_START_MS = 2550;
const PULSE_START_MS = 2500;

const route = buildPenRoute();
const contours = parseContours();

/** The glyph shapes as one path; clip/fill it even-odd so the `a` counter stays open. */
function contourPath(): Path2D {
  const path = new Path2D();
  for (const contour of contours) {
    contour.forEach((point, i) => {
      if (i === 0) path.moveTo(point.x, point.y);
      else path.lineTo(point.x, point.y);
    });
    path.closePath();
  }
  return path;
}

const glyphs = contourPath();

function strokePrefix(ctx: CanvasRenderingContext2D, pen: PenState, style: string | CanvasGradient | CanvasPattern) {
  ctx.strokeStyle = style;
  ctx.lineWidth = PEN_LINE_WIDTH;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const points of pen.paths) {
    if (points.length === 0) continue;
    ctx.beginPath();
    points.forEach((point, i) => {
      if (i === 0) ctx.moveTo(point.x, point.y);
      else ctx.lineTo(point.x, point.y);
    });
    // A lone start point still needs its round cap dot.
    if (points.length === 1) ctx.lineTo(points[0]!.x, points[0]!.y);
    ctx.stroke();
  }
}

/** Diagonal thread texture laid over the ivory ink, cached per context so
 *  we never allocate a canvas + DOMMatrix inside the 60fps draw loop. */
const threadPatternCache = new WeakMap<CanvasRenderingContext2D, CanvasPattern | null>();
function threadPattern(ctx: CanvasRenderingContext2D): CanvasPattern | null {
  if (threadPatternCache.has(ctx)) return threadPatternCache.get(ctx) ?? null;
  const tile = document.createElement('canvas');
  tile.width = 5;
  tile.height = 5;
  const tileCtx = tile.getContext('2d');
  if (!tileCtx) {
    threadPatternCache.set(ctx, null);
    return null;
  }
  tileCtx.fillStyle = 'rgba(107, 102, 88, 0.2)';
  tileCtx.fillRect(0, 0, 1.6, 5);
  const pattern = ctx.createPattern(tile, 'repeat');
  pattern?.setTransform(new DOMMatrix().rotate(38));
  threadPatternCache.set(ctx, pattern);
  return pattern;
}

const ivoryGradientCache = new WeakMap<CanvasRenderingContext2D, CanvasGradient>();
function getIvoryGradient(ctx: CanvasRenderingContext2D): CanvasGradient {
  const cached = ivoryGradientCache.get(ctx);
  if (cached) return cached;
  const ivoryGradient = ctx.createLinearGradient(0, 0, 0, WORDMARK_HEIGHT);
  ivoryGradient.addColorStop(0, '#f8f6ee');
  ivoryGradient.addColorStop(0.55, '#f2f0e8');
  ivoryGradient.addColorStop(1, '#dedbcf');
  ivoryGradientCache.set(ctx, ivoryGradient);
  return ivoryGradient;
}

/**
 * The fabric, pre-rendered once per size: near-black cloth with a soft
 * centre light, slow diagonal folds, a woven checker and a vignette. The
 * per-frame pass only blits it and adds the moving light/ripples.
 */
function renderFabric(width: number, height: number): HTMLCanvasElement {
  const fabric = document.createElement('canvas');
  fabric.width = width;
  fabric.height = height;
  const ctx = fabric.getContext('2d')!;

  ctx.fillStyle = '#030303';
  ctx.fillRect(0, 0, width, height);

  const centre = ctx.createRadialGradient(
    width / 2, height * 0.46, 0,
    width / 2, height * 0.46, Math.max(width, height) * 0.72,
  );
  centre.addColorStop(0, '#1b1d21');
  centre.addColorStop(1, '#030303');
  ctx.fillStyle = centre;
  ctx.fillRect(0, 0, width, height);

  // Diagonal fold light.
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.rotate(-0.42);
  for (const [offset, alpha, spread] of [[-0.32, 0.05, 0.16], [0.05, 0.035, 0.24], [0.38, 0.045, 0.13]] as const) {
    const fold = ctx.createLinearGradient(0, (offset - spread) * height, 0, (offset + spread) * height);
    fold.addColorStop(0, 'rgba(201, 214, 226, 0)');
    fold.addColorStop(0.5, `rgba(201, 214, 226, ${alpha})`);
    fold.addColorStop(1, 'rgba(201, 214, 226, 0)');
    ctx.fillStyle = fold;
    ctx.fillRect(-width, (offset - spread) * height, width * 2, spread * 2 * height);
  }
  ctx.restore();

  // Woven checker: over/under threads.
  const cell = Math.max(3, Math.round(width / 420));
  const tile = document.createElement('canvas');
  tile.width = cell * 2;
  tile.height = cell * 2;
  const tileCtx = tile.getContext('2d')!;
  tileCtx.fillStyle = 'rgba(255, 255, 255, 0.028)';
  tileCtx.fillRect(0, 0, cell, cell);
  tileCtx.fillRect(cell, cell, cell, cell);
  tileCtx.fillStyle = 'rgba(0, 0, 0, 0.22)';
  tileCtx.fillRect(cell, 0, cell, cell);
  tileCtx.fillRect(0, cell, cell, cell);
  const weave = ctx.createPattern(tile, 'repeat');
  if (weave) {
    ctx.fillStyle = weave;
    ctx.fillRect(0, 0, width, height);
  }

  const vignette = ctx.createRadialGradient(
    width / 2, height / 2, Math.min(width, height) * 0.32,
    width / 2, height / 2, Math.max(width, height) * 0.78,
  );
  vignette.addColorStop(0, 'rgba(0, 0, 0, 0)');
  vignette.addColorStop(1, 'rgba(0, 0, 0, 0.62)');
  ctx.fillStyle = vignette;
  ctx.fillRect(0, 0, width, height);

  return fabric;
}

interface Stage {
  /** Wordmark box on screen, in canvas pixels. */
  x: number;
  y: number;
  scale: number;
  width: number;
  height: number;
}

function stageFor(width: number, height: number): Stage {
  const stageWidth = Math.min(width * 0.72, 760 * (width / Math.max(1, window.innerWidth)), height * 0.52 * (WORDMARK_WIDTH / WORDMARK_HEIGHT));
  const scale = stageWidth / WORDMARK_WIDTH;
  const stageHeight = WORDMARK_HEIGHT * scale;
  return {
    x: (width - stageWidth) / 2,
    // A touch above centre, leaving room for the tagline below.
    y: height * 0.46 - stageHeight / 2,
    scale,
    width: stageWidth,
    height: stageHeight,
  };
}

function drawScene(ctx: CanvasRenderingContext2D, fabric: HTMLCanvasElement, elapsed: number) {
  const { width, height } = ctx.canvas;
  const stage = stageFor(width, height);
  const centreY = stage.y + stage.height / 2;

  ctx.fillStyle = '#030303';
  ctx.fillRect(0, 0, width, height);

  // Fabric fades in, with a slow breathing spotlight over it.
  ctx.globalAlpha = sm(elapsed / 700);
  ctx.drawImage(fabric, 0, 0);
  const spotX = width / 2 + Math.sin(elapsed * 0.001) * width * 0.06;
  const spot = ctx.createRadialGradient(spotX, height * 0.44, 0, spotX, height * 0.44, Math.max(width, height) * 0.55);
  spot.addColorStop(0, 'rgba(201, 214, 226, 0.055)');
  spot.addColorStop(1, 'rgba(201, 214, 226, 0)');
  ctx.fillStyle = spot;
  ctx.fillRect(0, 0, width, height);
  ctx.globalAlpha = 1;

  // Bass ripple in the cloth while the line crosses.
  const bass = sm((elapsed - 150) / 600) * (1 - sm((elapsed - REVEAL_START_MS) / 700));
  if (bass > 0) {
    for (let ring = 0; ring < 3; ring++) {
      const phase = (elapsed / 1100 + ring / 3) % 1;
      ctx.beginPath();
      ctx.arc(width / 2, centreY, phase * stage.width * 0.85, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(143, 165, 184, ${(1 - phase) * 0.07 * bass})`;
      ctx.lineWidth = 1.4;
      ctx.stroke();
    }
  }

  // One pulse ring as the wordmark completes.
  if (elapsed > PULSE_START_MS) {
    const pulse = sm((elapsed - PULSE_START_MS) / 150) * (1 - sm((elapsed - 2800) / 150));
    if (pulse > 0) {
      ctx.beginPath();
      ctx.arc(width / 2, centreY, ((elapsed - PULSE_START_MS) / 450) * stage.width * 0.72, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(201, 214, 226, ${0.13 * pulse})`;
      ctx.lineWidth = 1.6;
      ctx.stroke();
    }
  }

  // The silver line: head travels left to right, cloth vibrating behind it,
  // fading as the pen takes over the writing.
  const lineVisibility = sm((elapsed - LINE_START_MS) / 250) * (1 - sm((elapsed - 1250) / 450));
  if (lineVisibility > 0) {
    const travel = wr((elapsed - LINE_START_MS) / (REVEAL_START_MS - LINE_START_MS));
    const headX = stage.x - stage.width * 0.08 + travel * stage.width * 1.16;
    const vibration = sm((elapsed - 650) / 500) * (1 - 0.8 * sm((elapsed - 1250) / 400));
    ctx.beginPath();
    const trail = stage.width * 0.62;
    for (let x = Math.max(0, headX - trail); x <= headX; x += 6) {
      const y = centreY + Math.sin(x * 0.012 - elapsed * 0.005) * 3.2 * vibration;
      if (x === Math.max(0, headX - trail)) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    const lineGradient = ctx.createLinearGradient(headX - trail, 0, headX, 0);
    lineGradient.addColorStop(0, 'rgba(201, 214, 226, 0)');
    lineGradient.addColorStop(1, `rgba(238, 243, 251, ${0.85 * lineVisibility})`);
    ctx.strokeStyle = lineGradient;
    ctx.lineWidth = 1.3;
    ctx.stroke();

    const headGlow = ctx.createRadialGradient(headX, centreY, 0, headX, centreY, 26);
    headGlow.addColorStop(0, `rgba(255, 255, 255, ${0.9 * lineVisibility})`);
    headGlow.addColorStop(0.25, `rgba(201, 214, 226, ${0.35 * lineVisibility})`);
    headGlow.addColorStop(1, 'rgba(201, 214, 226, 0)');
    ctx.fillStyle = headGlow;
    ctx.beginPath();
    ctx.arc(headX, centreY, 26, 0, Math.PI * 2);
    ctx.fill();
  }

  // Wordmark: clip to the glyph shapes (even-odd), then reveal by stroking
  // the pen's weighted prefix at lineWidth 45.9 inside that clip. Silver
  // pass first; the ivory pass follows INK_LAG_MS behind, so the ink cools
  // behind the light. Dropping the clip is what once left a white rectangle
  // on the phone — both halves are load-bearing.
  const silver = penAt(route, wr((elapsed - REVEAL_START_MS) / REVEAL_MS));
  const ivory = penAt(route, wr((elapsed - REVEAL_START_MS - INK_LAG_MS) / REVEAL_MS));

  ctx.save();
  ctx.translate(stage.x, stage.y);
  ctx.scale(stage.scale, stage.scale);

  if (elapsed >= REVEAL_START_MS) {
    // Fast layered drop shadow (avoids per-frame Canvas2D filter blur, which
    // dropped frames heavily during startup on Windows).
    ctx.save();
    ctx.translate(4, 8);
    ctx.clip(glyphs, 'evenodd');
    ctx.globalAlpha = 0.36;
    strokePrefix(ctx, silver, '#000');
    ctx.restore();

    ctx.save();
    ctx.clip(glyphs, 'evenodd');
    strokePrefix(ctx, silver, '#eef3fb');

    if (elapsed >= REVEAL_START_MS + INK_LAG_MS) {
      strokePrefix(ctx, ivory, getIvoryGradient(ctx));
      const thread = threadPattern(ctx);
      if (thread) strokePrefix(ctx, ivory, thread);
    }

    // Inner glow riding the pen head, hidden while the pen is lifted.
    const glowAlpha = 0.85 * sm((elapsed - REVEAL_START_MS) / 200) * (1 - sm((elapsed - 2400) / 250));
    if (!silver.jumping && !silver.done && glowAlpha > 0) {
      const glow = ctx.createRadialGradient(silver.head.x, silver.head.y, 0, silver.head.x, silver.head.y, 38);
      glow.addColorStop(0, `rgba(255, 255, 255, ${0.95 * glowAlpha})`);
      glow.addColorStop(0.3, `rgba(230, 237, 247, ${0.35 * glowAlpha})`);
      glow.addColorStop(1, 'rgba(207, 216, 228, 0)');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(silver.head.x, silver.head.y, 38, 0, Math.PI * 2);
      ctx.fill();
    }

    // Sheen sweep across the finished wordmark.
    if (elapsed > SHEEN_START_MS) {
      const sweep = sm((elapsed - SHEEN_START_MS) / (TOTAL_MS - FADE_MS - SHEEN_START_MS));
      const sheenX = -170 + sweep * (WORDMARK_WIDTH + 340);
      ctx.save();
      ctx.translate(sheenX, 0);
      ctx.transform(1, 0, Math.tan((-18 * Math.PI) / 180), 1, 0, 0);
      const sheen = ctx.createLinearGradient(-85, 0, 85, 0);
      sheen.addColorStop(0, 'rgba(255, 255, 255, 0)');
      sheen.addColorStop(0.5, 'rgba(255, 255, 255, 0.5)');
      sheen.addColorStop(1, 'rgba(255, 255, 255, 0)');
      ctx.fillStyle = sheen;
      ctx.fillRect(-85, -20, 170, WORDMARK_HEIGHT + 40);
      ctx.restore();
    }
    ctx.restore();

    // Pen-head halo + bright dot, outside the glyph clip.
    const fxAlpha = sm((elapsed - 1000) / 200) * (1 - sm((elapsed - 2550) / 250));
    if (!silver.jumping && fxAlpha > 0) {
      const halo = ctx.createRadialGradient(silver.head.x, silver.head.y, 0, silver.head.x, silver.head.y, 15);
      halo.addColorStop(0, `rgba(255, 255, 255, ${0.8 * fxAlpha})`);
      halo.addColorStop(1, 'rgba(255, 255, 255, 0)');
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(silver.head.x, silver.head.y, 15, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = `rgba(255, 255, 255, ${fxAlpha})`;
      ctx.beginPath();
      ctx.arc(silver.head.x, silver.head.y, 2.2, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();

  // Tagline: fades in under the wordmark while its tracking eases in.
  const taglineAlpha = sm((elapsed - TAGLINE_START_MS) / 650);
  if (taglineAlpha > 0) {
    const size = Math.max(10, stage.width * 0.025);
    const tracking = 0.62 - 0.12 * sm((elapsed - TAGLINE_START_MS) / 700);
    ctx.save();
    ctx.globalAlpha = taglineAlpha;
    ctx.fillStyle = '#8fa5b8';
    ctx.font = `300 ${size}px "Tenor Sans", Jost, "Segoe UI", system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    if ('letterSpacing' in ctx) {
      (ctx as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = `${tracking}em`;
    }
    const ratio = width / Math.max(1, window.innerWidth);
    const gap = Math.min(52 * ratio, Math.max(28 * ratio, height * 0.06));
    // Letter-spacing trails the last glyph; nudge back by half a step.
    ctx.fillText('FEEL EVERY FREQUENCY.', width / 2 + (tracking * size) / 2, stage.y + stage.height + gap);
    ctx.restore();
  }
}

export function WavrOpening() {
  const [gone, setGone] = useState(false);
  const overlayRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const startRef = useRef<number | null>(null);
  const skipAtRef = useRef<number | null>(null);
  const soundRef = useRef<OpeningSound | null>(null);
  const soundStartedRef = useRef(false);

  useEffect(() => {
    const overlay = overlayRef.current;
    const canvas = canvasRef.current;
    if (!overlay || !canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      setGone(true);
      return;
    }

    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const speed = reducedMotion ? 4 : 1;
    let fabric: HTMLCanvasElement | null = null;
    let frame = 0;
    let finished = false;

    const resize = () => {
      // Cap at 1.5x DPR to keep the opening razor-sharp without quadrupling
      // full-screen canvas fill-rate cost during app boot.
      const ratio = Math.min(window.devicePixelRatio || 1, 1.5);
      canvas.width = Math.round(window.innerWidth * ratio);
      canvas.height = Math.round(window.innerHeight * ratio);
      fabric = renderFabric(canvas.width, canvas.height);
    };
    resize();
    window.addEventListener('resize', resize);

    const finish = () => {
      if (finished) return;
      finished = true;
      cancelAnimationFrame(frame);
      soundRef.current?.stop(60);
      soundRef.current = null;
      setGone(true);
    };

    const tick = (now: number) => {
      if (finished) return;
      // The clock starts at the first frame, then runs on elapsed ms.
      if (startRef.current === null) startRef.current = now;
      const elapsed = (now - startRef.current) * speed;

      let opacity = 1;
      if (skipAtRef.current !== null) {
        const fade = (now - skipAtRef.current) / FADE_MS;
        if (fade >= 1) {
          finish();
          return;
        }
        opacity = 1 - sm(fade);
      } else if (elapsed >= TOTAL_MS) {
        finish();
        return;
      } else if (elapsed > TOTAL_MS - FADE_MS) {
        opacity = 1 - sm((elapsed - (TOTAL_MS - FADE_MS)) / FADE_MS);
      }
      overlay.style.opacity = String(opacity);
      overlay.style.transform = opacity < 1 ? `translate3d(0,0,0) scale(${(1 + (1 - opacity) * 0.032).toFixed(4)})` : 'translate3d(0,0,0)';
      // Once fading, the app underneath is the surface: clicks (the bottom
      // player bar included) must land there, not on a vanishing overlay.
      overlay.style.pointerEvents = opacity < 1 ? 'none' : 'auto';

      // SFX at the reveal (1.15 s), checked against playback at that
      // moment: silent if music is already playing, and never started
      // after a skip.
      if (
        !reducedMotion &&
        !soundStartedRef.current &&
        skipAtRef.current === null &&
        elapsed >= OPENING_SOUND_START_MS
      ) {
        soundStartedRef.current = true;
        const player = usePlayer.getState();
        const musicAlreadyPlaying =
          player.status === 'playing' ||
          player.status === 'buffering' ||
          player.mixing ||
          Array.from(document.querySelectorAll<HTMLMediaElement>('audio, video')).some((el) => !el.paused && !el.ended);
        soundRef.current = startOpeningSound(musicAlreadyPlaying);
      }

      if (fabric) drawScene(ctx, fabric, Math.min(elapsed, TOTAL_MS));
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    // Hard stop: if rAF stalls (occluded/minimised window), the overlay must
    // still leave — a stuck full-screen layer makes the whole app, player
    // bar included, look click-dead.
    const safety = setTimeout(finish, TOTAL_MS / speed + 1000);

    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' || event.key === 'Enter' || event.key === ' ') skip();
    };
    const skip = () => {
      if (skipAtRef.current !== null || finished) return;
      skipAtRef.current = performance.now();
      soundRef.current?.stop(FADE_MS);
    };
    overlay.addEventListener('pointerdown', skip);
    window.addEventListener('keydown', onKey);

    return () => {
      // StrictMode remounts land here too: stop the loop and listeners, but
      // keep the clock and sound in refs so the second mount resumes the
      // same opening instead of restarting it.
      cancelAnimationFrame(frame);
      clearTimeout(safety);
      window.removeEventListener('resize', resize);
      overlay.removeEventListener('pointerdown', skip);
      window.removeEventListener('keydown', onKey);
    };
  }, []);

  if (gone) return null;

  return (
    <div
      ref={overlayRef}
      aria-hidden="true"
      className="fixed inset-0 cursor-pointer bg-[#030303]"
      style={{ zIndex: 10002, willChange: 'opacity, transform', contain: 'strict', transform: 'translate3d(0,0,0)' }}
    >
      <canvas ref={canvasRef} className="absolute inset-0 h-full w-full" />
    </div>
  );
}
