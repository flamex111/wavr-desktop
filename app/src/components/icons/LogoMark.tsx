import { WORDMARK_CONTOURS, WORDMARK_HEIGHT, WORDMARK_WIDTH } from '@/shell/wavrOpeningPen';

/**
 * wavr's real logo: the gold cursive "wavr" wordmark from the opening
 * screen, drawn from the same contours (WavrOpening.kt @3235f5c2).
 * Not the red BitChord mark, not a gold serif "w". Follows currentColor
 * so artist-page tinting still works; size is the height in px.
 */
const PATH = WORDMARK_CONTOURS.split('|')
  .map((contour) => `M${contour.split(';').map((p) => p.replace(',', ' ')).join(' L')} Z`)
  .join(' ');

export function LogoMark({ size = 20, className }: { size?: number; className?: string }) {
  return (
    <svg
      aria-hidden="true"
      className={className}
      width={(size * WORDMARK_WIDTH) / WORDMARK_HEIGHT}
      height={size}
      viewBox={`0 0 ${WORDMARK_WIDTH} ${WORDMARK_HEIGHT}`}
      fill="none"
    >
      <path fill="currentColor" fillRule="evenodd" d={PATH} />
    </svg>
  );
}
