/**
 * Where colors sit on a chromaticity diagram, and which gamuts hold them. Everything starts from
 * linear Rec.709 RGB (D65 white), unclipped, so it holds every color whatever the screen's space is.
 */
import { drawnRgb } from './highlights';
import { srgbDecode, srgbEncode, type ScreenSpace } from './display';
import { invert3, mul3, REC709_CHROMATICITIES, rgbToXyz } from './exr-header';
import { pixelCount, type Rect } from './samples';
import type { DecodedImage } from './types';

/** CIE 1976 u′v′, where equal distances look more alike, or CIE 1931 xy. */
export type Diagram = 'uv' | 'xy';
export const DIAGRAMS: { id: Diagram; label: string; axes: [string, string]; title: string }[] = [
  { id: 'uv', label: 'u′v′', axes: ['u′', 'v′'], title: 'CIE 1976 u′v′: equal distances look more nearly equal, so it shows better how far out a color is' },
  { id: 'xy', label: 'xy', axes: ['x', 'y'], title: 'CIE 1931 xy: the classic horseshoe. It stretches the greens, so distances there look larger than they are' },
];
/** The part of each diagram that is drawn: [left, right, bottom, top]. */
export const FRAMES: Record<Diagram, [number, number, number, number]> = {
  uv: [-0.02, 0.65, -0.02, 0.62],
  xy: [-0.04, 0.78, -0.04, 0.88],
};

/**
 * The spectral locus in xy, 380 to 700 nm in 5 nm steps: x̄, ȳ, z̄ of the CIE 1931 2° standard
 * observer, each divided by their sum.
 */
export const LOCUS_START = 380;
export const LOCUS_STEP = 5;
export const LOCUS_XY: [number, number][] = [
  [0.1741, 0.0050], [0.1740, 0.0050], [0.1738, 0.0049], [0.1736, 0.0049], [0.1733, 0.0048], [0.1730, 0.0048], [0.1726, 0.0048], [0.1721, 0.0048],
  [0.1714, 0.0051], [0.1703, 0.0058], [0.1689, 0.0069], [0.1669, 0.0086], [0.1644, 0.0109], [0.1611, 0.0138], [0.1566, 0.0177], [0.1510, 0.0227],
  [0.1440, 0.0297], [0.1355, 0.0399], [0.1241, 0.0578], [0.1096, 0.0868], [0.0913, 0.1327], [0.0687, 0.2007], [0.0454, 0.2950], [0.0235, 0.4127],
  [0.0082, 0.5384], [0.0039, 0.6548], [0.0139, 0.7502], [0.0389, 0.8120], [0.0743, 0.8338], [0.1142, 0.8262], [0.1547, 0.8059], [0.1929, 0.7816],
  [0.2296, 0.7543], [0.2658, 0.7243], [0.3016, 0.6923], [0.3374, 0.6588], [0.3731, 0.6245], [0.4087, 0.5896], [0.4441, 0.5547], [0.4788, 0.5202],
  [0.5125, 0.4866], [0.5448, 0.4544], [0.5752, 0.4242], [0.6029, 0.3965], [0.6270, 0.3725], [0.6482, 0.3514], [0.6658, 0.3340], [0.6801, 0.3197],
  [0.6915, 0.3083], [0.7006, 0.2993], [0.7079, 0.2920], [0.7140, 0.2859], [0.7190, 0.2809], [0.7230, 0.2769], [0.7260, 0.2740], [0.7283, 0.2717],
  [0.7300, 0.2700], [0.7311, 0.2689], [0.7320, 0.2680], [0.7327, 0.2673], [0.7334, 0.2666], [0.7340, 0.2660], [0.7344, 0.2656], [0.7346, 0.2654],
  [0.7347, 0.2653],
];

export const xyToUv = ([x, y]: number[]): [number, number] => {
  const d = -2 * x + 12 * y + 3;
  return [(4 * x) / d, (9 * y) / d];
};
export const uvToXy = ([u, v]: number[]): [number, number] => {
  const d = 6 * u - 16 * v + 12;
  return [(9 * u) / d, (4 * v) / d];
};

const TO_XYZ = rgbToXyz(REC709_CHROMATICITIES)!;
const FROM_XYZ = invert3(TO_XYZ)!;
const apply = (m: number[][], v: number[]) => m.map((r) => r[0] * v[0] + r[1] * v[1] + r[2] * v[2]);

/** Linear Rec.709 for a chromaticity, at Y = 1. */
export const rgbOfXy = ([x, y]: number[]) => apply(FROM_XYZ, [x / y, 1, (1 - x - y) / y]);

/**
 * Where a linear Rec.709 color sits. Null where it has no chromaticity: black, NaN or Inf, and
 * mixes so far negative that the sum it is divided by is not above 0.
 */
export function chromaticity(rgb: number[], diagram: Diagram): [number, number] | null {
  const [X, Y, Z] = apply(TO_XYZ, rgb);
  const d = diagram === 'uv' ? X + 15 * Y + 3 * Z : X + Y + Z;
  if (!(d > 0) || d === Infinity) return null;
  return diagram === 'uv' ? [(4 * X) / d, (9 * Y) / d] : [X / d, Y / d];
}

export type GamutId = '709' | 'p3' | '2020' | 'file';
export interface Gamut {
  id: GamutId;
  label: string;
  /** Its red, green and blue primaries in linear Rec.709. */
  primaries: number[][];
  /** Linear Rec.709 → this gamut's own RGB, row-major. */
  from709: number[];
}

const D65 = REC709_CHROMATICITIES.slice(6);
const transpose = (m: number[][]) => [0, 1, 2].map((c) => m.map((r) => r[c]));
function standard(id: GamutId, label: string, primaries: number[]): Gamut {
  const to709 = mul3(FROM_XYZ, rgbToXyz([...primaries, ...D65])!);
  return { id, label, primaries: transpose(to709), from709: invert3(to709)!.flat() };
}
/** Smallest first. All have a D65 white. */
export const GAMUTS: Gamut[] = [
  standard('709', 'Rec.709', REC709_CHROMATICITIES.slice(0, 6)),
  standard('p3', 'P3-D65', [0.68, 0.32, 0.265, 0.69, 0.15, 0.06]),
  standard('2020', 'Rec.2020', [0.708, 0.292, 0.17, 0.797, 0.131, 0.046]),
];

/** The gamut the canvas can hold: colors outside it are marked, and clip. */
export const screenGamut = (space: ScreenSpace) => GAMUTS[space === 'p3' ? 1 : 0];

/**
 * An image's RGB → the canvas's linear RGB, row-major; null when they are the same. `displayMatrix`
 * is the image's way to linear Rec.709 (null: it is Rec.709). Both spaces have a D65 white, so
 * going on to P3 needs no adaptation.
 */
export function screenMatrix(displayMatrix: number[] | null, space: ScreenSpace): number[] | null {
  if (space === 'srgb') return displayMatrix;
  const rows = (m: number[]) => [0, 3, 6].map((i) => m.slice(i, i + 3));
  const to = rows(GAMUTS[1].from709);
  // Rounding must not take a channel below 0: that would mark, say, Rec.709's blue, which has the
  // same chromaticity as P3's, as out of gamut.
  const m = (displayMatrix ? mul3(to, rows(displayMatrix)) : to).flat().map((v) => (Math.abs(v) < 1e-6 ? 0 : v));
  return m.every((v, i) => Math.abs(v - (i % 4 ? 0 : 1)) < 1e-5) ? null : m;
}

/** An sRGB color (code values 0..1) as code values of the canvas, so it looks the same in either space. */
export function onScreen(color: readonly number[], space: ScreenSpace): number[] {
  if (space === 'srgb') return [...color];
  const lin = color.map(srgbDecode), m = GAMUTS[1].from709;
  return [0, 3, 6].map((i) => srgbEncode(Math.min(1, Math.max(0, m[i] * lin[0] + m[i + 1] * lin[1] + m[i + 2] * lin[2]))));
}

/**
 * The file's own gamut, from its matrix to linear Rec.709. With another white than D65 the
 * primaries are the adapted ones, as the colors are. One of GAMUTS when it is the same.
 */
export function fileGamut(displayMatrix: number[]): Gamut | null {
  const to709 = [0, 3, 6].map((i) => displayMatrix.slice(i, i + 3));
  const inv = invert3(to709);
  if (!inv) return null;
  const primaries = transpose(to709);
  const known = GAMUTS.find((g) => g.primaries.every((p, i) => {
    const a = chromaticity(p, 'xy'), b = chromaticity(primaries[i], 'xy');
    return !!a && !!b && Math.hypot(a[0] - b[0], a[1] - b[1]) < 0.001;
  }));
  return known ?? { id: 'file', label: "File's primaries", primaries, from709: inv.flat() };
}

/**
 * Whether a gamut's primaries can mix this color (linear Rec.709): none of its channels is below 0.
 * Exact for Rec.709; the others allow for rounding in the conversion.
 */
export function holds(g: Gamut, [R, G, B]: number[]): boolean {
  if (g.id === '709') return R >= 0 && G >= 0 && B >= 0;
  const m = g.from709, slack = -1e-5 * Math.max(Math.abs(R), Math.abs(G), Math.abs(B));
  return m[0] * R + m[1] * G + m[2] * B >= slack && m[3] * R + m[4] * G + m[5] * B >= slack && m[6] * R + m[7] * G + m[8] * B >= slack;
}

/** Whether a u′v′ point is inside the spectral locus and the line of purples: a color light can have. */
export function insideLocus([u, v]: number[]): boolean {
  let inside = false;
  for (let i = 0, j = LOCUS_UV.length - 1; i < LOCUS_UV.length; j = i++) {
    const [ui, vi] = LOCUS_UV[i], [uj, vj] = LOCUS_UV[j];
    if (vi > v !== vj > v && u < ((uj - ui) * (v - vi)) / (vj - vi) + ui) inside = !inside;
  }
  return inside;
}
const LOCUS_UV = LOCUS_XY.map(xyToUv);

/** The point on a gamut's triangle nearest to `p`, and how far that is, both in u′v′. */
export function nearestIn(g: Gamut, p: [number, number]): { at: [number, number]; distance: number } {
  const c = g.primaries.map((rgb) => chromaticity(rgb, 'uv')!);
  let best = { at: p, distance: Infinity };
  for (let i = 0; i < 3; i++) {
    const a = c[i], b = c[(i + 1) % 3], dx = b[0] - a[0], dy = b[1] - a[1];
    const t = Math.min(1, Math.max(0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy)));
    const at: [number, number] = [a[0] + t * dx, a[1] + t * dy], distance = Math.hypot(p[0] - at[0], p[1] - at[1]);
    if (distance < best.distance) best = { at, distance };
  }
  return best;
}

/** An area's pixels on a diagram. */
export interface Cloud {
  diagram: Diagram;
  /** Pixels per cell of the frame, rows from the bottom up; dark pixels count for less (see DARK). */
  cells: Float32Array;
  /** Weight outside each screen gamut, allocated only if a plotted pixel falls outside it. */
  outsideCells: Partial<Record<ScreenSpace, Float32Array>>;
  cols: number;
  rows: number;
  max: number;
  /** Pixels with a color: finite, and with Y above 0. The counts below are of these. */
  colored: number;
  /** Outside Rec.709, P3-D65 and Rec.2020, in the order of GAMUTS. */
  outside: [number, number, number];
  /** Not drawn: beyond the frame, or without a place on the diagram. */
  off: number;
  /** All pixels of the area. */
  total: number;
}

/** Pixels darker than this fraction of the area's mean Y (4 stops below it) are drawn fainter, in proportion: their color is mostly noise. */
export const DARK = 1 / 16;
const COLS = 200;

/** Counts an area's pixels per diagram cell and per gamut. `r` is in image coordinates, `meanY` the area's mean luminance. */
export function areaCloud(img: DecodedImage, r: Rect, diagram: Diagram, meanY: number): Cloud {
  const { data, width, height } = img, clipped = img.raw?.clipped;
  const [wr, wg, wb] = img.lumaWeights;
  const m = img.displayMatrix ?? [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const [left, right, bottom, top] = FRAMES[diagram];
  const cols = COLS, scale = cols / (right - left), rows = Math.ceil((top - bottom) * scale);
  const cells = new Float32Array(cols * rows);
  const outsideCells: Cloud['outsideCells'] = {};
  // The two coordinates and their divisor, straight from linear Rec.709.
  const [X, Y, Z] = TO_XYZ, uv = diagram === 'uv';
  const n1 = X.map((v) => (uv ? 4 * v : v)), n2 = Y.map((v) => (uv ? 9 * v : v));
  const den = X.map((v, i) => (uv ? v + 15 * Y[i] + 3 * Z[i] : v + Y[i] + Z[i]));
  const full = meanY > 0 && meanY < Infinity ? meanY * DARK : 0;
  const rgb = [0, 0, 0];
  const outside: Cloud['outside'] = [0, 0, 0];
  let colored = 0, off = 0;
  for (let y = r.y0; y <= r.y1; y++) {
    const row = (height - 1 - y) * width;
    for (let x = r.x0; x <= r.x1; x++) {
      const i = (row + x) * 4, drawn = clipped && drawnRgb(clipped, row + x);
      const a = drawn ? drawn[0] : data[i], b = drawn ? drawn[1] : data[i + 1], c = drawn ? drawn[2] : data[i + 2];
      const L = wr * a + wg * b + wb * c;
      if (!(L > 0) || L === Infinity) continue;
      const R = m[0] * a + m[1] * b + m[2] * c, G = m[3] * a + m[4] * b + m[5] * c, B = m[6] * a + m[7] * b + m[8] * c;
      colored++;
      const out709 = R < 0 || G < 0 || B < 0;
      let outP3 = false;
      if (out709) {
        outside[0]++;
        rgb[0] = R, rgb[1] = G, rgb[2] = B;
        outP3 = !holds(GAMUTS[1], rgb);
        if (outP3) outside[1]++;
        if (!holds(GAMUTS[2], rgb)) outside[2]++;
      }
      const d = den[0] * R + den[1] * G + den[2] * B;
      const cx = Math.floor(((n1[0] * R + n1[1] * G + n1[2] * B) / d - left) * scale);
      const cy = Math.floor(((n2[0] * R + n2[1] * G + n2[2] * B) / d - bottom) * scale);
      if (d > 0 && cx >= 0 && cx < cols && cy >= 0 && cy < rows) {
        const cell = cy * cols + cx, weight = L < full ? L / full : 1;
        cells[cell] += weight;
        // A cell can straddle a triangle edge. Its center cannot tell us which pixels were outside.
        if (out709) (outsideCells.srgb ??= new Float32Array(cells.length))[cell] += weight;
        if (outP3) (outsideCells.p3 ??= new Float32Array(cells.length))[cell] += weight;
      } else off++;
    }
  }
  let max = 0;
  for (const v of cells) if (v > max) max = v;
  return { diagram, cells, outsideCells, cols, rows, max, colored, outside, off, total: pixelCount(r) };
}
