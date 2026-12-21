import { describe, expect, it } from 'vitest';
import { PEN_LINE_WIDTH, buildPenRoute, parseContours, penAt, sm, wr } from './wavrOpeningPen';

describe('opening wordmark data', () => {
  it('parses the 5 glyph contours (w, a, v, r, a-counter)', () => {
    const contours = parseContours();
    expect(contours.map((c) => c.length)).toEqual([83, 54, 60, 47, 24]);
    const xs = contours.flat().map((p) => p.x);
    const ys = contours.flat().map((p) => p.y);
    expect([Math.min(...xs), Math.max(...xs)]).toEqual([14, 906]);
    expect([Math.min(...ys), Math.max(...ys)]).toEqual([14, 270]);
  });

  it('reveals with a 45.9-wide pen', () => {
    expect(PEN_LINE_WIDTH).toBe(45.9);
  });
});

describe('weighted pen', () => {
  const route = buildPenRoute();

  it('has 4 strokes joined by 3 pen lifts', () => {
    expect(route.strokeStarts).toHaveLength(4);
    expect(route.segments.filter((s) => s.jump)).toHaveLength(3);
  });

  it('weights retraces at 0.07x and lifts at dist * 0.1 + 12', () => {
    // First retrace: stroke 0, segment 20, (195,34) -> (178,119).
    const retrace = route.segments[20]!;
    expect(retrace.weight).toBeCloseTo(Math.hypot(17, 85) * 0.07);
    // First lift: end of w (276,40) to start of a (488,30).
    const lift = route.segments.find((s) => s.jump)!;
    expect(lift.weight).toBeCloseTo(Math.hypot(212, 10) * 0.1 + 12);
  });

  it('starts empty at the first pen point and finishes with every stroke drawn', () => {
    const start = penAt(route, 0);
    expect(start.head).toEqual({ x: 22, y: 96 });
    expect(start.paths.flat()).toHaveLength(0);

    const end = penAt(route, 1);
    expect(end.done).toBe(true);
    expect(end.head).toEqual({ x: 886, y: 40 });
    expect(end.paths.map((p) => p.length)).toEqual([37, 40, 22, 20]);
  });

  it('reveals nothing while the pen is lifted between letters', () => {
    // Walk progress finely; whenever jumping, the next stroke stays empty.
    for (let progress = 0; progress <= 1; progress += 0.001) {
      const pen = penAt(route, progress);
      if (!pen.jumping) continue;
      const started = pen.paths.filter((p) => p.length > 0).length;
      expect(started).toBeLessThan(4);
    }
  });

  it('eases with sm/wr', () => {
    expect(sm(0)).toBe(0);
    expect(sm(1)).toBe(1);
    expect(wr(0)).toBe(0);
    expect(wr(1)).toBe(1);
    expect(wr(0.5)).toBe(0.5);
  });
});
