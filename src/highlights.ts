import { demosaicOffsets } from './raw-process';

// What to show where photosites reached the sensor's limit. The recorded values are never changed:
// estimates live in a separate plane that only the picture is drawn from.

/** 'rebuilt': clipped channels are estimated. 'white': all channels are cut where the first one clips. */
export type HighlightId = 'rebuilt' | 'white' | 'recorded';

/**
 * Three non-negative values in 32 bits: 9 bits each and a shared exponent, as in WebGL's RGB9_E5,
 * so the picture and the probe use the same numbers. Good to about 1/500 of the largest one.
 */
export function packRgb(r: number, g: number, b: number): number {
  const max = Math.max(r, g, b);
  if (!(max > 0)) return 0;
  // The smallest exponent that keeps the largest value within 9 bits after rounding.
  let e = Math.max(-16, Math.floor(Math.log2(max))) + 1;
  if (Math.round(max * 2 ** (9 - e)) > 511) e++;
  const s = 2 ** (9 - e), q = (v: number) => (v > 0 ? Math.min(511, Math.round(v * s)) : 0);
  return (((e + 15) << 27) | (q(b) << 18) | (q(g) << 9) | q(r)) >>> 0;
}
export function unpackRgb(p: number): [number, number, number] {
  const s = 2 ** ((p >>> 27) - 24);
  return [(p & 511) * s, ((p >>> 9) & 511) * s, ((p >>> 18) & 511) * s];
}

/**
 * The RGB drawn in place of pixel `p` of `data`, in the units of `data`; null where the recorded values
 * are drawn. `clipped` is RawImage's.
 */
export function drawnRgb(clipped: { plane: Uint32Array | null; matrix: number[] | null } | null | undefined, p: number): [number, number, number] | null {
  const packed = clipped?.plane?.[p];
  if (!packed) return null;
  const v = unpackRgb(packed), m = clipped!.matrix, [r, g, b] = v;
  return m ? [m[0] * r + m[1] * g + m[2] * b, m[3] * r + m[4] * g + m[5] * b, m[6] * r + m[7] * g + m[8] * b] : v;
}

/** Fewer photosites than this at the top are no sign of a limit: they can be hot or tiny sparkles. */
const MIN_SPIKE = 64;

/**
 * The DN from which photosites of one CFA cell count as clipped, or null when none do. A limit shows
 * as a pile at the end of the counts, and it can lie below the white level that a camera table gives.
 * `counts` is the DN histogram, `black` and `white` the levels in use.
 */
export function clipLevel(counts: Uint32Array, black: number, white: number): { dn: number; pile: boolean } | null {
  let max = counts.length - 1;
  while (max > 0 && !counts[max]) max--;
  const range = white - black;
  if (!(range > 0) || max <= black) return null;
  // The end of the data without the few hot photosites beyond it.
  let top = max, seen = 0;
  while (top > black && (seen += counts[top]) < 8) top--;
  // A pile: the last 1% of the range holds far more than the 4% below it would lead to expect.
  const sum = (a: number, b: number) => {
    let s = 0;
    for (let i = Math.max(0, Math.ceil(a)); i <= Math.min(max, Math.floor(b)); i++) s += counts[i];
    return s;
  };
  const w = Math.max(2, 0.01 * range), pile = sum(top - w, max), below = sum(top - 5 * w, top - w - 1e-9) / 4;
  if (top > black + 0.85 * range && pile >= MIN_SPIKE && pile > 4 * below) return { dn: Math.ceil(top - w), pile: true };
  // No pile. Values at the white level are clipped, unless the data goes on well above it.
  const limit = Math.ceil(white - 0.005 * range);
  return max >= limit && max <= white + 0.03 * range ? { dn: limit, pile: false } : null;
}

/**
 * Which channels of each demosaiced pixel contain a clipped photosite: bit 0 R, 1 G, 2 B, in the order of
 * `demosaic`'s output (rows bottom-up). `dn` is top-down; `levels` holds the DN from which each CFA
 * cell is clipped. Null when nothing is.
 */
export function clippedChannels(
  dn: Uint16Array, W: number, H: number, site: number[], cw: number, ch: number, levels: number[],
): Uint8Array | null {
  // The demosaic turned around: the pixels that each photosite is part of.
  const from = demosaicOffsets(site, cw, ch);
  const reach = site.map((k, cell) => {
    const cx = cell % cw, cy = Math.floor(cell / cw), to: [number, number][] = [];
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        const px = (((cx + dx) % cw) + cw) % cw, py = (((cy + dy) % ch) + ch) % ch;
        const o = from[(py * cw + px) * 3 + k];
        if (o.dx.some((x, i) => x === -dx && o.dy[i] === -dy)) to.push([dx, dy]);
      }
    }
    return to;
  });
  let mask: Uint8Array | null = null;
  for (let y = 0; y < H; y++) {
    const cy = (y % ch) * cw;
    for (let x = 0; x < W; x++) {
      const c = cy + (x % cw);
      if (dn[y * W + x] < levels[c]) continue;
      mask ??= new Uint8Array(W * H);
      for (const [dx, dy] of reach[c]) {
        const xx = x + dx, yy = y + dy;
        if (xx >= 0 && yy >= 0 && xx < W && yy < H) mask[(H - 1 - yy) * W + xx] |= 1 << site[c];
      }
    }
  }
  return mask;
}

/** Side of the squares that the color around clipped areas is measured in, in pixels. */
const TILE = 8;
/** An estimate goes at most this far above the level where its channel clips. */
const MAX_GAIN = 8;

interface ColorMap { w: number; h: number; r: Float32Array; b: Float32Array }

/**
 * The color of the bright, unclipped pixels around each place: ln(R/G) and ln(B/G), relative to
 * `neutral`, on a grid of TILE px. Brighter pixels count more, as they are more likely the same
 * surface. Where a square has too few of them, wider ones take over, and a neutral last. `unit`
 * scales the values so that green clips at 1.
 */
function surroundingColor(data: Float32Array, mask: Uint8Array, W: number, H: number, neutral: [number, number], unit: number): ColorMap {
  type Level = { w: number; h: number; s: Float32Array; r: Float32Array; b: Float32Array };
  const make = (w: number, h: number): Level => ({ w, h, s: new Float32Array(w * h), r: new Float32Array(w * h), b: new Float32Array(w * h) });
  const levels = [make(Math.ceil(W / TILE), Math.ceil(H / TILE))];
  const [nr, nb] = neutral, base = levels[0];
  for (let y = 0; y < H; y += 2) {
    const row = Math.floor(y / TILE) * base.w;
    for (let x = 0; x < W; x += 2) {
      const p = y * W + x;
      if (mask[p]) continue;
      const r = data[p * 4] * nr * unit, g = data[p * 4 + 1] * unit, b = data[p * 4 + 2] * nb * unit, sum = r + g + b;
      // Under 1/10 of a clipped neutral, noise and other surfaces say more than the light does.
      if (sum < 0.3 || r < 0.01 || g < 0.01 || b < 0.01) continue;
      const t = row + Math.floor(x / TILE), weight = (sum / 3) ** POWER;
      base.s[t] += weight;
      base.r[t] += weight * Math.log(r / g);
      base.b[t] += weight * Math.log(b / g);
    }
  }
  for (let l = base; l.w > 1 || l.h > 1; l = levels[levels.length - 1]) {
    const up = make(Math.ceil(l.w / 2), Math.ceil(l.h / 2));
    for (let y = 0; y < l.h; y++) {
      for (let x = 0; x < l.w; x++) {
        const i = y * l.w + x, j = (y >> 1) * up.w + (x >> 1);
        up.s[j] += l.s[i];
        up.r[j] += l.r[i];
        up.b[j] += l.b[i];
      }
    }
    levels.push(up);
  }
  // From the widest square down: each keeps its own mean as far as it has enough bright pixels.
  let wide: ColorMap = { w: 1, h: 1, r: new Float32Array(1), b: new Float32Array(1) };
  for (const l of levels.reverse()) {
    for (let y = 0; y < l.h; y++) {
      for (let x = 0; x < l.w; x++) {
        const i = y * l.w + x, [r, b] = sample(wide, (x + 0.5) / 2 - 0.5, (y + 0.5) / 2 - 0.5), all = l.s[i] + ENOUGH;
        l.r[i] = (l.r[i] + ENOUGH * r) / all;
        l.b[i] = (l.b[i] + ENOUGH * b) / all;
      }
    }
    wide = l;
  }
  return wide;
}
/** How much more brighter pixels count, and how many pixels at the clip level outweigh the wider square. */
const POWER = 6, ENOUGH = 4;
/** How much of the surroundings' green or magenta tint goes into the estimates. */
const TINT = 0.5;
/**
 * How much of the surroundings' color goes into pixels with all three channels clipped. The brightest
 * things, such as clouds, lamps and reflections, are usually less colorful than what is around them.
 */
const COLOR = 0.5;

/** Bilinear, in units of the map's squares from the center of the first one. */
function sample(m: ColorMap, x: number, y: number): [number, number] {
  x = Math.min(m.w - 1, Math.max(0, x));
  y = Math.min(m.h - 1, Math.max(0, y));
  const x0 = Math.floor(x), y0 = Math.floor(y), x1 = Math.min(m.w - 1, x0 + 1), y1 = Math.min(m.h - 1, y0 + 1);
  const fx = x - x0, fy = y - y0, a = (1 - fx) * (1 - fy), b = fx * (1 - fy), c = (1 - fx) * fy, d = fx * fy;
  const i = y0 * m.w + x0, j = y0 * m.w + x1, k = y1 * m.w + x0, l = y1 * m.w + x1;
  return [a * m.r[i] + b * m.r[j] + c * m.r[k] + d * m.r[l], a * m.b[i] + b * m.b[j] + c * m.b[k] + d * m.b[l]];
}

/**
 * Estimates the clipped channels of demosaiced pixels. The channels that aren't clipped give the
 * brightness, and the color of the surroundings gives the ratio to the clipped ones. Where all
 * three are clipped, nothing is known but a lower limit, which then gets half of that color.
 *
 * `data` is RGBA with rows as in `mask`: camera RGB with any gains. `neutral` turns its R and B into
 * those of a gray under the light of the photo (equal to G), `clip` is where each channel clips.
 * Returns packed RGB per pixel in the units of `data`, 0 where nothing is clipped.
 */
export function rebuildHighlights(
  data: Float32Array, mask: Uint8Array, W: number, H: number, neutral: [number, number], clip: number[],
): { plane: Uint32Array<ArrayBuffer>; pixels: [number, number, number] } {
  const around = surroundingColor(data, mask, W, H, neutral, 1 / clip[1]);
  const plane = new Uint32Array(W * H), pixels: [number, number, number] = [0, 0, 0];
  const v = [0, 0, 0], ratio = [0, 1, 0];
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const p = y * W + x, bits = mask[p];
      if (!bits) continue;
      const [r, b] = sample(around, (x + 0.5) / TILE - 0.5, (y + 0.5) / TILE - 0.5);
      // Light varies from blue to orange, seldom from green to magenta; that part is mostly other surfaces.
      const tint = ((1 - TINT) * (r + b)) / 2;
      // With two channels clipped, less color the closer the third is to its limit, so there is no edge
      // where that one clips as well.
      const left = bits === 6 ? 0 : bits === 5 ? 1 : bits === 3 ? 2 : -1;
      const near = bits === 7 ? 1 : left < 0 ? 0 : Math.min(1, Math.max(0, data[p * 4 + left] / clip[left]));
      const color = 1 - (1 - COLOR) * near;
      ratio[0] = Math.exp((r - tint) * color) / neutral[0];
      ratio[2] = Math.exp((b - tint) * color) / neutral[1];
      let level = 0, n = 0, least = 0;
      for (let c = 0; c < 3; c++) {
        v[c] = Math.max(0, data[p * 4 + c]);
        least = Math.max(least, v[c] / ratio[c]);
        if (bits & (1 << c)) continue;
        level += v[c] / ratio[c];
        n++;
      }
      level = n ? level / n : least;
      for (let c = 0; c < 3; c++) if (bits & (1 << c)) v[c] = Math.max(v[c], Math.min(level * ratio[c], MAX_GAIN * clip[c]));
      // The surroundings can be another surface, such as the trees below a clipped sky. Their ratios can put
      // green below its limit, where it would stay, and the pixel pink. So it is at least the geometric mean
      // of the other two, by the same ratios.
      if (bits & 2) v[1] = Math.max(v[1], Math.min(Math.sqrt((v[0] / ratio[0]) * (v[2] / ratio[2])), MAX_GAIN * clip[1]));
      pixels[2 - n]++;
      plane[p] = packRgb(v[0], v[1], v[2]);
    }
  }
  return { plane, pixels };
}

/** Every channel cut at `limit`, where the first one clips, so a clipped gray is white. 0 where nothing is above it. */
export function cutHighlights(data: Float32Array, W: number, H: number, limit: number): Uint32Array<ArrayBuffer> {
  const plane = new Uint32Array(W * H), cut = limit * (1 + 1e-6);
  for (let p = 0, i = 0; p < plane.length; p++, i += 4) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    if (r > cut || g > cut || b > cut) plane[p] = packRgb(Math.min(r, limit), Math.min(g, limit), Math.min(b, limit));
  }
  return plane;
}
