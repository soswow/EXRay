import type { ChannelHistogram, ChannelStats, DnSource, ExactDistribution } from './types';

/**
 * Histogram storage: one bin per half-float code, 1024 per stop, covering the entire positive
 * float32 range, including denormals, so nothing is ever clamped or lost. Zero, NaN and Inf values
 * are counted separately in ChannelStats. Negatives can't go on a log axis, but the linear and
 * sqrt axes show them: they get a mirrored set of the same bins, by magnitude (negBins).
 *
 * Inside a stop [2^e, 2^(e+1)), bin k holds the half-float code 2^e * (1 + k / 1024) (10-bit
 * mantissa). Most EXR data is half, or was half before, so this is as fine as such data goes: a
 * drawn step is one code wide. A bin covers what rounds to its code, as converting to half does:
 * half a code to either side. So float32 values go to the nearest code, and bin 0 of a stop also
 * covers the quarter code below 2^e (codes are half as far apart there), 3/4 of a code in all.
 * Bins as [code, next code) instead would give that code only its upper half: a notch at every
 * power of two in half data. Inside a bin, counts are taken as spread evenly in value; that's how
 * cumAt interpolates and how a pixel column takes its part of a bin.
 */
export const BINS_PER_STOP = 1024;
export const EV_ORIGIN = -150; // smallest float32 denormal is 2^-149
export const EV_END = 129; // largest float32 is just under 2^128
export const NUM_BINS = (EV_END - EV_ORIGIN) * BINS_PER_STOP;

/** Bin of a positive finite value. The slow path, for denormals and exact histograms. */
function binOf(v: number): number {
  let e = Math.floor(Math.log2(v));
  let r = v / 2 ** e;
  if (r < 1) (e--, (r *= 2));
  else if (r >= 2) (e++, (r /= 2));
  // The nearest code; past the last one it's the next stop's bin 0.
  return (e - EV_ORIGIN) * BINS_PER_STOP + Math.round((r - 1) * BINS_PER_STOP);
}

export function emptyStats(): ChannelStats {
  return { zero: 0, neg: 0, nan: 0, inf: 0, pos: 0, minPos: 0, maxPos: 0, minNeg: 0, maxNeg: 0 };
}

/**
 * Accumulates a histogram of `count` values read from `src` at `start`, `start + stride`, ...
 * Uses the float bit pattern directly: rounded to 10 mantissa bits (half-float precision), the
 * exponent gives the whole stop and the mantissa the code inside it; a carry out of the mantissa
 * lands on the next stop's first code. Much faster than Math.log2 per value.
 */
export class HistogramAccumulator {
  readonly bins = new Uint32Array(NUM_BINS);
  /** Negatives by magnitude, same layout; allocated at the first negative value. */
  negBins: Uint32Array | null = null;
  zero = 0;
  neg = 0;
  nan = 0;
  inf = 0;
  pos = 0;
  // For positive floats, unsigned bit order equals numeric order.
  private minPosBits = 0xffffffff;
  private maxPosBits = 0;
  private minNeg = 0;
  private maxNeg = -Infinity;

  add(f32: Float32Array, u32: Uint32Array, start: number, stride: number, count: number): void {
    const bins = this.bins;
    let zero = 0, neg = 0, nan = 0, inf = 0, pos = 0;
    let minPosBits = this.minPosBits, maxPosBits = this.maxPosBits, minNeg = this.minNeg, maxNeg = this.maxNeg;
    const end = start + stride * count;
    for (let i = start; i < end; i += stride) {
      const bits = u32[i];
      const exp = (bits >>> 23) & 0xff;
      if (exp === 0xff) {
        if (bits & 0x7fffff) nan++;
        else inf++;
        continue;
      }
      if ((bits & 0x7fffffff) === 0) {
        zero++;
        continue;
      }
      if (bits >>> 31) {
        neg++;
        const v = f32[i];
        if (v < minNeg) minNeg = v;
        if (v > maxNeg) maxNeg = v;
        const nb = (this.negBins ??= new Uint32Array(NUM_BINS));
        // The magnitude's bits: the same bin as the positive value would get.
        nb[exp === 0 ? binOf(-v) : (((bits & 0x7fffffff) + 0x1000) >>> 13) - (127 + EV_ORIGIN) * BINS_PER_STOP]++;
        continue;
      }
      pos++;
      if (bits < minPosBits) minPosBits = bits;
      if (bits > maxPosBits) maxPosBits = bits;
      let bin: number;
      if (exp === 0) {
        // Denormal: rare, so the slow path is fine.
        bin = binOf(f32[i]);
      } else {
        bin = ((bits + 0x1000) >>> 13) - (127 + EV_ORIGIN) * BINS_PER_STOP;
      }
      bins[bin]++;
    }
    this.zero += zero;
    this.neg += neg;
    this.nan += nan;
    this.inf += inf;
    this.pos += pos;
    this.minPosBits = minPosBits;
    this.maxPosBits = maxPosBits;
    this.minNeg = minNeg;
    this.maxNeg = maxNeg;
  }

  /** Counts the values of another one too. */
  merge(o: HistogramAccumulator): this {
    for (let i = 0; i < NUM_BINS; i++) this.bins[i] += o.bins[i];
    if (o.negBins) {
      this.negBins ??= new Uint32Array(NUM_BINS);
      for (let i = 0; i < NUM_BINS; i++) this.negBins[i] += o.negBins[i];
    }
    this.zero += o.zero;
    this.neg += o.neg;
    this.nan += o.nan;
    this.inf += o.inf;
    this.pos += o.pos;
    this.minPosBits = Math.min(this.minPosBits, o.minPosBits);
    this.maxPosBits = Math.max(this.maxPosBits, o.maxPosBits);
    this.minNeg = Math.min(this.minNeg, o.minNeg);
    this.maxNeg = Math.max(this.maxNeg, o.maxNeg);
    return this;
  }

  result(): ChannelHistogram {
    const scratch = new Uint32Array(1);
    const asFloat = new Float32Array(scratch.buffer);
    const bitsToFloat = (b: number) => {
      scratch[0] = b;
      return asFloat[0];
    };
    const stats: ChannelStats = {
      zero: this.zero,
      neg: this.neg,
      nan: this.nan,
      inf: this.inf,
      pos: this.pos,
      minPos: this.pos ? bitsToFloat(this.minPosBits) : 0,
      maxPos: this.pos ? bitsToFloat(this.maxPosBits) : 0,
      minNeg: this.minNeg,
      maxNeg: this.neg ? this.maxNeg : 0,
    };
    return { bins: this.bins, negBins: this.negBins ?? undefined, stats };
  }
}

/** Prefix sums so any range of bins can be summed in O(1). Length NUM_BINS + 1. */
export function cumulative(bins: Uint32Array): Float64Array {
  const cum = new Float64Array(bins.length + 1);
  let acc = 0;
  for (let i = 0; i < bins.length; i++) {
    acc += bins[i];
    cum[i + 1] = acc;
  }
  return cum;
}

/** Interpolated cumulative count at a fractional bin position. */
function cumAt(cum: Float64Array, binPos: number): number {
  if (binPos <= 0) return 0;
  const n = cum.length - 1;
  if (binPos >= n) return cum[n];
  const i = Math.floor(binPos);
  const f = binPos - i;
  return cum[i] + f * (cum[i + 1] - cum[i]);
}

/**
 * Fractional bin position of a positive value: the bin it falls in, plus how far into that bin it
 * lies, linear in value. In code units of the stop (s = 0 … 1024), bin k > 0 spans [k - ½, k + ½);
 * bin 0 spans [-¼, ½), its lower part in the stop below, where codes are half as far apart.
 */
function valueToBin(v: number): number {
  const ev = Math.log2(v);
  const e = Math.floor(ev);
  const s = (v / 2 ** e - 1) * BINS_PER_STOP;
  const base = (e - EV_ORIGIN) * BINS_PER_STOP;
  if (s < 0.5) return base + (s + 0.25) / 0.75;
  if (s >= BINS_PER_STOP - 0.5) return base + BINS_PER_STOP + ((s - BINS_PER_STOP) / 2 + 0.25) / 0.75;
  return base + s + 0.5;
}

/** The half-float code bin i holds: the value it stands for. */
export function binCode(i: number): number {
  const stop = Math.floor(i / BINS_PER_STOP);
  return 2 ** (stop + EV_ORIGIN) * (1 + (i - stop * BINS_PER_STOP) / BINS_PER_STOP);
}

/**
 * The edges [lo, hi) of the bin a value falls in: half a code to either side of its code. For a
 * negative value the mirrored bin's; for 0 (which has no bin), [0, 0].
 */
export function binEdges(v: number): [number, number] {
  if (v === 0) return [0, 0];
  if (v < 0) {
    const [lo, hi] = binEdges(-v);
    return [-hi, -lo];
  }
  const i = binOf(v), code = binCode(i);
  return [(binCode(i - 1) + code) / 2, (code + binCode(i + 1)) / 2];
}

/**
 * Percentile of the positive values (0 when there are none): the half-float code of the value that
 * the given fraction (0..1) of them lies at or below. A code, not a position inside its bin: half
 * data then gives values that are in the image, float32 data the code nearest one (within 0.05 %).
 * Kept inside the smallest and largest positive value, which float32 data has between codes.
 */
export function percentile(cum: Float64Array, fraction: number, st: { minPos: number; maxPos: number }): number {
  const total = cum[cum.length - 1];
  if (total === 0) return 0;
  // At least the first value, so 0 gives the smallest one.
  const target = Math.max(1, Math.min(total, fraction * total));
  // Binary search for the first bin whose cumulative reaches the target.
  let lo = 0, hi = cum.length - 2;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (cum[mid + 1] < target) lo = mid + 1;
    else hi = mid;
  }
  return Math.min(st.maxPos, Math.max(st.minPos, binCode(lo)));
}

/** With HDR, how much of a picture is below SDR white, and how far Auto lets the rest go above it, as a factor. */
const HDR_BELOW = 0.99, HDR_ABOVE = 8;
/**
 * The high end of the automatic window while HDR shows the values above it. `hi` is the one without HDR.
 * Small, bright things such as lamps go above SDR white, so that they don't make all else dark. The limit
 * is 3 stops, as screens can't show much more.
 */
export function hdrHigh(cum: Float64Array, st: { minPos: number; maxPos: number }, hi: number): number {
  return Math.min(hi, Math.max(percentile(cum, HDR_BELOW, st), hi / HDR_ABOVE));
}

/**
 * A channel's finite values as counts below any value v, negatives and zeros included. Everything
 * that counts or draws values (curves, tooltip, percent below) goes through this, whatever the
 * storage: half-float bins, or the exact list of a RAW channel's values.
 */
export interface Distribution {
  /** Finite values below v (strictly). */
  below(v: number): number;
  /**
   * The same for drawing a density, where a value with no width can't be drawn: binned data leaves
   * exact zeros out, exact values count as spread evenly over their one-integer-wide steps.
   */
  drawnBelow(v: number): number;
  /** Present for exact data (RAW photosites): its distinct values and their steps. */
  readonly exact?: ExactDistribution;
  /** Prefix sums of the positive bins (for percentiles). */
  readonly cum: Float64Array;
}

/** The Distribution of a channel histogram. */
export function distribution(h: ChannelHistogram): Distribution {
  const cum = cumulative(h.bins);
  const ex = h.exact;
  if (ex) return { cum, exact: ex, below: (v) => exactBelow(ex, v), drawnBelow: (v) => spreadBelow(ex, v) };
  const st = h.stats;
  const negCum = h.negBins && cumulative(h.negBins);
  const binned = (v: number, zeros: boolean) => {
    if (v > 0) return st.neg + (zeros ? st.zero : 0) + cumAt(cum, valueToBin(v));
    // Negatives of magnitude below |v| lie above v. Without negative bins (none, or data from
    // before they were kept) negatives count as below everything.
    if (v === 0 || !negCum) return st.neg;
    return st.neg - cumAt(negCum, valueToBin(-v));
  };
  return { cum, below: (v) => binned(v, true), drawnBelow: (v) => binned(v, false) };
}

/**
 * Exact histogram of values that take few distinct values (RAW photosites): `values[i]` occurs
 * `counts[i]` times. Values need not be sorted or distinct. `exact` keeps every finite value,
 * including zero and negatives (below black), so a linear axis can show them. The log2 bins hold
 * the positive ones, so code that only knows bins still works.
 *
 * `steps[i]` is the value of one raw integer step where `values[i]` comes from, and `sources[i]`
 * that raw integer and the photosite color it was read from. Each distinct value then gets a bar: one step wide, centered on the value, and
 * narrowed to the midpoint where a neighbor is closer than half a step (two photosite colors on
 * slightly different scales), so bars never overlap.
 */
export function exactHistogram(values: Float64Array, counts: Float64Array, steps?: Float64Array, sources?: DnSource[]): ChannelHistogram {
  const order = Array.from(values.keys()).sort((a, b) => values[a] - values[b]);
  const stats = emptyStats();
  const bins = new Uint32Array(NUM_BINS);
  const fv: number[] = [], fc: number[] = [], fs: number[] = [], fd: DnSource[][] = [];
  for (const i of order) {
    const v = values[i], n = counts[i];
    if (!n) continue;
    if (Number.isNaN(v)) {
      stats.nan += n;
      continue;
    }
    if (!Number.isFinite(v)) {
      stats.inf += n;
      continue;
    }
    if (v === 0) stats.zero += n;
    else if (v < 0) {
      stats.neg += n;
      if (v < stats.minNeg) stats.minNeg = v;
      if (!stats.maxNeg || v > stats.maxNeg) stats.maxNeg = v;
    } else {
      stats.pos += n;
      if (!stats.minPos) stats.minPos = v;
      stats.maxPos = v;
      bins[binOf(v)] += n;
    }
    const step = steps ? steps[i] : NaN, src = sources?.[i];
    const last = fv.length - 1;
    if (last >= 0 && fv[last] === v) {
      fc[last] += n;
      fs[last] = Math.min(fs[last], step);
      // The same value can come from other raw integers on cells with other black levels.
      if (src && !fd[last].some((d) => d.cell === src.cell && d.dn === src.dn)) fd[last].push(src);
    } else {
      fv.push(v);
      fc.push(n);
      fs.push(step);
      fd.push(src ? [src] : []);
    }
  }
  const n = fv.length;
  const cum = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) cum[i + 1] = cum[i] + fc[i];
  // Without steps, the smallest gap between values stands in for one.
  let minGap = Infinity;
  for (let i = 1; i < n; i++) minGap = Math.min(minGap, fv[i] - fv[i - 1]);
  if (!Number.isFinite(minGap)) minGap = Math.abs(fv[0] ?? 1) || 1;
  const lo = new Float64Array(n), hi = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const half = (Number.isFinite(fs[i]) && fs[i] > 0 ? fs[i] : minGap) / 2;
    lo[i] = i > 0 ? Math.max(fv[i] - half, (fv[i - 1] + fv[i]) / 2) : fv[i] - half;
    hi[i] = i < n - 1 ? Math.min(fv[i] + half, (fv[i] + fv[i + 1]) / 2) : fv[i] + half;
  }
  return {
    bins,
    stats,
    exact: { values: Float64Array.from(fv), cum, lo, hi, sources: sources ? fd : undefined },
  };
}

/** Number of finite values below `v` (strictly), from an exact distribution. */
export function exactBelow(exact: ExactDistribution, v: number): number {
  const a = exact.values;
  let lo = 0, hi = a.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (a[mid] < v) lo = mid + 1;
    else hi = mid;
  }
  return exact.cum[lo];
}

/** Index of the first bar that ends above `v` (bars are sorted and don't overlap); n when none. */
export function barAfter(exact: ExactDistribution, v: number): number {
  const a = exact.hi;
  let lo = 0, hi = a.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (a[mid] <= v) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * Like exactBelow, but each value's count is spread evenly over its bar, so a drawn density
 * shows bars as wide as one raw integer step instead of spikes of zero width.
 */
export function spreadBelow(exact: ExactDistribution, v: number): number {
  const j = barAfter(exact, v);
  const { cum, lo, hi } = exact;
  if (j >= lo.length || v <= lo[j]) return cum[j];
  return cum[j] + ((cum[j + 1] - cum[j]) * (v - lo[j])) / (hi[j] - lo[j]);
}
