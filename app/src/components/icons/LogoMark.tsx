import { useId } from 'react';
import { inWinterSeason, useWinterTheme } from '@/data/winterTheme';
import { WORDMARK_CONTOURS, WORDMARK_HEIGHT, WORDMARK_WIDTH } from '@/shell/wavrOpeningPen';

/**
 * wavr's real logo: the gold cursive "wavr" wordmark from the opening
 * screen, drawn from the same contours (WavrOpening.kt @3235f5c2).
 * Not the red wavr mark, not a gold serif "w". Follows currentColor
 * so artist-page tinting still works; size is the height in px.
 *
 * In winter season (same toggle + 6 Jan auto-off as the decoration) the
 * wordmark wears a Santa hat tilted over the first "w", like the phone.
 * The hat is drawn above the viewBox with overflow visible, so the logo's
 * layout box never changes. Player surfaces pass santaHat={false}: no
 * Christmas effect in the player.
 */
const PATH = WORDMARK_CONTOURS.split('|')
  .map((contour) => `M${contour.split(';').map((p) => p.replace(',', ' ')).join(' L')} Z`)
  .join(' ');

export function LogoMark({
  size = 20,
  className,
  santaHat = true,
}: {
  size?: number;
  className?: string;
  santaHat?: boolean;
}) {
  const winterOn = useWinterTheme((s) => s.on);
  const showHat = santaHat && winterOn && inWinterSeason();
  const gradientId = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  return (
    <svg
      aria-hidden="true"
      className={className}
      width={(size * WORDMARK_WIDTH) / WORDMARK_HEIGHT}
      height={size}
      viewBox={`0 0 ${WORDMARK_WIDTH} ${WORDMARK_HEIGHT}`}
      fill="none"
      style={{ overflow: 'visible' }}
    >
      <path fill="currentColor" fillRule="evenodd" d={PATH} />
      {showHat && (
        <g transform="rotate(-13 175 8)">
          <defs>
            <linearGradient id={gradientId} x1="70" y1="-150" x2="290" y2="30" gradientUnits="userSpaceOnUse">
              <stop offset="0" stopColor="#e8262f" />
              <stop offset="0.55" stopColor="#c8102e" />
              <stop offset="1" stopColor="#8f0a1d" />
            </linearGradient>
          </defs>
          {/* Floppy cone, tip falling to the left like the phone's hat. */}
          <path
            d="M68 24 C84 -58 122 -116 172 -144 C146 -132 118 -134 96 -154 C132 -96 198 -42 292 20 C220 46 132 46 68 24 Z"
            fill={`url(#${gradientId})`}
          />
          <path
            d="M96 -18 C112 -72 140 -112 172 -132 C140 -92 122 -48 122 8 C112 0 103 -8 96 -18 Z"
            fill="#ffffff"
            opacity="0.16"
          />
          {/* Pompom: a small cluster so it reads fluffy, not a plain dot. */}
          <g fill="#fff8ee">
            <circle cx="88" cy="-154" r="30" />
            <circle cx="66" cy="-140" r="20" />
            <circle cx="108" cy="-138" r="19" />
            <circle cx="88" cy="-132" r="18" />
          </g>
          {/* Fur brim sitting on top of the "w", scalloped lower edge. */}
          <rect x="48" y="-20" width="262" height="44" rx="22" fill="#fff8ee" />
          <g fill="#fff8ee">
            <circle cx="76" cy="22" r="17" />
            <circle cx="118" cy="25" r="18" />
            <circle cx="162" cy="26" r="18" />
            <circle cx="206" cy="25" r="18" />
            <circle cx="250" cy="23" r="17" />
            <circle cx="286" cy="18" r="15" />
          </g>
        </g>
      )}
    </svg>
  );
}
