/**
 * Pen route + wordmark contours for the opening animation, and the weighted
 * pen walk over them.
 *
 * The two data strings are verbatim from the Android opening
 * (`WavrOpening.kt` @ 3235f5c2, lines 114/122): the contours are the cursive
 * `wavr` glyph shapes in a 920x284 box (5 closed contours, the last being
 * the `a` counter, so they must be filled/clipped even-odd), and the pen
 * strokes are the handwriting route through them (4 strokes, one per
 * letter, `#` followed by per-segment retrace flags).
 *
 * Timing weights, as on Android/HTML: a normal segment weighs its length, a
 * retrace segment (the pen doubling back over ink already laid) weighs
 * length * 0.07 so it flies, and the lift between strokes weighs
 * dist * 0.1 + 12 while revealing nothing.
 */

export const WORDMARK_CONTOURS =
  '78,14;91,14;101,19;108,30;110,44;106,67;64,229;65,245;70,251;76,253;90,249;103,238;119,215;135,185;148,153;160,116;182,22;187,16;211,16;214,21;175,221;174,240;177,247;181,251;187,253;197,252;211,245;224,233;238,215;250,193;260,168;269,131;272,105;270,83;259,41;260,22;265,16;272,14;283,16;288,22;292,42;292,87;288,120;280,156;267,189;250,221;230,247;211,262;197,268;182,270;167,268;157,262;149,251;145,241;143,226;146,205;144,202;141,204;127,228;113,247;101,259;92,265;80,270;61,270;49,264;39,253;34,238;35,218;75,66;76,48;74,44;70,42;63,42;54,47;42,64;23,107;20,109;16,109;14,103;27,68;42,41;60,22;78,14|425,14;441,14;452,17;472,33;476,31;488,18;495,16;497,18;497,26;456,204;452,226;453,234;457,240;465,242;474,240;481,232;488,220;504,178;506,176;510,175;514,178;513,185;500,230;490,248;480,260;471,265;464,268;449,270;433,265;424,254;420,240;421,217;429,182;428,180;426,180;394,229;373,253;358,264;345,270;334,270;322,267;312,260;306,249;300,221;300,197;303,173;308,152;317,126;337,87;363,52;377,39;395,26;411,18;425,14|590,14;603,14;615,20;620,28;623,43;620,61;579,219;578,230;580,242;584,249;590,252;600,253;611,250;621,244;635,232;650,214;661,197;679,158;687,127;689,103;686,77;672,40;671,28;674,20;683,14;692,14;700,19;705,27;708,37;711,65;708,101;700,138;688,172;670,207;650,235;633,252;619,262;610,266;600,270;588,270;570,266;558,257;550,243;547,226;550,207;588,61;588,46;583,42;577,42;566,48;552,69;536,107;533,110;529,110;526,104;538,71;554,42;571,23;581,16;590,14|783,14;795,14;803,16;809,22;813,29;815,45;807,88;808,92;811,90;830,53;842,35;853,23;866,16;886,14;897,18;905,30;906,46;900,60;895,64;888,66;882,66;875,63;863,42;856,42;846,51;828,81;803,140;782,203;766,263;762,266;738,266;735,261;781,65;782,48;780,44;776,42;770,42;760,48;746,67;728,107;725,110;720,109;718,103;732,66;748,40;767,21;783,14|428,26;414,32;407,37;385,60;364,95;350,127;339,164;333,204;334,233;338,241;343,244;349,246;360,242;369,236;386,218;410,182;435,130;451,81;454,63;454,47;451,37;445,29;437,26;428,26';

export const PEN_STROKES =
  '22,96;39,56;53,38;78,29;85,29;90,34;92,48;89,72;49,226;52,246;59,257;66,261;87,259;99,252;108,243;131,209;135,199;161,184;178,119;195,34;203,25;195,34;178,119;161,182;159,211;159,230;165,252;178,261;197,260;217,250;236,230;250,209;267,171;276,139;281,99;281,64;276,40#000000000000000000001110000000000000|488,30;484,39;471,49;464,99;444,164;442,194;437,222;439,246;445,253;455,255;478,248;486,240;495,224;508,185;500,212;486,240;472,251;450,255;441,249;437,237;438,212;445,164;419,177;388,227;373,243;357,253;338,257;329,254;321,244;316,216;320,170;334,124;351,89;375,55;388,41;405,28;417,22;431,19;450,23;470,48#000000000000011111111000000000000000000|534,97;552,55;566,38;591,29;597,29;603,35;605,47;601,75;565,208;563,229;568,248;579,259;597,261;611,258;628,248;648,228;668,199;687,157;695,127;699,83;698,61;691,41#000000000000000000000|726,98;743,58;763,35;790,29;796,35;798,44;791,111;772,173;753,251;749,255;753,251;772,173;791,109;815,95;835,55;850,36;859,32;877,29;884,35;886,40#0000000001110000000';

/** The wordmark's coordinate box; contours and pen both live in it. */
export const WORDMARK_WIDTH = 920;
export const WORDMARK_HEIGHT = 284;

/** Width of the revealing pen stroke, in wordmark units. */
export const PEN_LINE_WIDTH = 45.9;

export interface Point {
  x: number;
  y: number;
}

function parsePoints(text: string): Point[] {
  return text.split(';').map((pair) => {
    const [x, y] = pair.split(',');
    return { x: Number(x), y: Number(y) };
  });
}

/** The 5 closed glyph contours (w, a, v, r, a-counter). */
export function parseContours(data: string = WORDMARK_CONTOURS): Point[][] {
  return data.split('|').map(parsePoints);
}

interface PenSegment {
  stroke: number;
  from: Point;
  to: Point;
  /** Weighted length: what share of the reveal duration this segment takes. */
  weight: number;
  /** A pen lift between strokes: time passes, nothing is revealed. */
  jump: boolean;
}

export interface PenRoute {
  segments: PenSegment[];
  totalWeight: number;
  strokeStarts: Point[];
}

export function buildPenRoute(data: string = PEN_STROKES): PenRoute {
  const strokes = data.split('|').map((stroke) => {
    const [points, flags] = stroke.split('#');
    return { points: parsePoints(points!), retraces: flags ?? '' };
  });

  const segments: PenSegment[] = [];
  strokes.forEach(({ points, retraces }, stroke) => {
    if (stroke > 0) {
      const from = strokes[stroke - 1]!.points.at(-1)!;
      const to = points[0]!;
      const dist = Math.hypot(to.x - from.x, to.y - from.y);
      segments.push({ stroke, from, to, weight: dist * 0.1 + 12, jump: true });
    }
    for (let i = 0; i + 1 < points.length; i++) {
      const from = points[i]!;
      const to = points[i + 1]!;
      const length = Math.hypot(to.x - from.x, to.y - from.y);
      const retrace = retraces[i] === '1';
      segments.push({ stroke, from, to, weight: retrace ? length * 0.07 : length, jump: false });
    }
  });

  return {
    segments,
    totalWeight: segments.reduce((sum, s) => sum + s.weight, 0),
    strokeStarts: strokes.map((s) => s.points[0]!),
  };
}

export interface PenState {
  /** Revealed prefix per stroke, ready to stroke as polylines. */
  paths: Point[][];
  /** Where the pen head is now (the lift target while jumping). */
  head: Point;
  /** True while the pen is lifted between letters: hide the glow. */
  jumping: boolean;
  done: boolean;
}

/**
 * The pen at reveal progress 0..1 (already eased by the caller). Walks the
 * weighted segments so retraces and lifts take their share of the time.
 */
export function penAt(route: PenRoute, progress: number): PenState {
  const target = Math.min(1, Math.max(0, progress)) * route.totalWeight;
  const paths: Point[][] = route.strokeStarts.map(() => []);
  let walked = 0;
  let head = route.strokeStarts[0]!;
  let jumping = false;

  for (const segment of route.segments) {
    if (walked + segment.weight <= target) {
      walked += segment.weight;
      head = segment.to;
      jumping = segment.jump;
      if (!segment.jump) {
        const path = paths[segment.stroke]!;
        if (path.length === 0) path.push(segment.from);
        path.push(segment.to);
      }
      continue;
    }
    // The segment the pen is part-way along.
    const fraction = segment.weight === 0 ? 0 : (target - walked) / segment.weight;
    head = {
      x: segment.from.x + (segment.to.x - segment.from.x) * fraction,
      y: segment.from.y + (segment.to.y - segment.from.y) * fraction,
    };
    jumping = segment.jump;
    if (!segment.jump && fraction > 0) {
      const path = paths[segment.stroke]!;
      if (path.length === 0) path.push(segment.from);
      path.push(head);
    }
    return { paths, head, jumping, done: false };
  }

  return { paths, head, jumping: false, done: true };
}

/** smoothstep, clamped — the opening's `sm`. */
export function sm(value: number): number {
  const v = Math.min(1, Math.max(0, value));
  return v * v * (3 - 2 * v);
}

/** The pen's easing, `wr`: mostly linear so the writing keeps its pace. */
export function wr(value: number): number {
  const v = Math.min(1, Math.max(0, value));
  return 0.55 * v + 0.45 * sm(v);
}
