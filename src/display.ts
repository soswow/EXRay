import type { ColormapId } from './colormaps';
import { gridFloor } from './format';

/**
 * How float values become display colors. The window [lo, hi] holds values, like the pixels
 * (see SHOW_STOPS in format.ts for how the UI presents them); hi is always above 0, lo may be 0
 * or below. Log and false color take log2 of the window (logWindow), from the smallest positive
 * value in the image where lo is at or below 0.
 *  - log:    t = (log2(v) - log2(lo)) / (log2(hi) - log2(lo)), sent to the display as is: every
 *            stop in the window gets the same width. A plain log2, not a camera log curve (LogC,
 *            S-Log, ...). For RGB, `logOf` picks log2 of each channel, or of luminance Y with R:G:B kept.
 *  - linear: v / hi (an exposure), then encoded with `transfer`. With `blackPoint`,
 *            (v - lo) / (hi - lo) instead: the window low becomes black, also when it is below 0.
 *  - false:  log t of the selected channel (luminance for RGB) through a colormap.
 * Log maps the window low to black and false color to the colormap's first color; linear mode
 * without the black point only uses it to mark values as under.
 * The canvas is sRGB or Display P3 (see ScreenSpace), which share a transfer curve. There is no tone
 * curve or view transform: values above the window clip, each channel on its own, except with `hdr`.
 */
export type DisplayMode = 'log' | 'linear' | 'false';

/**
 * The canvas's color space: which primaries its R, G and B are. It only changes how the RGB view is
 * drawn and what counts as out of gamut; stored values and histograms never depend on it.
 */
export type ScreenSpace = 'srgb' | 'p3';
/** Y of each space's linear R, G and B, both with a D65 white. */
export const SCREEN_Y: Record<ScreenSpace, readonly [number, number, number]> = {
  srgb: [0.2126, 0.7152, 0.0722],
  p3: [0.229, 0.6917, 0.0793],
};
/** Code values (0..255) as a CSS color in that space. */
export const cssColor = (code: number[], space: ScreenSpace) =>
  space === 'p3' ? `color(display-p3 ${code.map((c) => (c / 255).toFixed(4)).join(' ')})` : `rgb(${code.join(' ')})`;

/**
 * Encoding for linear mode. The browser always decodes the canvas with the sRGB curve (P3 has the same), so only `srgb` shows
 * linear light as linear light; the others show how values encoded another way would look on an
 * sRGB screen.
 *  - srgb:   IEC 61966-2-1 piecewise curve
 *  - bt1886: x^(1/2.4), the inverse of the BT.1886 EOTF with zero black (L_B = 0)
 *  - g22:    x^(1/2.2)
 *  - none:   linear values written as code values
 *
 * With `hdr`, each formula simply continues above 1. The browser decodes the canvas with the sRGB
 * curve continued in the same way (CSS Color 4), so with `srgb` twice the window high is twice SDR
 * white. The others are off by as much as they are below 1: see lightAt.
 */
export type Transfer = 'srgb' | 'bt1886' | 'g22' | 'none';
export const TRANSFERS: { id: Transfer; label: string; short?: string; note: string; title: string }[] = [
  { id: 'srgb', label: 'sRGB', note: 'Correct brightness, for sRGB and P3 screens', title: 'The brightness curve of IEC 61966-2-1 sRGB. Display P3 uses the same one, and the browser decodes the picture with it, so it is right for both gamuts' },
  {
    id: 'bt1886',
    label: 'x^(1/2.4)',
    short: '1/2.4',
    note: 'Inverse of a 2.4 power. Mid-tones come out lighter here',
    title: 'Inverse of a 2.4 power, the BT.1886 EOTF with zero black. The canvas is still shown as sRGB, so mid-tones come out lighter than with sRGB encoding: this is not a BT.1886 display',
  },
  { id: 'g22', label: 'x^(1/2.2)', short: '1/2.2', note: 'Inverse of a 2.2 power. Close to sRGB except near black', title: 'Inverse of a pure 2.2 power. Shown as sRGB, it matches sRGB encoding except near black' },
  { id: 'none', label: 'None', note: 'Mid-tones far too dark: only for comparing encodings', title: 'Linear values written as code values with no encoding. Shown as sRGB, mid-tones look far too dark: for comparing encodings, not for judging the image' },
];

/** What log mode takes the log2 of in the RGB view. */
export type LogOf = 'channel' | 'luminance';
export const LOG_OF: { id: LogOf; label: string; icon: string; note: string; title: string }[] = [
  {
    id: 'channel',
    label: 'Each channel',
    icon: 'each',
    note: 'Equal stops in every channel; colors fade and shift hue',
    title: 'log2 of R, G and B separately: equal stops in every channel, but colors lose saturation and shift hue, like log footage without a LUT',
  },
  {
    id: 'luminance',
    label: 'Y, keep hue',
    icon: 'yhue',
    note: 'Y sets the brightness; R:G:B keep their ratios',
    title: "log2 of luminance Y sets the brightness on screen; R:G:B keep their linear-light ratios, then sRGB encoding. Colors too saturated for the screen at that brightness clip per channel, unmarked. RAW: shown demosaiced",
  },
];
export type ViewChannel = 'rgb' | 'r' | 'g' | 'b' | 'l' | 'a';

export interface DisplayParams {
  mode: DisplayMode;
  channel: ViewChannel;
  /** The window, as values: lo < hi, hi > 0. */
  lo: number;
  hi: number;
  /** Smallest positive value in the image: where log and false color start when lo is at or below 0. */
  minPos: number;
  colormap: ColormapId;
  /** Encoding applied in linear mode. */
  transfer: Transfer;
  /** Linear mode: the window low is black (subtracted from every channel). Off: exposure only. */
  blackPoint: boolean;
  /** Log mode, RGB view: log2 of each channel, or of luminance with R:G:B kept. */
  logOf: LogOf;
  /** Quantize false color into one band per power of two, aligned to the grid origin (format.ts). */
  bands: boolean;
  /** Mark out-of-window and special values with solid colors. */
  clip: boolean;
  /** Dim everything outside the window. */
  isolate: boolean;
  /** The canvas's color space for this image and view: sRGB wherever there are no primaries to convert. */
  space: ScreenSpace;
  /**
   * Linear mode on the HDR canvas: values above the window high go on above SDR white, which is
   * code value 1, instead of clipping. Never set for log and false color, or for the histogram.
   */
  hdr: boolean;
  /** Don't mark values above the window: they are highlights whose clipping the picture hides on purpose. */
  hideOver?: boolean;
}

/**
 * Mark colors. In false color they are drawn striped with black, so no colormap color (Turbo's
 * dark blue and red ends, say) can pass for a mark.
 */
export const CLIP_COLORS = {
  under: [0.1, 0.25, 1.0],
  over: [1.0, 0.1, 0.1],
  nan: [1.0, 0.0, 1.0],
  negative: [0.0, 0.75, 0.7],
  gamut: [1.0, 0.55, 0.0],
  hover: [1.0, 0.95, 0.0],
} as const;

/** Narrowest display window, in stops (log2 units). */
export const MIN_WINDOW = 1 / 64;

/** The values in an image a window may span: from the lowest (0 or below where there are any) to the largest. */
export interface DataBounds {
  /** Lowest finite value in any channel: minPos when every value is positive. */
  floor: number;
  /** Smallest and largest positive value in any channel. */
  minPos: number;
  max: number;
}

/**
 * Keeps a window [lo, hi] inside the image's values. keepSpan (for moves) shifts a window with
 * lo > 0 instead of shrinking it, keeping its width in stops. Null bounds (no positive values)
 * leave it alone.
 */
export function clampWindow(lo: number, hi: number, d: DataBounds | null, keepSpan = false): [number, number] {
  if (!d) return [lo, hi];
  const step = 2 ** MIN_WINDOW;
  const top = Math.max(d.max, d.minPos * step);
  if (keepSpan && lo > 0) {
    const a = Math.log2(d.minPos), b = Math.log2(top);
    const span = Math.min(Math.log2(hi / lo), b - a);
    const l = Math.min(Math.max(Math.log2(lo), a), b - span);
    return [2 ** l, 2 ** (l + span)];
  }
  lo = Math.min(Math.max(lo, d.floor), top / step);
  hi = Math.max(Math.min(hi, top), (lo > 0 ? lo : d.minPos) * step);
  return [lo, hi];
}

/** Where log and false color start: the window low, or the smallest positive value when it is at or below 0. */
const logLow = (p: DisplayParams) => (p.lo > 0 ? p.lo : Math.min(p.minPos, p.hi / 2));
/** The window in log2, for log and false color. */
export const logWindow = (p: DisplayParams): [number, number] => [Math.log2(logLow(p)), Math.log2(p.hi)];

/**
 * Values below the first are marked under, above the second over. Compared as values, not as
 * log2 or band positions, so a value exactly at a window edge (the maximum, with Full) is inside.
 * The slack, a few float32 roundings, is for values the GPU computes (photosites, Y).
 */
export function markLimits(p: DisplayParams): [number, number] {
  const lo = p.mode === 'linear' ? p.lo : logLow(p);
  const slack = 4e-7;
  return [lo - Math.abs(lo) * slack, p.hi * (1 + slack)];
}
/** Values below this are marked negative: 0, or the window low where linear mode puts that below 0. */
export const negativeLimit = (p: DisplayParams) => (p.mode === 'linear' ? Math.min(p.lo, 0) : 0);

export const srgbEncode = (x: number) =>
  x <= 0.0031308 ? 12.92 * x : 1.055 * Math.pow(x, 1 / 2.4) - 0.055;

/** The largest code value of the HDR canvas, whose pixels are half floats. */
export const HDR_MAX = 65504;

export function encode(x: number, t: Transfer): number {
  switch (t) {
    case 'srgb': return srgbEncode(x);
    case 'bt1886': return Math.pow(x, 1 / 2.4);
    case 'g22': return Math.pow(x, 1 / 2.2);
    case 'none': return x;
  }
}

/**
 * For a neutral value v (any sign): how it is marked (null: inside the window) and the display code
 * value it gets (`level`, 0..1; with `hdr` also above 1, and then not marked as over). The shader in
 * renderer.ts does the same per pixel.
 */
export function valueToDisplay(v: number, p: DisplayParams): { mark: 'negative' | 'under' | 'over' | null; level: number } {
  const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
  const [under, over] = markLimits(p);
  const mark = v < negativeLimit(p) ? 'negative' : v > over ? (p.hdr ? null : 'over') : v < under ? 'under' : null;
  if (p.mode === 'linear') {
    const t = p.blackPoint ? (v - p.lo) / (p.hi - p.lo) : v / p.hi;
    return { mark, level: p.hdr ? Math.min(HDR_MAX, encode(Math.max(0, t), p.transfer)) : encode(clamp01(t), p.transfer) };
  }
  if (!(v > 0)) return { mark: mark ?? 'under', level: 0 };
  const [a, b] = logWindow(p);
  const e = p.mode === 'false' && p.bands ? gridFloor(Math.log2(v)) + 0.5 : Math.log2(v);
  return { mark, level: clamp01((e - a) / (b - a)) };
}

export const srgbDecode = (x: number) => (x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4));

/**
 * The light a code value stands for, as a multiple of SDR white. This is what the canvas asks for:
 * how bright SDR white is, and how far above it the screen goes, a page can't know.
 */
export const lightOf = (code: number) => srgbDecode(code);
/** The light at `x` times the window high with this encoding, as a multiple of SDR white (no black point). */
export const lightAt = (x: number, t: Transfer) => lightOf(encode(x, t));

/** Code values (0..1, or above 1 with hdr) as 8-bit ones, for swatches: they end at SDR white. */
export const to8bit = (code: number[]) => code.map((c) => Math.round(Math.min(1, c) * 255));

/**
 * The code values (1 is SDR white; in p.space) the RGB view draws for a pixel, without any marks. Null for
 * false color, and for NaN / Inf, which are always drawn as a mark. `rgb` is the pixel in the linear
 * RGB of p.space (the shader's `disp`), `y` its luminance from the stored values. The shader in renderer.ts does
 * the same per pixel; out-of-range channels clip on their own, so a negative one becomes 0.
 */
export function rgbToCode(rgb: number[], y: number, p: DisplayParams): number[] | null {
  if (p.mode === 'false' || !rgb.every(Number.isFinite)) return null;
  let code: number[];
  if (p.mode === 'log' && p.logOf === 'luminance') {
    const w = SCREEN_Y[p.space], yd = w[0] * rgb[0] + w[1] * rgb[1] + w[2] * rgb[2];
    const gain = y > 0 && yd > 0 ? srgbDecode(valueToDisplay(y, p).level) / yd : 0;
    code = rgb.map((v) => srgbEncode(Math.min(1, Math.max(0, v * gain))));
  } else {
    code = rgb.map((v) => valueToDisplay(v, p).level);
  }
  return code;
}
/** The same in 8 bits (0..255), as the SDR canvas has them. */
export function rgbToScreen(rgb: number[], y: number, p: DisplayParams): number[] | null {
  const code = rgbToCode(rgb, y, p);
  return code && to8bit(code);
}
