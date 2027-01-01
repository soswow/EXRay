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
  const v = unpackRgb(packed), m = clipped!.matrix;
  return m ? convertDrawn(m, v) : v;
}

/**
 * A drawn color converted with the matrix `m`. Rounded to 2⁻²⁰, far finer than the packed values, so
 * terms that cancel give 0. A rest such as 2e-16 would stretch the logarithmic axis of the histogram.
 */
export function convertDrawn(m: number[], [r, g, b]: [number, number, number]): [number, number, number] {
  const row = (i: number) => Math.round((m[i] * r + m[i + 1] * g + m[i + 2] * b) * 2 ** 20) / 2 ** 20;
  return [row(0), row(3), row(6)];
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
/** `lamp` has, in both of its channels, how sure it is that a place is part of a colored lamp, 0 to 1. */
interface Around { near: ColorMap; far: ColorMap; lamp: ColorMap; trend: Trend | null }
/**
 * How the color of lamps gets stronger toward the middle. In `r`, by how much ln(1st/2nd channel) rises when
 * the second brightest channel gets brighter by 1, as a natural logarithm. In `b`, ln of that second channel at the rim.
 */
type Trend = ColorMap;

/**
 * The color of the bright, unclipped pixels around each place: ln(R/G) and ln(B/G), relative to
 * `neutral`, on a grid of TILE px. It spreads along smooth areas and stops at edges, so a clipped sky
 * takes the color of the sky further up and not that of the trees beside it. Where nothing can be
 * reached this way, the nearest bright pixels give the color: where a square has too few of them,
 * wider ones take over, and a neutral last. `unit` scales the values so that green clips at 1.
 *
 * `near` prefers the color close by, as a sky changes slowly over the image. `far` is an average over a
 * wide area. It is for fully clipped places, whose immediate neighbors are often fringes or other things.
 *
 * A lamp against a dark background has a rim so steep that it counts as an edge. So for lamps the color
 * of the rim is used, which spreads a short way over all but the hardest edges. Elsewhere that would
 * pick up colored fringes. Only pixels with all channels recorded count for it, and mostly those that
 * almost clip, as further out other light mixes in.
 */
function surroundingColor(data: Float32Array, mask: Uint8Array, W: number, H: number, neutral: [number, number], clip: number[]): Around {
  type Level = { w: number; h: number; s: Float32Array; r: Float32Array; b: Float32Array };
  const make = (w: number, h: number): Level => ({ w, h, s: new Float32Array(w * h), r: new Float32Array(w * h), b: new Float32Array(w * h) });
  const levels = [make(Math.ceil(W / TILE), Math.ceil(H / TILE))];
  const unit = 1 / clip[1], [nr, nb] = neutral, base = levels[0], tiles = base.w * base.h;
  // For spreading: weight and weighted ln(R/G), the same for ln(B/G), also for the rims of lamps, the
  // sums for the trend in them, and the mean R, G and B of each tile.
  const flow = new Float32Array(tiles * 4), rims = new Float32Array(tiles * 4), line = new Float32Array(tiles * 4), rest = new Float32Array(tiles * 4), mean = new Float32Array(tiles * 3), count = new Float32Array(tiles);
  for (let y = 0; y < H; y += 2) {
    const row = Math.floor(y / TILE) * base.w;
    for (let x = 0; x < W; x += 2) {
      const p = y * W + x, t = row + Math.floor(x / TILE), bits = mask[p];
      const r = data[p * 4] * nr * unit, g = data[p * 4 + 1] * unit, b = data[p * 4 + 2] * nb * unit, sum = r + g + b;
      mean[t * 3] += r;
      mean[t * 3 + 1] += g;
      mean[t * 3 + 2] += b;
      count[t]++;
      // With only blue or only red clipped, the other ratio is still known.
      if (bits === 4 && r > 0 && g > 0) {
        flow[t * 4]++;
        flow[t * 4 + 1] += Math.log(r / g);
      } else if (bits === 1 && b > 0 && g > 0) {
        flow[t * 4 + 2]++;
        flow[t * 4 + 3] += Math.log(b / g);
      }
      if (bits) continue;
      if (r > 0.003 && g > 0.003 && b > 0.003) {
        const share = Math.max(data[p * 4] / clip[0], data[p * 4 + 1] / clip[1], data[p * 4 + 2] / clip[2]), close = share ** RIM_POWER;
        const first = Math.max(r, g, b), second = sum - first - Math.min(r, g, b), ls = Math.log(second);
        if (share > 0.1) {
          const x = Math.log(first), w = share * share;
          line[t * 4] += w;
          line[t * 4 + 1] += w * x;
          line[t * 4 + 2] += w * (x - ls);
          line[t * 4 + 3] += w * x * x;
          rest[t * 4] += w * x * (x - ls);
        }
        rest[t * 4 + 1] += close;
        rest[t * 4 + 2] += close * ls;
        rims[t * 4] += close;
        rims[t * 4 + 1] += close * Math.log(r / g);
        rims[t * 4 + 2] += close;
        rims[t * 4 + 3] += close * Math.log(b / g);
      }
      // Under 1/10 of a clipped neutral, noise and other surfaces say more than the light does.
      if (sum < 0.3 || r < 0.01 || g < 0.01 || b < 0.01) continue;
      const weight = (sum / 3) ** POWER, lr = Math.log(r / g), lb = Math.log(b / g), smooth = (sum / 3) ** 2;
      base.s[t] += weight;
      base.r[t] += weight * lr;
      base.b[t] += weight * lb;
      flow[t * 4] += smooth;
      flow[t * 4 + 1] += smooth * lr;
      flow[t * 4 + 2] += smooth;
      flow[t * 4 + 3] += smooth * lb;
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
  for (let t = 0; t < tiles; t++) {
    const n = Math.max(1, count[t]);
    for (let c = 0; c < 4; c++) {
      flow[t * 4 + c] /= n;
      rims[t * 4 + c] /= n;
      line[t * 4 + c] /= n;
      rest[t * 4 + c] /= n;
    }
    for (let c = 0; c < 3; c++) mean[t * 3 + c] = Math.log(Math.max(0.02, mean[t * 3 + c] / n));
  }
  const fill = (from: Float32Array, reach: number, edge: number, other: ColorMap) => {
    const some = spread(from, mean, other.w, other.h, reach, edge), map: ColorMap = { w: other.w, h: other.h, r: new Float32Array(tiles), b: new Float32Array(tiles) };
    for (let t = 0; t < tiles; t++) {
      map.r[t] = (some[t * 4 + 1] + FALLBACK * other.r[t]) / (some[t * 4] + FALLBACK);
      map.b[t] = (some[t * 4 + 3] + FALLBACK * other.b[t]) / (some[t * 4 + 2] + FALLBACK);
    }
    return map;
  };
  // From far to near, each filling in where the next one finds nothing.
  const maps: ColorMap[] = [];
  for (const reach of REACH) maps.push(fill(flow, reach, EDGE, maps.length ? maps[maps.length - 1] : wide));
  const far = maps[0], near = maps[maps.length - 1], rim = fill(rims, SOFT_REACH, SOFT_EDGE, wide), lamp = findLamps(data, mask, W, H, neutral, rim, mean);
  for (let t = 0; t < tiles; t++) {
    const k = lamp.r[t];
    for (const map of [far, near]) {
      map.r[t] += k * (rim.r[t] - map.r[t]);
      map.b[t] += k * (rim.b[t] - map.b[t]);
    }
  }
  return { far, near, lamp, trend: lamp.r.some((k) => k > 0) ? lampTrend(line, rest, mean, wide.w, wide.h) : null };
}

/**
 * Fits a line to the unclipped pixels around each tile: ln(1st/2nd channel) over ln(1st). Close to a lamp's
 * limit its own light outshines the rest more, so its color gets stronger.
 *
 * The line is over the brightest channel and then turned around, as the second one is darker and noisier.
 */
function lampTrend(line: Float32Array, rest: Float32Array, guide: Float32Array, w: number, h: number): Trend {
  const a = spread(line, guide, w, h, SOFT_REACH, SOFT_EDGE), b = spread(rest, guide, w, h, SOFT_REACH, SOFT_EDGE);
  const trend: Trend = { w, h, r: new Float32Array(w * h), b: new Float32Array(w * h) };
  for (let t = 0; t < w * h; t++) {
    const n = a[t * 4] + 1e-9, x = a[t * 4 + 1] / n, y = a[t * 4 + 2] / n;
    // The 0.02 keeps the line flat where all pixels are about equally bright.
    const slope = Math.min(0.5, (b[t * 4] / n - x * y) / (a[t * 4 + 3] / n - x * x + 0.02));
    trend.r[t] = slope / (1 - slope);
    trend.b[t] = b[t * 4 + 2] / (b[t * 4 + 1] + 1e-12);
  }
  return trend;
}

/**
 * Finds colored lamps. Where one channel alone is clipped, the other two are still recorded. If the color
 * at the rim is strong, and the ratio of these two is about the same there, the place very likely has the
 * color of the rim too. This spreads to the clipped pixels beside it, where nothing can be compared.
 */
function findLamps(data: Float32Array, mask: Uint8Array, W: number, H: number, neutral: [number, number], rim: ColorMap, guide: Float32Array): ColorMap {
  const { w, h } = rim, gray = [neutral[0], 1, neutral[1]], flow = new Float32Array(w * h * 4), lamp = new Float32Array(w * h);
  const color = [0, 0, 0];
  let any = false;
  for (let y = 0; y < H; y += 2) {
    for (let x = 0; x < W; x += 2) {
      const p = y * W + x, bits = mask[p], c = bits === 1 ? 0 : bits === 2 ? 1 : bits === 4 ? 2 : -1;
      if (c < 0) continue;
      const i = c === 0 ? 1 : 0, j = c === 2 ? 1 : 2, vi = data[p * 4 + i] * gray[i], vj = data[p * 4 + j] * gray[j];
      if (!(vi > 0 && vj > 0)) continue;
      const t = Math.floor(y / TILE) * w + Math.floor(x / TILE);
      [color[0], color[2]] = sample(rim, (x + 0.5) / TILE - 0.5, (y + 0.5) / TILE - 0.5);
      flow[t * 4] += 4 / TILE ** 2;
      const [from, to] = c === 1 ? STRONG_GREEN : STRONG, strong = Math.min(1, (color[c] - (color[i] + color[j]) / 2 - from) / (to - from));
      if (strong <= 0) continue;
      flow[t * 4 + 1] += (4 / TILE ** 2) * strong * Math.exp(-(((Math.log(vi / vj) - (color[i] - color[j])) / MATCH) ** 2));
      any = true;
    }
  }
  if (any) {
    const some = spread(flow, guide, w, h, SOFT_REACH, SOFT_EDGE);
    for (let t = 0; t < lamp.length; t++) lamp[t] = some[t * 4 + 1] / (some[t * 4] + FALLBACK);
  }
  return { w, h, r: lamp, b: lamp };
}

/**
 * Smooths the four values of each tile over `reach` tiles without crossing edges, which are steps in
 * `guide`, the logarithm of its R, G and B. This is the recursive filter of Gastal and Oliveira,
 * "Domain Transform for Edge-Aware Image and Video Processing" (2011), but a step counts by its square,
 * so that a smooth gradient doesn't add up to an edge.
 */
function spread(from: Float32Array, guide: Float32Array, w: number, h: number, reach: number, edge: number): Float32Array {
  const values = from.slice();
  // Moves tile `to` toward tile `next`; at their places in the array.
  const mix = (v: Float32Array, to: number, next: number, a: number) => {
    v[to] += a * (v[next] - v[to]);
    v[to + 1] += a * (v[next + 1] - v[to + 1]);
    v[to + 2] += a * (v[next + 2] - v[to + 2]);
    v[to + 3] += a * (v[next + 3] - v[to + 3]);
  };
  const across = (i: number, j: number) => {
    let step = 0;
    for (let c = 0; c < 3; c++) step = Math.max(step, Math.abs(guide[i * 3 + c] - guide[j * 3 + c]));
    return 1 / reach + (step / edge) ** 2;
  };
  const dx = new Float32Array(w * h), dy = new Float32Array(w * h);
  for (let i = 0; i < dx.length; i++) {
    if (i % w) dx[i] = across(i, i - 1);
    if (i >= w) dy[i] = across(i, i - w);
  }
  // Several rounds, each over half the distance of the one before, to hide that color goes along rows
  // and columns. Each round does both orders, as the last direction alone would leave streaks.
  const ROUNDS = reach > 50 ? 5 : 3, turned = new Float32Array(values.length);
  for (let round = 1; round <= ROUNDS; round++) {
    const sigma = Math.sqrt(3 / (4 ** ROUNDS - 1)) * 2 ** (ROUNDS - round);
    const kx = dx.map((d) => Math.exp((-Math.SQRT2 * d) / sigma)), ky = dy.map((d) => Math.exp((-Math.SQRT2 * d) / sigma));
    const rows = (v: Float32Array) => {
      for (let y = 0; y < h; y++) {
        for (let i = y * w + 1; i < (y + 1) * w; i++) mix(v, i * 4, i * 4 - 4, kx[i]);
        for (let i = (y + 1) * w - 2; i >= y * w; i--) mix(v, i * 4, i * 4 + 4, kx[i + 1]);
      }
    };
    const columns = (v: Float32Array) => {
      for (let i = w; i < w * h; i++) mix(v, i * 4, (i - w) * 4, ky[i]);
      for (let i = w * (h - 1) - 1; i >= 0; i--) mix(v, i * 4, (i + w) * 4, ky[i + w]);
    };
    turned.set(values);
    rows(values);
    columns(values);
    columns(turned);
    rows(turned);
    for (let i = 0; i < values.length; i++) values[i] = (values[i] + turned[i]) / 2;
  }
  return values;
}
/** How much more brighter pixels count, and how many pixels at the clip level outweigh the wider square. */
const POWER = 6, ENOUGH = 4;
/** How far color spreads along smooth areas, in tiles, and the step between two tiles that stops it, as a natural logarithm. */
const REACH = [128, 32, 8], EDGE = 0.15;
/** What the color from further away counts for, against color that spread to a place. */
const FALLBACK = 1e-3;
/** The reach and the edge for lamps, whose blurred rims have to be crossed. */
const SOFT_REACH = 16, SOFT_EDGE = 1;
/** How much the pixels of a rim that are close to clipping count over others. */
const RIM_POWER = 8;
/**
 * From where a color counts as that of a lamp, and where it does fully: ln of the clipped channel over the
 * geometric mean of the others. Daylight and light bulbs vary between blue and orange, so those colors have to
 * be much stronger than green. Weaker greens can be those of leaves beside a cloud.
 */
const STRONG = [1, 2], STRONG_GREEN = [0.25, 0.75];
/** How far the ratio of the two recorded channels may be from that of the rim, as a natural logarithm. */
const MATCH = 1;
/** How far the color of a lamp may be continued beyond that of its rim, as a natural logarithm: 0.43 stops. */
const MAX_TREND = 0.3;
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
  const around = surroundingColor(data, mask, W, H, neutral, clip);
  const plane = new Uint32Array(W * H), pixels: [number, number, number] = [0, 0, 0];
  const v = [0, 0, 0], ratio = [0, 1, 0], NONE = [0, 0];
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const p = y * W + x, bits = mask[p];
      if (!bits) continue;
      const tx = (x + 0.5) / TILE - 0.5, ty = (y + 0.5) / TILE - 0.5;
      for (let c = 0; c < 3; c++) v[c] = Math.max(0, data[p * 4 + c]);
      // Light varies from blue to orange, seldom from green to magenta; that part is mostly other surfaces,
      // except in a colored lamp.
      const lamp = sample(around.lamp, tx, ty)[0], less = (1 - TINT) * (1 - lamp);
      const left = bits === 6 ? 0 : bits === 5 ? 1 : bits === 3 ? 2 : -1;
      const near = bits === 7 ? NONE : sample(around.near, tx, ty);
      // With two channels clipped, closer to what three get the closer the third is to its limit. `wide` is
      // that for the source of the color. `full` is for how much of it is used: from 0 where the second one
      // starts to clip to 1 where the third does, so there is no step at either border.
      const wide = bits === 7 ? 1 : left < 0 ? 0 : Math.min(1, v[left] / clip[left]);
      let full = bits === 7 ? 1 : 0;
      if (left >= 0 && v[left] > 0) {
        const t = (less * (near[0] + near[1])) / 2;
        ratio[0] = Math.exp(near[0] - t) / neutral[0];
        ratio[2] = Math.exp(near[1] - t) / neutral[1];
        let over = Infinity;
        for (let c = 0; c < 3; c++) if (c !== left) over = Math.min(over, Math.log(((v[left] / ratio[left]) * ratio[c]) / clip[c]));
        over = Math.max(0, over);
        full = over / (over + Math.max(0, Math.log(clip[left] / v[left])) + 1e-6);
      }
      const far = wide > 0 ? sample(around.far, tx, ty) : NONE;
      const r = wide * far[0] + (1 - wide) * near[0], b = wide * far[1] + (1 - wide) * near[1];
      const tint = (less * (r + b)) / 2, color = 1 - (1 - COLOR) * full * (1 - lamp);
      ratio[0] = Math.exp((r - tint) * color) / neutral[0];
      ratio[2] = Math.exp((b - tint) * color) / neutral[1];
      let level = 0, total = 0, n = 0, least = 0;
      for (let c = 0; c < 3; c++) {
        least = Math.max(least, v[c] / ratio[c]);
        if (bits & (1 << c)) continue;
        // In a lamp, the brighter one counts more, as other light changes the darker one more.
        const weight = lamp ? ratio[c] ** (2 * lamp) : 1;
        level += (weight * v[c]) / ratio[c];
        total += weight;
        n++;
      }
      level = n ? level / total : least;
      // The clipped ones are at least at their limits. That counts more the closer the last one is to its own.
      if (n === 1) level += full * Math.max(0, least - level);
      // The color of a lamp gets stronger toward the middle, as it does in the rim.
      let first = -1, stronger = 1;
      if (lamp > 0 && around.trend) {
        first = r > 0 && r >= b ? 0 : b > 0 ? 2 : 1;
        const second = Math.max(first === 0 ? -Infinity : r, first === 1 ? -Infinity : 0, first === 2 ? -Infinity : b);
        const [rise, from] = sample(around.trend, tx, ty), more = rise * (Math.log(level / clip[1]) + second - from);
        stronger = Math.exp(lamp * Math.max(-MAX_TREND, Math.min(MAX_TREND, more)));
      }
      for (let c = 0; c < 3; c++) if (bits & (1 << c)) v[c] = Math.max(v[c], Math.min(level * ratio[c] * (c === first ? stronger : 1), MAX_GAIN * clip[c]));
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
