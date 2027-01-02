/** Color samples picked on an image: single pixels and areas, their statistics, and their storage. */
import { drawnRgb } from './highlights';
import type { DecodedImage } from './types';

/** Pixels x0…x1 by y0…y1, both ends included. */
export interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}
export const isPixel = (r: Rect) => r.x0 === r.x1 && r.y0 === r.y1;
export const sameRect = (a: Rect, b: Rect) => a.x0 === b.x0 && a.y0 === b.y0 && a.x1 === b.x1 && a.y1 === b.y1;
export const pixelCount = (r: Rect) => (r.x1 - r.x0 + 1) * (r.y1 - r.y0 + 1);
export const shiftRect = (r: Rect, dx: number, dy: number): Rect => ({ x0: r.x0 + dx, y0: r.y0 + dy, x1: r.x1 + dx, y1: r.y1 + dy });

/** The corner of an area where dragging stopped: [right, bottom]. */
export type Corner = [boolean, boolean];

export interface Sample {
  name: string;
  /** In coordinates that don't depend on what is shown of the file (see sampleOrigin). */
  rect: Rect;
  corner: Corner;
}

/**
 * What to add to image coordinates to get a sample's: an EXR's data window corner (parts can have
 * different ones), or for RAW the shown area's place on the sensor, so samples stay on the same
 * photosites when another area is picked.
 */
export function sampleOrigin(img: DecodedImage): [number, number] {
  if (img.raw) return img.raw.origin;
  const [x, y] = img.parts[img.part]?.dataWindow ?? [0, 0];
  return [x, y];
}

/** "Pixel 3" or "Area 2": one past the highest number in use. */
export function nextName(samples: Sample[], rect: Rect): string {
  const kind = isPixel(rect) ? 'Pixel' : 'Area';
  const used = samples.map((s) => Number(new RegExp(`^${kind} (\\d+)$`).exec(s.name)?.[1] ?? 0));
  return `${kind} ${Math.max(0, ...used) + 1}`;
}

// ---------- storage ----------

const storageKey = (file: string) => `exray:samples:${file}`;

function parseSample(v: unknown): Sample | null {
  const { name, rect, corner } = (v ?? {}) as Partial<Sample>;
  if (typeof name !== 'string' || !rect || ![rect.x0, rect.y0, rect.x1, rect.y1].every(Number.isInteger)) return null;
  if (rect.x1 < rect.x0 || rect.y1 < rect.y0) return null;
  return { name, rect: { x0: rect.x0, y0: rect.y0, x1: rect.x1, y1: rect.y1 }, corner: [corner?.[0] !== false, corner?.[1] !== false] };
}

/** Samples as they were stored, without any that aren't valid. */
export const parseSamples = (list: unknown): Sample[] => (Array.isArray(list) ? list.map(parseSample).filter((s) => s !== null) : []);

/** The samples kept for a file name: for files that aren't in the list of files, such as from the web. */
export function loadSamples(file: string): Sample[] {
  try {
    return parseSamples(JSON.parse(localStorage.getItem(storageKey(file)) ?? '[]'));
  } catch {
    return [];
  }
}

/** False when the browser refused to store them (storage full or blocked). */
export function saveSamples(file: string, samples: Sample[]): boolean {
  try {
    if (samples.length) localStorage.setItem(storageKey(file), JSON.stringify(samples));
    else localStorage.removeItem(storageKey(file));
    return true;
  } catch {
    return false;
  }
}

// ---------- statistics ----------

/** Over the finite values; with none (n = 0) the rest is NaN. */
export interface Summary {
  n: number;
  mean: number;
  min: number;
  max: number;
}

export interface AreaStats {
  /** The image's own channels. For RAW 'cfa' these are the demosaiced values. */
  R: Summary;
  G: Summary;
  B: Summary;
  A: Summary;
  /** Of each pixel's luminance, or the channel itself when the image has just one. */
  L: Summary;
  /** EXR with other primaries: R, G and B of each pixel converted to linear Rec.709, as for the screen. */
  rec709?: Summary[];
  /** The colors drawn in the canvas's own linear RGB, when areaStats was given a matrix to it. */
  screen?: Summary[];
  /** Pixels where a channel is NaN or infinite; those values are left out. */
  bad: number;
  /** RAW: R, G, B and Y as drawn, when that differs from the recorded values in `replaced` pixels: rebuilt or white highlights. */
  drawn?: Summary[];
  replaced?: number;
  /** RAW: the integers behind the pixels, per color R, G, B, G2 (G2 always empty for 'linear'). */
  dn?: Summary[];
  /** RAW 'cfa': the photosites' values (as in the mosaic) for R, G (both greens) and B. */
  sites?: Summary[];
}

/** Collects summaries for a few channels at once. */
class Tally {
  private readonly n: Float64Array;
  private readonly sum: Float64Array;
  private readonly lo: Float64Array;
  private readonly hi: Float64Array;
  constructor(channels: number) {
    this.n = new Float64Array(channels);
    this.sum = new Float64Array(channels);
    this.lo = new Float64Array(channels).fill(Infinity);
    this.hi = new Float64Array(channels).fill(-Infinity);
  }
  /** Adds a value; false when it is NaN or infinite and was left out. */
  add(c: number, v: number): boolean {
    if (v - v !== 0) return false;
    this.n[c]++;
    this.sum[c] += v;
    if (v < this.lo[c]) this.lo[c] = v;
    if (v > this.hi[c]) this.hi[c] = v;
    return true;
  }
  get(c: number): Summary {
    const n = this.n[c];
    return n ? { n, mean: this.sum[c] / n, min: this.lo[c], max: this.hi[c] } : { n, mean: NaN, min: NaN, max: NaN };
  }
}

/**
 * Mean, min and max over the pixels of `r` (image coordinates, inside the image). `toScreen` takes
 * the image's RGB to the canvas's linear RGB, where that isn't Rec.709 (see screenMatrix).
 */
export function areaStats(img: DecodedImage, r: Rect, toScreen: number[] | null = null): AreaStats {
  const { data, width, height, raw, displayMatrix: m } = img;
  const [wr, wg, wb] = img.lumaWeights;
  const t = new Tally(5), conv = m && new Tally(3), s = toScreen, scr = s && new Tally(3);
  const clipped = raw?.clipped?.plane ? raw.clipped : null, dr = clipped && new Tally(4);
  let bad = 0, replaced = 0;
  for (let y = r.y0; y <= r.y1; y++) {
    const row = (height - 1 - y) * width;
    for (let x = r.x0; x <= r.x1; x++) {
      const i = (row + x) * 4;
      const R = data[i], G = data[i + 1], B = data[i + 2];
      const okR = t.add(0, R), okG = t.add(1, G), okB = t.add(2, B);
      const okA = t.add(3, data[i + 3]);
      if (!okR || !okG || !okB || (img.hasAlpha && !okA)) bad++;
      t.add(4, wr * R + wg * G + wb * B);
      if (conv) for (let c = 0; c < 3; c++) conv.add(c, m[c * 3] * R + m[c * 3 + 1] * G + m[c * 3 + 2] * B);
      const d = clipped && drawnRgb(clipped, row + x);
      if (d) replaced++;
      const a = d ? d[0] : R, b = d ? d[1] : G, e = d ? d[2] : B;
      if (dr) {
        dr.add(0, a);
        dr.add(1, b);
        dr.add(2, e);
        dr.add(3, wr * a + wg * b + wb * e);
      }
      if (scr) for (let c = 0; c < 3; c++) scr.add(c, s[c * 3] * a + s[c * 3 + 1] * b + s[c * 3 + 2] * e);
    }
  }
  const out: AreaStats = { R: t.get(0), G: t.get(1), B: t.get(2), A: t.get(3), L: t.get(img.luminanceOnly ? 0 : 4), bad };
  if (conv) out.rec709 = [0, 1, 2].map((c) => conv.get(c));
  if (scr) out.screen = [0, 1, 2].map((c) => scr.get(c));
  if (!raw) return out;
  if (replaced) {
    out.drawn = [0, 1, 2, 3].map((c) => dr!.get(c));
    out.replaced = replaced;
  }

  const dn = new Tally(4);
  if (raw.kind === 'linear') {
    for (let y = r.y0; y <= r.y1; y++) {
      for (let x = r.x0; x <= r.x1; x++) for (let c = 0; c < 3; c++) dn.add(c, raw.dn[(y * width + x) * 3 + c]);
    }
  } else {
    const sites = new Tally(3);
    for (let y = r.y0; y <= r.y1; y++) {
      const cy = (y % raw.cellH) * raw.cellW;
      for (let x = r.x0; x <= r.x1; x++) {
        const cell = cy + (x % raw.cellW), c = raw.cellColor[cell], v = raw.dn[y * width + x];
        dn.add(c, v);
        sites.add(c === 3 ? 1 : c, (v - raw.cellBlack[cell]) * raw.cellScale[cell]);
      }
    }
    out.sites = [0, 1, 2].map((c) => sites.get(c));
  }
  out.dn = [0, 1, 2, 3].map((c) => dn.get(c));
  return out;
}
