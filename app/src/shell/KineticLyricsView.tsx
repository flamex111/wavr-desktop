import { useEffect, useMemo, useRef, useState } from 'react';
import { FALLBACK_TRIO, loadBackdropTrio } from '@/lib/meshPalette';
import type { LyricLine, LyricWord } from '@/lyrics/model';
import { adjustedLyricsPositionMs, adjustedLyricsSeekTargetSec, useLyricsSettings, type LyricStyleId } from '@/lyrics/settings';
import { getLyricsPlayhead, usePlayer } from '@/state/player';
import { resolveEdgeColors } from './AmbientEdgeGlow';
import {
  BranchesScene,
  BroadcastScene,
  CodestyleScene,
  ConstellationScene,
  MagneticDotScene,
  MapScene,
  MoneyScene,
  NotificationsScene,
  WebScene,
} from './KineticLyricsScenes';
import { iconForWord } from './wordIcons';

const INDIC_FONT_STACK = "'SF Pro Display', 'wavr SF Pro Display', 'DM Sans', 'Nirmala UI', 'Noto Sans Devanagari', system-ui, sans-serif";
const MARK = /^\p{M}$/u;
const VIRAMAS = new Set(['\u094d', '\u09cd', '\u0a4d', '\u0acd', '\u0b4d', '\u0bcd', '\u0c4d', '\u0ccd', '\u0d4d', '\u0dca', '\u200d', '\u200c']);

/** Ensures Indic matras and conjuncts are never split into separate animated spans. */
function graphemeSafeWords(line: LyricLine): LyricWord[] {
  const raw: LyricWord[] =
    line.words.length > 0
      ? line.words
      : (() => {
          const parts = line.text.trim().split(/\s+/).filter(Boolean);
          if (!parts.length) return [];
          const total = Math.max(1800, (line.sungUntilMs ?? line.timeMs + 2800) - line.timeMs);
          const step = total / parts.length;
          return parts.map((text, idx) => ({
            text,
            startMs: line.timeMs + idx * step,
            endMs: idx === parts.length - 1 ? line.timeMs + total : line.timeMs + (idx + 1) * step,
            syllables: [],
          }));
        })();

  const out: LyricWord[] = [];
  for (const w of raw) {
    if (!w.text) continue;
    const firstCp = w.text.codePointAt(0);
    const first = firstCp !== undefined ? String.fromCodePoint(firstCp) : '';
    const prev = out[out.length - 1];
    const prevChars = prev ? [...prev.text] : [];
    const prevLast = prevChars.length ? prevChars[prevChars.length - 1]! : '';
    if (prev && (MARK.test(first) || first === '\u200d' || first === '\u200c' || VIRAMAS.has(prevLast))) {
      prev.text += w.text;
      prev.endMs = Math.max(prev.endMs, w.endMs);
    } else {
      out.push({ ...w });
    }
  }
  return out;
}

function activeLineIndex(lines: LyricLine[], posMs: number): number {
  if (!lines.length) return 0;
  let found = 0;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i]!.timeMs <= posMs) found = i;
    else break;
  }
  return found;
}

function activeWordIndex(words: LyricWord[], posMs: number): number {
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    if (posMs >= w.startMs && posMs < w.endMs) return i;
  }
  if (words.length && posMs >= words[words.length - 1]!.endMs) return words.length - 1;
  return -1;
}

/**
 * Full Verci-inspired animated lyrics engine for wavr-desktop (20 extra styles
 * beside untouched Classic). Supports live demo playback via `demoTimeMs` for
 * the Settings preview window.
 */
export function KineticLyricsView({
  lines,
  full,
  styleId,
  noBlur = false,
  paused = false,
  sourceLabel,
  demoTimeMs,
}: {
  lines: LyricLine[];
  full: boolean;
  styleId: Exclude<LyricStyleId, 'classic'>;
  noBlur?: boolean;
  paused?: boolean;
  sourceLabel?: string;
  demoTimeMs?: number;
}) {
  const status = usePlayer((s) => s.status);
  const seek = usePlayer((s) => s.seek);
  const artworkUrl = usePlayer((s) => s.nowPlaying?.artworkUrl);
  const offsetMs = useLyricsSettings((s) => s.offsetMs);
  const scale = useLyricsSettings((s) => s.lyricScale);
  const colorMode = useLyricsSettings((s) => s.lyricColorMode);
  const customColor = useLyricsSettings((s) => s.lyricCustomColor);
  const position = useLyricsSettings((s) => s.lyricPosition);

  const [posMs, setPosMs] = useState(demoTimeMs ?? 0);
  const [albumAccent, setAlbumAccent] = useState('#f2f6fa');
  const activeRowRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (colorMode !== 'album' || !artworkUrl) return;
    let cancelled = false;
    void loadBackdropTrio(artworkUrl)
      .then((trio) => {
        if (!cancelled) setAlbumAccent(resolveEdgeColors(trio, 'album').primary);
      })
      .catch(() => {
        if (!cancelled) setAlbumAccent(resolveEdgeColors(FALLBACK_TRIO, 'album').primary);
      });
    return () => {
      cancelled = true;
    };
  }, [colorMode, artworkUrl]);

  useEffect(() => {
    if (typeof demoTimeMs === 'number') {
      setPosMs(demoTimeMs);
      return;
    }
    if (paused) return;
    let raf = 0;
    const tick = () => {
      const head = getLyricsPlayhead();
      const rawMs = head ? head.sec * 1000 : 0;
      setPosMs(adjustedLyricsPositionMs(rawMs, offsetMs));
      if (status === 'playing') raf = requestAnimationFrame(tick);
    };
    tick();
    const timer = window.setInterval(tick, 45);
    return () => {
      cancelAnimationFrame(raf);
      window.clearInterval(timer);
    };
  }, [demoTimeMs, offsetMs, paused, status]);

  const parsedLines = useMemo(
    () => lines.map((line) => ({ line, words: graphemeSafeWords(line) })),
    [lines],
  );

  const currentIdx = useMemo(() => activeLineIndex(lines, posMs), [lines, posMs]);

  useEffect(() => {
    if (typeof demoTimeMs === 'number') return;
    const el = activeRowRef.current;
    if (
      !el ||
      styleId === 'fisheye' ||
      styleId === 'fisheye-visual' ||
      styleId === 'visual' ||
      styleId === 'slot' ||
      styleId === 'butter' ||
      styleId === 'codestyle' ||
      styleId === 'codestyle-visual' ||
      styleId === 'branches' ||
      styleId === 'web' ||
      styleId === 'constellation' ||
      styleId === 'record' ||
      styleId === 'magnetic-rose' ||
      styleId === 'money' ||
      styleId === 'map' ||
      styleId === 'notifications'
    ) return;
    const block = position === 'top' ? 'start' : position === 'bottom' ? 'end' : 'center';
    el.scrollIntoView({ behavior: 'smooth', block });
  }, [currentIdx, demoTimeMs, position, styleId]);

  const highlight =
    colorMode === 'custom' ? customColor : colorMode === 'album' ? albumAccent : '#f4f7fb';

  const basePx = (full ? 34 : 21) * scale;
  const justifyClass =
    position === 'top' ? 'justify-start pt-10' : position === 'bottom' ? 'justify-end pb-14' : 'justify-center';

  const onSeek = (timeMs: number) => {
    if (typeof demoTimeMs === 'number') return;
    seek(adjustedLyricsSeekTargetSec(timeMs, offsetMs));
  };

  if (!parsedLines.length) {
    return (
      <div className="grid flex-1 place-items-center text-secondary">
        <span className="text-sm">No lyrics available</span>
      </div>
    );
  }

  const currentEntry = parsedLines[currentIdx]!;
  const currentWordIdx = Math.max(0, activeWordIndex(currentEntry.words, posMs));
  const sceneProps = {
    lines: parsedLines,
    currentIdx,
    posMs,
    highlight,
    basePx,
    wordIdx: currentWordIdx,
    onSeek,
  };

  // --- Broadcast (Video 1 boxed active word + monochrome inline icons) ---
  if (styleId === 'broadcast') return <BroadcastScene {...sceneProps} />;

  // --- Motion Scenes ---
  if (styleId === 'codestyle' || styleId === 'codestyle-visual') {
    return <CodestyleScene {...sceneProps} showIcons={styleId === 'codestyle-visual'} />;
  }
  if (styleId === 'branches') return <BranchesScene {...sceneProps} />;
  if (styleId === 'web') return <WebScene {...sceneProps} />;
  if (styleId === 'constellation') return <ConstellationScene {...sceneProps} />;

  // --- Magnetic ---
  if (styleId === 'record') return <MagneticDotScene {...sceneProps} shape="record" />;
  if (styleId === 'magnetic-rose') return <MagneticDotScene {...sceneProps} shape="rose" />;

  // --- Native Design ---
  if (styleId === 'money') return <MoneyScene {...sceneProps} />;
  if (styleId === 'map') return <MapScene {...sceneProps} />;
  if (styleId === 'notifications') return <NotificationsScene {...sceneProps} />;

  const renderWords = (entry: { line: LyricLine; words: LyricWord[] }, isActiveLine: boolean, isPastLine: boolean) => {
    const wordIdx = isActiveLine ? activeWordIndex(entry.words, posMs) : -1;
    return entry.words.map((w, wi) => {
      const isCurrent = isActiveLine && wi === wordIdx;
      const isSung = isPastLine || (isActiveLine && (wi < wordIdx || (wordIdx === -1 && posMs >= w.endMs)));
      const spanMs = Math.max(1, w.endMs - w.startMs);
      const pct = isCurrent ? Math.max(0, Math.min(100, ((posMs - w.startMs) / spanMs) * 100)) : isSung ? 100 : 0;
      const showIcon = styleId === 'butter' && isCurrent ? iconForWord(w.text) : null;

      return (
        <span
          key={`${entry.line.timeMs}-${wi}`}
          className="inline-block will-change-transform"
          style={{
            marginRight: '0.26em',
            paddingBlock: '0.16em',
            lineHeight: 1.38,
            color: isCurrent
              ? highlight
              : isSung
                ? 'rgba(255,255,255,0.92)'
                : isActiveLine
                  ? 'rgba(255,255,255,0.34)'
                  : 'rgba(255,255,255,0.68)',
            transform: isCurrent
              ? styleId === 'wall'
                ? 'translateY(-3px) scale(1.08)'
                : styleId === 'silk'
                  ? 'scale(1.02)'
                  : 'translateY(-2px) scale(1.05)'
              : 'scale(1)',
            transition: 'transform 260ms cubic-bezier(0.22, 1.35, 0.36, 1), color 180ms ease, filter 220ms ease',
            textShadow: isCurrent ? `0 0 ${styleId === 'silk' ? 14 : 24}px ${highlight}88` : 'none',
            backgroundImage: isCurrent
              ? `linear-gradient(90deg, ${highlight} ${pct.toFixed(1)}%, rgba(255,255,255,0.42) ${pct.toFixed(1)}%)`
              : undefined,
            WebkitBackgroundClip: isCurrent ? 'text' : undefined,
            backgroundClip: isCurrent ? 'text' : undefined,
            WebkitTextFillColor: isCurrent ? 'transparent' : undefined,
          }}
        >
          {w.text}
          {showIcon ? <span className="ml-1 inline-block align-middle text-[0.75em]">{showIcon}</span> : null}
        </span>
      );
    });
  };

  // --- Fisheye / Fisheye Visual / Visual / Slot ---
  if (styleId === 'fisheye' || styleId === 'fisheye-visual' || styleId === 'visual' || styleId === 'slot') {
    const withIcons = styleId === 'fisheye-visual' || styleId === 'visual' || styleId === 'slot';
    const slice =
      styleId === 'slot'
        ? currentEntry.words.slice(Math.floor(currentWordIdx / 3) * 3, Math.floor(currentWordIdx / 3) * 3 + 3)
        : currentEntry.words.slice(Math.max(0, currentWordIdx - 1), currentWordIdx + 2);
    const offsetStart = styleId === 'slot' ? Math.floor(currentWordIdx / 3) * 3 : Math.max(0, currentWordIdx - 1);

    return (
      <div
        className={`relative flex min-h-0 flex-1 flex-col items-center px-6 ${justifyClass}`}
        style={{ fontFamily: INDIC_FONT_STACK }}
        onClick={() => onSeek(currentEntry.line.timeMs)}
      >
        <div className="flex flex-col items-center gap-2 text-center">
          {slice.map((w, i) => {
            const globalIdx = offsetStart + i;
            const isCurrent = globalIdx === currentWordIdx;
            const size = isCurrent ? basePx * 1.48 : basePx * 0.96;
            const icon = withIcons ? iconForWord(w.text) : null;
            return (
              <div
                key={`${currentIdx}-${globalIdx}`}
                className="flex items-center justify-center gap-2.5 font-black tracking-tight transition-all duration-300"
                style={{
                  fontSize: `${size}px`,
                  lineHeight: 1.38,
                  paddingBlock: '0.12em',
                  color: isCurrent ? highlight : 'rgba(255,255,255,0.44)',
                  transform: isCurrent ? 'scale(1.08)' : 'scale(0.88)',
                  textShadow: isCurrent ? `0 0 28px ${highlight}88` : 'none',
                  transitionTimingFunction: 'cubic-bezier(0.22, 1.35, 0.36, 1)',
                }}
              >
                {icon && <span className="text-[0.82em]">{icon}</span>}
                <span>{w.text}</span>
              </div>
            );
          })}
        </div>
        {sourceLabel && <span className="mt-6 text-[11px] tracking-wide text-white/35">Lyrics · {sourceLabel}</span>}
      </div>
    );
  }

  // --- Ship: 3D drifting perspective wall ---
  if (styleId === 'ship') {
    const start = Math.max(0, currentIdx - 1);
    const slice = parsedLines.slice(start, currentIdx + 3);
    return (
      <div
        className="relative flex min-h-0 flex-1 flex-col justify-center overflow-hidden px-6"
        style={{ fontFamily: INDIC_FONT_STACK, perspective: '900px' }}
      >
        <div
          className="flex flex-col gap-5 transition-transform duration-500"
          style={{ transform: 'rotateY(-12deg) rotateX(6deg) translateZ(0px)', transformStyle: 'preserve-3d' }}
        >
          {slice.map((entry, local) => {
            const idx = start + local;
            const isActive = idx === currentIdx;
            return (
              <button
                key={`${idx}-${entry.line.timeMs}`}
                type="button"
                onClick={() => onSeek(entry.line.timeMs)}
                className="text-left font-black tracking-tight transition-all duration-300"
                style={{
                  fontSize: `${basePx * (isActive ? 1.15 : 0.85)}px`,
                  lineHeight: 1.38,
                  opacity: isActive ? 1 : 0.36,
                  transform: `translateZ(${isActive ? 40 : -30}px)`,
                }}
              >
                {renderWords(entry, isActive, idx < currentIdx)}
              </button>
            );
          })}
        </div>
      </div>
    );
  }

  // --- Butter ---
  if (styleId === 'butter') {
    const next = parsedLines[currentIdx + 1];
    return (
      <div
        className={`relative flex min-h-0 flex-1 flex-col px-7 ${justifyClass}`}
        style={{ fontFamily: INDIC_FONT_STACK }}
      >
        <button
          type="button"
          className="text-left font-extrabold tracking-tight transition-all duration-300"
          style={{ fontSize: `${basePx * 1.15}px`, lineHeight: 1.42 }}
          onClick={() => onSeek(currentEntry.line.timeMs)}
        >
          {renderWords(currentEntry, true, false)}
        </button>
        {next && (
          <button
            type="button"
            className="mt-5 text-left font-semibold text-white/36 transition-opacity hover:text-white/55"
            style={{ fontSize: `${basePx * 0.68}px`, lineHeight: 1.4 }}
            onClick={() => onSeek(next.line.timeMs)}
          >
            {next.line.text}
          </button>
        )}
        {sourceLabel && <span className="mt-6 text-[11px] tracking-wide text-white/35">Lyrics · {sourceLabel}</span>}
      </div>
    );
  }

  // --- Scrollable styles: Kinetic Glow, Wall, Silk, Messages (Bubble) ---
  return (
    <div
      className="relative flex min-h-0 flex-1 flex-col overflow-y-auto px-6 py-20 [scrollbar-width:none]"
      style={{
        fontFamily: INDIC_FONT_STACK,
        maskImage: 'linear-gradient(180deg, transparent 0%, #000 12%, #000 84%, transparent 100%)',
        WebkitMaskImage: 'linear-gradient(180deg, transparent 0%, #000 12%, #000 84%, transparent 100%)',
      }}
    >
      <div className="flex flex-col gap-5">
        {parsedLines.map((entry, idx) => {
          const dist = idx - currentIdx;
          const isActive = dist === 0;
          const absDist = Math.abs(dist);
          const opacity = isActive ? 1 : dist < 0 ? Math.max(0.14, 0.34 - absDist * 0.08) : Math.max(0.18, 0.56 - absDist * 0.11);
          const blurPx = noBlur || isActive ? 0 : Math.min(3.5, absDist * 1.1);
          const isBubble = styleId === 'bubble';
          const alignRight = isBubble && idx % 2 === 1;

          return (
            <div
              key={`${idx}-${entry.line.timeMs}`}
              ref={isActive ? activeRowRef : undefined}
              className={`flex w-full cursor-pointer transition-all duration-300 ${alignRight ? 'justify-end' : 'justify-start'}`}
              style={{
                opacity,
                filter: blurPx > 0.1 ? `blur(${blurPx.toFixed(1)}px)` : 'none',
                transform: isActive ? 'scale(1.01)' : 'scale(0.96)',
                transformOrigin: alignRight ? 'right center' : 'left center',
                transitionTimingFunction: 'cubic-bezier(0.22, 1, 0.36, 1)',
              }}
              onClick={() => onSeek(entry.line.timeMs)}
            >
              <div
                className={isBubble ? 'max-w-[90%] rounded-[22px] border px-5 py-3 backdrop-blur-md' : 'w-full'}
                style={
                  isBubble
                    ? {
                        background: isActive ? 'rgba(255,255,255,0.14)' : 'rgba(255,255,255,0.06)',
                        borderColor: isActive ? `${highlight}66` : 'rgba(255,255,255,0.12)',
                      }
                    : undefined
                }
              >
                <div
                  className={`font-bold tracking-tight ${alignRight ? 'text-right' : 'text-left'}`}
                  style={{
                    fontSize: `${styleId === 'wall' ? basePx * 1.05 : isBubble ? basePx * 0.72 : basePx}px`,
                    lineHeight: 1.4,
                    fontWeight: styleId === 'wall' ? 900 : isActive ? 800 : 650,
                  }}
                >
                  {renderWords(entry, isActive, dist < 0)}
                </div>
              </div>
            </div>
          );
        })}
        {sourceLabel && <div className="pt-4 text-[11px] tracking-wide text-white/35">Lyrics · {sourceLabel}</div>}
      </div>
    </div>
  );
}
