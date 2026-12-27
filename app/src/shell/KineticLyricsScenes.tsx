import { useEffect, useMemo, useRef, useState } from 'react';
import type { LyricLine, LyricWord } from '@/lyrics/model';
import { BroadcastIcon, broadcastIconKey } from './BroadcastIcons';
import { iconForLine, iconForWord } from './wordIcons';

const MONO_STACK = "'JetBrains Mono', 'SF Mono', 'Fira Code', ui-monospace, Menlo, monospace";

export interface SceneProps {
  lines: ReadonlyArray<{ line: LyricLine; words: LyricWord[] }>;
  currentIdx: number;
  posMs: number;
  highlight: string;
  basePx: number;
  wordIdx: number;
  onSeek: (timeMs: number) => void;
  showIcons?: boolean;
}

/** Codestyle & Codestyle Visual: typed monospace lyric with blinking red cursor. */
export function CodestyleScene({ lines, currentIdx, posMs, highlight, basePx, onSeek, showIcons = false }: SceneProps) {
  const start = Math.max(0, currentIdx - 2);
  const slice = lines.slice(start, currentIdx + 3);

  return (
    <div
      className="flex min-h-0 flex-1 flex-col justify-center overflow-hidden px-6 py-8"
      style={{ fontFamily: MONO_STACK }}
    >
      <div className="mx-auto w-full max-w-[680px] rounded-[20px] border border-white/12 bg-black/55 p-5 shadow-[0_20px_50px_rgba(0,0,0,0.45)] backdrop-blur-xl">
        <div className="mb-3 flex items-center gap-2 border-b border-white/10 pb-2.5">
          <span className="size-2.5 rounded-full bg-[#ff5f57]" />
          <span className="size-2.5 rounded-full bg-[#febc2e]" />
          <span className="size-2.5 rounded-full bg-[#28c840]" />
          <span className="ml-2 text-[11px] text-white/45">lyrics.ts — live</span>
        </div>
        <div className="flex flex-col gap-2.5">
          {slice.map((entry, local) => {
            const globalIdx = start + local;
            const isCurrent = globalIdx === currentIdx;
            const isPast = globalIdx < currentIdx;
            const activeWords = isCurrent
              ? entry.words.filter((w) => posMs >= w.startMs)
              : isPast
                ? entry.words
                : entry.words;

            return (
              <button
                key={`${globalIdx}-${entry.line.timeMs}`}
                type="button"
                onClick={() => onSeek(entry.line.timeMs)}
                className="flex items-start gap-3 text-left transition-opacity duration-200"
                style={{ opacity: isCurrent ? 1 : isPast ? 0.42 : 0.28 }}
              >
                <span className="w-7 flex-none pt-1 text-right text-[11px] text-white/30">
                  {String(globalIdx + 1).padStart(2, '0')}
                </span>
                <span
                  className="min-w-0 flex-1 break-words"
                  style={{ fontSize: `${Math.max(14, basePx * 0.62)}px`, lineHeight: 1.55 }}
                >
                  <span className="mr-2 text-[#8fa5b8]/70">sing(</span>
                  <span style={{ color: isCurrent ? highlight : 'rgba(255,255,255,0.8)' }}>
                    &quot;
                    {activeWords.map((w, wi) => {
                      const icon = showIcons ? iconForWord(w.text) : null;
                      return (
                        <span key={wi}>
                          {wi > 0 ? ' ' : ''}
                          {w.text}
                          {icon ? <span className="ml-1 inline-block text-[0.9em]">{icon}</span> : null}
                        </span>
                      );
                    })}
                    &quot;
                  </span>
                  <span className="ml-1 text-[#8fa5b8]/70">);</span>
                  {isCurrent && (
                    <span
                      className="ml-1 inline-block h-[1.05em] w-[3px] animate-pulse align-middle bg-[#fa2d48]"
                      style={{ boxShadow: '0 0 10px #fa2d48' }}
                    />
                  )}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

/** Branches: a glowing path draws itself and each word lights a node along it. */
export function BranchesScene({ lines, currentIdx, posMs, highlight, basePx, wordIdx, onSeek }: SceneProps) {
  const entry = lines[currentIdx]!;
  const words = entry.words;

  return (
    <div
      className="relative flex min-h-0 flex-1 flex-col justify-center overflow-hidden px-6 py-8"
      onClick={() => onSeek(entry.line.timeMs)}
    >
      <div className="relative mx-auto flex w-full max-w-[540px] flex-col gap-3">
        <div className="pointer-events-none absolute top-3 bottom-3 left-5 w-[2px] rounded-full bg-white/15" />
        {words.map((w, i) => {
          const isCurrent = i === wordIdx;
          const isSung = i < wordIdx || (wordIdx === -1 && posMs >= w.endMs);
          const indent = i % 2 === 0 ? 0 : 28;
          return (
            <div
              key={`${currentIdx}-${i}`}
              className="relative flex items-center gap-4 pl-12 transition-all duration-300"
              style={{
                opacity: isCurrent ? 1 : isSung ? 0.78 : 0.3,
                transform: `translateX(${indent}px) scale(${isCurrent ? 1.04 : 1})`,
                transitionTimingFunction: 'cubic-bezier(0.22, 1.3, 0.36, 1)',
              }}
            >
              <span
                className="pointer-events-none absolute left-5 h-[2px] transition-all duration-300"
                style={{
                  width: `${24}px`,
                  background: isSung || isCurrent ? highlight : 'rgba(255,255,255,0.2)',
                  marginLeft: `${-indent}px`,
                }}
              />
              <span
                className="absolute left-[14px] size-3 rounded-full border-2 transition-all duration-300"
                style={{
                  marginLeft: `${-indent}px`,
                  borderColor: isSung || isCurrent ? highlight : 'rgba(255,255,255,0.35)',
                  background: isCurrent ? highlight : isSung ? `${highlight}88` : 'transparent',
                  boxShadow: isCurrent ? `0 0 18px ${highlight}` : 'none',
                }}
              />
              <span
                className="font-bold tracking-tight"
                style={{
                  fontSize: `${Math.max(18, basePx * 0.78)}px`,
                  lineHeight: 1.4,
                  color: isCurrent ? highlight : '#ffffff',
                  textShadow: isCurrent ? `0 0 22px ${highlight}88` : 'none',
                }}
              >
                {w.text}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** Web: each line spun into a glowing radial spider web with a strand per word. */
export function WebScene({ lines, currentIdx, posMs, highlight, basePx, wordIdx, onSeek }: SceneProps) {
  const entry = lines[currentIdx]!;
  const words = entry.words.slice(0, 12);
  const cx = 200;
  const cy = 200;
  const outer = 148;

  return (
    <div
      className="relative flex min-h-0 flex-1 flex-col items-center justify-center overflow-hidden px-4"
      onClick={() => onSeek(entry.line.timeMs)}
    >
      <div className="relative aspect-square w-[min(90%,420px)]">
        <svg viewBox="0 0 400 400" className="size-full overflow-visible">
          {[46, 92, 138].map((r) => (
            <circle key={r} cx={cx} cy={cy} r={r} fill="none" stroke="rgba(255,255,255,0.12)" strokeWidth="1" />
          ))}
          {words.map((w, i) => {
            const angle = (i / Math.max(1, words.length)) * Math.PI * 2 - Math.PI / 2;
            const x = cx + Math.cos(angle) * outer;
            const y = cy + Math.sin(angle) * outer;
            const lit = i <= wordIdx || (wordIdx === -1 && posMs >= w.endMs);
            return (
              <line
                key={i}
                x1={cx}
                y1={cy}
                x2={x}
                y2={y}
                stroke={lit ? highlight : 'rgba(255,255,255,0.16)'}
                strokeWidth={i === wordIdx ? 2.6 : 1.1}
                opacity={lit ? 0.9 : 0.45}
              />
            );
          })}
          {words.map((_, i) => {
            const next = (i + 1) % Math.max(1, words.length);
            const a1 = (i / Math.max(1, words.length)) * Math.PI * 2 - Math.PI / 2;
            const a2 = (next / Math.max(1, words.length)) * Math.PI * 2 - Math.PI / 2;
            const r = 104;
            const lit = i <= wordIdx;
            return (
              <line
                key={`ring-${i}`}
                x1={cx + Math.cos(a1) * r}
                y1={cy + Math.sin(a1) * r}
                x2={cx + Math.cos(a2) * r}
                y2={cy + Math.sin(a2) * r}
                stroke={lit ? highlight : 'rgba(255,255,255,0.1)'}
                strokeWidth={lit ? 1.5 : 0.8}
              />
            );
          })}
        </svg>
        {words.map((w, i) => {
          const angle = (i / Math.max(1, words.length)) * Math.PI * 2 - Math.PI / 2;
          const pctX = 50 + Math.cos(angle) * 38;
          const pctY = 50 + Math.sin(angle) * 38;
          const isCurrent = i === wordIdx;
          const isSung = i < wordIdx;
          return (
            <span
              key={i}
              className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 whitespace-nowrap font-bold transition-all duration-300"
              style={{
                left: `${pctX}%`,
                top: `${pctY}%`,
                fontSize: `${Math.max(13, basePx * (isCurrent ? 0.68 : 0.5))}px`,
                color: isCurrent ? highlight : isSung ? 'rgba(255,255,255,0.9)' : 'rgba(255,255,255,0.34)',
                textShadow: isCurrent ? `0 0 18px ${highlight}` : 'none',
                transform: `translate(-50%, -50%) scale(${isCurrent ? 1.18 : 1})`,
              }}
            >
              {w.text}
            </span>
          );
        })}
      </div>
    </div>
  );
}

/** Constellation (Video 2 exact look): 4-point star nodes, thin connecting vectors, glowing ring on active star, big bold active word vs tiny dim surrounding words. */
export function ConstellationScene({ lines, currentIdx, posMs, highlight, basePx, wordIdx, onSeek }: SceneProps) {
  const entry = lines[currentIdx]!;
  const words = entry.words.slice(0, 10);

  const stars = useMemo(
    () =>
      words.map((_, i) => {
        const seed = (currentIdx + 1) * 37 + i * 23;
        const x = 10 + (i / Math.max(1, words.length - 1)) * 80;
        const y = 22 + ((Math.sin(seed) * 0.5 + 0.5) * 52);
        return { x, y };
      }),
    [currentIdx, words.length],
  );

  return (
    <div
      className="relative flex min-h-0 flex-1 flex-col items-center justify-center overflow-hidden bg-black/55 px-4"
      onClick={() => onSeek(entry.line.timeMs)}
    >
      <div className="relative h-[min(78%,420px)] w-full max-w-[740px]">
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 size-full">
          {stars.map((s, i) => {
            if (i === 0) return null;
            const prev = stars[i - 1]!;
            const lit = i <= wordIdx;
            return (
              <line
                key={i}
                x1={prev.x}
                y1={prev.y}
                x2={s.x}
                y2={s.y}
                stroke={highlight}
                strokeOpacity={lit ? 0.62 : 0.22}
                strokeWidth={lit ? 0.35 : 0.22}
              />
            );
          })}
        </svg>
        {words.map((w, i) => {
          const s = stars[i]!;
          const isCurrent = i === wordIdx;
          const isSung = i < wordIdx || (wordIdx === -1 && posMs >= w.endMs);
          return (
            <div
              key={i}
              className="absolute flex -translate-x-1/2 -translate-y-1/2 flex-col items-center gap-1 transition-all duration-300"
              style={{ left: `${s.x}%`, top: `${s.y}%` }}
            >
              {/* 4-point sparkle star node + active circular halo ring */}
              <div className="relative grid place-items-center">
                {isCurrent && (
                  <span
                    className="absolute size-7 rounded-full border transition-all duration-300"
                    style={{
                      borderColor: `${highlight}aa`,
                      boxShadow: `0 0 18px ${highlight}88, inset 0 0 10px ${highlight}44`,
                    }}
                  />
                )}
                <svg
                  width={isCurrent ? 18 : 11}
                  height={isCurrent ? 18 : 11}
                  viewBox="0 0 24 24"
                  fill={highlight}
                  style={{
                    opacity: isCurrent ? 1 : isSung ? 0.78 : 0.42,
                    filter: isCurrent ? `drop-shadow(0 0 8px ${highlight})` : 'none',
                  }}
                >
                  <path d="M12 1.5 14.3 9.7 22.5 12l-8.2 2.3L12 22.5l-2.3-8.2L1.5 12l8.2-2.3L12 1.5Z" />
                </svg>
              </div>
              <span
                className="whitespace-nowrap transition-all duration-300"
                style={{
                  fontSize: `${isCurrent ? Math.max(22, basePx * 0.92) : Math.max(11, basePx * 0.36)}px`,
                  fontWeight: isCurrent ? 800 : 400,
                  lineHeight: 1.35,
                  color: highlight,
                  opacity: isCurrent ? 1 : isSung ? 0.72 : 0.46,
                  textShadow: isCurrent ? `0 0 22px ${highlight}99` : 'none',
                }}
              >
                {w.text}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** Broadcast (Video 1 exact look): centered bold album-colored words, active word inside a solid highlight box with dark knocked-out text, and monochrome vector silhouette icons inline. */
export function BroadcastScene({ lines, currentIdx, posMs, highlight, basePx, wordIdx, onSeek }: SceneProps) {
  const entry = lines[currentIdx]!;
  return (
    <div
      className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-black/55 px-6"
      onClick={() => onSeek(entry.line.timeMs)}
    >
      <div
        className="flex max-w-[820px] flex-wrap items-center justify-center gap-x-2.5 gap-y-2 text-center font-black tracking-[-0.03em]"
        style={{
          fontSize: `${Math.max(26, basePx * 1.32)}px`,
          lineHeight: 1.24,
          color: highlight,
        }}
      >
        {entry.words.map((w, i) => {
          const isCurrent = i === wordIdx;
          const iconKey = broadcastIconKey(w.text);
          const entered = posMs >= w.startMs - 80;
          return (
            <span
              key={`${currentIdx}-${i}`}
              className="inline-flex items-center gap-1.5 transition-all duration-200"
              style={{
                opacity: entered ? 1 : 0.48,
                transform: isCurrent
                  ? 'scale(1.06) rotate(-0.8deg)'
                  : entered
                    ? 'scale(1) rotate(0deg)'
                    : 'scale(0.94) rotate(2deg)',
                transitionTimingFunction: 'cubic-bezier(0.22, 1.35, 0.36, 1)',
              }}
            >
              {iconKey && (
                <span style={{ color: highlight, filter: `drop-shadow(0 0 8px ${highlight}66)` }}>
                  <BroadcastIcon name={iconKey} size="0.88em" />
                </span>
              )}
              <span
                className={isCurrent ? 'rounded-[6px] px-2 py-0.5' : undefined}
                style={
                  isCurrent
                    ? {
                        backgroundColor: highlight,
                        color: '#0a0a0c',
                        boxShadow: `0 0 22px ${highlight}77`,
                      }
                    : {
                        textShadow: `0 0 18px ${highlight}44`,
                      }
                }
              >
                {w.text}
              </span>
            </span>
          );
        })}
      </div>
    </div>
  );
}

/** Magnetic dot canvas: either a spinning dotted vinyl Record or a swaying dotted Rose that parts around your pointer. */
export function MagneticDotScene({
  lines,
  currentIdx,
  highlight,
  basePx,
  wordIdx,
  onSeek,
  shape,
}: SceneProps & { shape: 'record' | 'rose' }) {
  const entry = lines[currentIdx]!;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const pointerRef = useRef<{ x: number; y: number; active: boolean }>({ x: 0, y: 0, active: false });

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let raf = 0;
    const start = performance.now();

    const draw = (now: number) => {
      const t = (now - start) / 1000;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const rect = canvas.getBoundingClientRect();
      const w = Math.max(1, Math.round(rect.width));
      const h = Math.max(1, Math.round(rect.height));
      if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
        canvas.width = w * dpr;
        canvas.height = h * dpr;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      const cx = w / 2;
      const cy = h / 2;
      const maxR = Math.min(w, h) * 0.4;
      const ptr = pointerRef.current;

      if (shape === 'record') {
        const rings = 11;
        for (let r = 1; r <= rings; r++) {
          const radius = (r / rings) * maxR;
          const count = Math.max(12, Math.round(r * 11));
          const speed = 0.25 + (rings - r) * 0.015;
          for (let i = 0; i < count; i++) {
            const angle = (i / count) * Math.PI * 2 + t * speed;
            let px = cx + Math.cos(angle) * radius;
            let py = cy + Math.sin(angle) * radius;
            if (ptr.active) {
              const dx = px - ptr.x;
              const dy = py - ptr.y;
              const dist = Math.hypot(dx, dy);
              if (dist < 78 && dist > 1) {
                const push = ((78 - dist) / 78) * 26;
                px += (dx / dist) * push;
                py += (dy / dist) * push;
              }
            }
            const isLabel = r <= 2;
            ctx.beginPath();
            ctx.arc(px, py, isLabel ? 2.4 : 1.7, 0, Math.PI * 2);
            ctx.fillStyle = isLabel ? highlight : r % 2 === 0 ? 'rgba(201,214,226,0.52)' : 'rgba(255,255,255,0.22)';
            ctx.fill();
          }
        }
      } else {
        // Magnetic Rose: parametric rhodonea petals swaying gently in dots.
        const sway = Math.sin(t * 0.7) * 0.09;
        const points = 260;
        for (let i = 0; i < points; i++) {
          const theta = (i / points) * Math.PI * 2;
          const petal = Math.cos(5 * theta);
          const layer = 0.36 + 0.64 * Math.abs(petal);
          const rad = maxR * layer * (0.94 + 0.06 * Math.sin(t * 1.4 + theta * 2));
          let px = cx + Math.cos(theta + sway) * rad;
          let py = cy + Math.sin(theta + sway) * rad * 0.92;
          if (ptr.active) {
            const dx = px - ptr.x;
            const dy = py - ptr.y;
            const dist = Math.hypot(dx, dy);
            if (dist < 82 && dist > 1) {
              const push = ((82 - dist) / 82) * 30;
              px += (dx / dist) * push;
              py += (dy / dist) * push;
            }
          }
          const activeDot = i % 7 === 0;
          ctx.beginPath();
          ctx.arc(px, py, activeDot ? 2.8 : 1.8, 0, Math.PI * 2);
          ctx.fillStyle = activeDot ? highlight : 'rgba(244, 114, 182, 0.45)';
          ctx.fill();
        }
      }

      raf = requestAnimationFrame(draw);
    };

    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [highlight, shape]);

  return (
    <div
      className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden"
      onPointerMove={(e) => {
        const rect = e.currentTarget.getBoundingClientRect();
        pointerRef.current = { x: e.clientX - rect.left, y: e.clientY - rect.top, active: true };
      }}
      onPointerLeave={() => {
        pointerRef.current.active = false;
      }}
      onClick={() => onSeek(entry.line.timeMs)}
    >
      <canvas ref={canvasRef} className="absolute inset-0 size-full" />
      <div className="pointer-events-none relative z-[1] flex max-w-[85%] flex-wrap items-center justify-center gap-x-2.5 gap-y-1 text-center">
        {entry.words.map((w, i) => {
          const isCurrent = i === wordIdx;
          return (
            <span
              key={i}
              className="font-black tracking-tight transition-all duration-200"
              style={{
                fontSize: `${Math.max(20, basePx * (isCurrent ? 1.12 : 0.86))}px`,
                lineHeight: 1.38,
                color: isCurrent ? highlight : i < wordIdx ? '#ffffff' : 'rgba(255,255,255,0.45)',
                textShadow: isCurrent ? `0 0 24px ${highlight}` : '0 2px 12px rgba(0,0,0,0.8)',
              }}
            >
              {w.text}
            </span>
          );
        })}
      </div>
    </div>
  );
}

/** Native Design — Money: lyrics formatted as sleek payment cards. */
export function MoneyScene({ lines, currentIdx, highlight, onSeek }: SceneProps) {
  const start = Math.max(0, currentIdx - 2);
  const slice = lines.slice(start, currentIdx + 2);
  return (
    <div className="flex min-h-0 flex-1 flex-col justify-center gap-3 overflow-hidden px-6 py-8">
      {slice.map((entry, local) => {
        const idx = start + local;
        const isCurrent = idx === currentIdx;
        const amt = ((entry.line.timeMs % 900) / 100 + 1.25).toFixed(2);
        return (
          <button
            key={`${idx}-${entry.line.timeMs}`}
            type="button"
            onClick={() => onSeek(entry.line.timeMs)}
            className="mx-auto flex w-full max-w-[460px] items-center gap-3.5 rounded-[20px] border px-4 py-3 text-left backdrop-blur-xl transition-all duration-300"
            style={{
              opacity: isCurrent ? 1 : 0.42,
              transform: isCurrent ? 'scale(1.02)' : 'scale(0.96)',
              background: isCurrent ? 'rgba(255,255,255,0.14)' : 'rgba(255,255,255,0.05)',
              borderColor: isCurrent ? `${highlight}66` : 'rgba(255,255,255,0.12)',
            }}
          >
            <span className="grid size-10 flex-none place-items-center rounded-2xl bg-white/10 text-lg">
              {iconForLine(entry.line.text)}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[15px] font-bold leading-[1.35] text-white">
                {entry.line.text}
              </span>
              <span className="block text-[11px] text-white/45">Wavr Pay · Track note #{idx + 1}</span>
            </span>
            <span className="flex-none text-[14px] font-bold" style={{ color: isCurrent ? highlight : 'rgba(255,255,255,0.65)' }}>
              +${amt}
            </span>
          </button>
        );
      })}
    </div>
  );
}

/** Native Design — Map: stylized dark route grid with a glowing pin per line. */
export function MapScene({ lines, currentIdx, highlight, basePx, onSeek }: SceneProps) {
  const start = Math.max(0, currentIdx - 1);
  const stops = lines.slice(start, currentIdx + 3);
  return (
    <div className="relative flex min-h-0 flex-1 flex-col justify-center overflow-hidden px-6 py-8">
      <div
        className="pointer-events-none absolute inset-4 rounded-[24px] border border-white/10 opacity-45"
        style={{
          backgroundImage:
            'linear-gradient(rgba(143,165,184,0.14) 1px, transparent 1px), linear-gradient(90deg, rgba(143,165,184,0.14) 1px, transparent 1px)',
          backgroundSize: '34px 34px',
        }}
      />
      <div className="relative z-[1] mx-auto flex w-full max-w-[480px] flex-col gap-3">
        {stops.map((entry, local) => {
          const idx = start + local;
          const isCurrent = idx === currentIdx;
          return (
            <button
              key={`${idx}-${entry.line.timeMs}`}
              type="button"
              onClick={() => onSeek(entry.line.timeMs)}
              className="flex items-center gap-3 rounded-[18px] border px-4 py-3 text-left backdrop-blur-lg transition-all duration-300"
              style={{
                opacity: isCurrent ? 1 : 0.44,
                transform: `translateX(${local % 2 === 0 ? 0 : 18}px) scale(${isCurrent ? 1.02 : 0.96})`,
                background: isCurrent ? 'rgba(12,16,24,0.82)' : 'rgba(12,16,24,0.52)',
                borderColor: isCurrent ? highlight : 'rgba(255,255,255,0.12)',
              }}
            >
              <span
                className="grid size-8 flex-none place-items-center rounded-full text-sm font-bold"
                style={{
                  background: isCurrent ? highlight : 'rgba(255,255,255,0.12)',
                  color: isCurrent ? '#050607' : '#ffffff',
                  boxShadow: isCurrent ? `0 0 18px ${highlight}` : 'none',
                }}
              >
                📍
              </span>
              <span
                className="min-w-0 flex-1 font-bold"
                style={{
                  fontSize: `${Math.max(15, basePx * 0.56)}px`,
                  lineHeight: 1.38,
                  color: isCurrent ? highlight : 'rgba(255,255,255,0.78)',
                }}
              >
                {entry.line.text}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** Native Design — Notifications: frosted lock-screen notification banners stacked line by line. */
export function NotificationsScene({ lines, currentIdx, highlight, onSeek }: SceneProps) {
  const start = Math.max(0, currentIdx - 2);
  const stack = lines.slice(start, currentIdx + 1).reverse();
  const [clockText] = useState(() => new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));

  return (
    <div className="flex min-h-0 flex-1 flex-col justify-center gap-3 overflow-hidden px-6 py-8">
      <div className="mb-2 text-center text-[36px] font-bold tracking-tight text-white/90">{clockText}</div>
      {stack.map((entry, i) => {
        const isCurrent = i === 0;
        const origIdx = currentIdx - i;
        return (
          <button
            key={`${origIdx}-${entry.line.timeMs}`}
            type="button"
            onClick={() => onSeek(entry.line.timeMs)}
            className="mx-auto flex w-full max-w-[460px] flex-col gap-1 rounded-[22px] border px-4 py-3 text-left backdrop-blur-2xl transition-all duration-300"
            style={{
              opacity: isCurrent ? 1 : Math.max(0.32, 0.72 - i * 0.2),
              transform: `scale(${isCurrent ? 1 : 0.96 - i * 0.03})`,
              background: isCurrent ? 'rgba(255,255,255,0.16)' : 'rgba(255,255,255,0.08)',
              borderColor: isCurrent ? `${highlight}55` : 'rgba(255,255,255,0.14)',
            }}
          >
            <div className="flex items-center justify-between text-[11px] text-white/55">
              <span className="font-semibold tracking-wide">wavr · now playing</span>
              <span>{isCurrent ? 'now' : `${i * 4}s ago`}</span>
            </div>
            <div className="text-[16px] font-bold leading-[1.4]" style={{ color: isCurrent ? highlight : '#ffffff' }}>
              {entry.line.text}
            </div>
          </button>
        );
      })}
    </div>
  );
}
