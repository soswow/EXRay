/**
 * Pure RAW processing helpers (no LibRaw): CFA cells, orientation, masked-pixel noise,
 * demosaicing.
 *
 * Mosaic data is described by a repeating cell of cw × ch photosites anchored at the top-left
 * visible pixel; `site` gives each cell's color as 0 R, 1 G, 2 B.
 */
function gcd(a: number, b: number): number {
  return b ? gcd(b, a % b) : a;
}
export const lcm = (a: number, b: number) => (a / gcd(a, b)) * b;

/** Smallest cell (dividing cw × ch) over which `same(x, y, x % w, y % h)` holds everywhere. */
export function minimalPeriod(cw: number, ch: number, key: (x: number, y: number) => string): { w: number; h: number } {
  const ok = (w: number, h: number) => {
    for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) if (key(x, y) !== key(x % w, y % h)) return false;
    return true;
  };
  let bw = cw, bh = ch;
  for (let w = 1; w <= cw; w++) {
    if (cw % w) continue;
    for (let h = 1; h <= ch; h++) {
      if (ch % h || w * h >= bw * bh) continue;
      if (ok(w, h)) [bw, bh] = [w, h];
    }
  }
  return { w: bw, h: bh };
}

export function patternName(colors: number[], w: number, h: number, xtrans: boolean): string {
  if (xtrans) return 'X-Trans';
  if (w === 2 && h === 2) return colors.map((c) => 'RGBG'[c] ?? '?').join('');
  return `${w}×${h} CFA`;
}

// ---------- orientation ----------

/** LibRaw's `flip` in words. Cameras write 3, 5 and 6; the mirrored ones come from other programs. */
export const FLIP_NAMES: Record<number, string> = {
  1: 'mirrored left to right',
  2: 'mirrored top to bottom',
  3: 'rotated 180°',
  4: 'mirrored along the diagonal',
  5: 'rotated 90° CCW',
  6: 'rotated 90° CW',
  7: 'mirrored along the other diagonal',
};

/**
 * LibRaw's `flip` is three bits, applied to a destination pixel in this order (its flip_index()):
 * 4 swaps x and y, 2 reverses the rows, 1 reverses the columns. So 3 is a turn by 180°, 5 by 90°
 * counter-clockwise and 6 by 90° clockwise.
 * Returns the source coordinate for a destination pixel, and the destination size.
 */
export function orientation(flip: number, W: number, H: number) {
  if (!(flip & 7)) return null;
  const swap = (flip & 4) !== 0, rows = (flip & 2) !== 0, cols = (flip & 1) !== 0;
  return {
    w: swap ? H : W,
    h: swap ? W : H,
    src: (x: number, y: number) => {
      const sx = swap ? y : x, sy = swap ? x : y;
      return [cols ? W - 1 - sx : sx, rows ? H - 1 - sy : sy] as const;
    },
  };
}

/** Where the top-left pixel of an area ends up once the full W × H readout is turned upright. */
export function uprightOrigin(flip: number, W: number, H: number, a: { x: number; y: number; w: number; h: number }): [number, number] {
  const x = flip & 1 ? W - a.x - a.w : a.x, y = flip & 2 ? H - a.y - a.h : a.y;
  return flip & 4 ? [y, x] : [x, y];
}

/** Rotates interleaved 16-bit pixels (n values each). */
export function orientPixels<T extends Uint16Array<ArrayBuffer>>(src: T, W: number, H: number, n: number, flip: number): Uint16Array<ArrayBuffer> {
  const o = orientation(flip, W, H);
  if (!o) return src;
  const dst = new Uint16Array(src.length);
  for (let y = 0; y < o.h; y++) {
    for (let x = 0; x < o.w; x++) {
      const [sx, sy] = o.src(x, y);
      const s = (sy * W + sx) * n, d = (y * o.w + x) * n;
      for (let c = 0; c < n; c++) dst[d + c] = src[s + c];
    }
  }
  return dst;
}

/** The CFA cell as seen after rotating the image; values per cell are carried along. */
export function orientCell<T>(cell: T[], cw: number, ch: number, W: number, H: number, flip: number) {
  const o = orientation(flip, W, H);
  if (!o) return { cell, cw, ch };
  // A quarter turn swaps the cell axes even when the cropped image is square.
  const [nw, nh] = flip & 4 ? [ch, cw] : [cw, ch];
  const out: T[] = [];
  for (let y = 0; y < nh; y++) {
    for (let x = 0; x < nw; x++) {
      const [sx, sy] = o.src(x, y);
      out.push(cell[(((sy % ch) + ch) % ch) * cw + (((sx % cw) + cw) % cw)]);
    }
  }
  return { cell: out, cw: nw, ch: nh };
}

// ---------- noise from the masked border ----------

export interface MaskedNoise {
  /**
   * Standard deviation of masked photosites in DN, after iterative 5σ clipping (which drops hot
   * and dead photosites). Each region and CFA position is measured about its own mean, then the
   * variances are pooled. Includes everything a dark photosite shows: read noise, ADC
   * quantization, row/column pattern noise and dark current.
   */
  sigma: number;
  /** Photosites kept after clipping, and in total. */
  used: number;
  pixels: number;
  region: string;
  /**
   * Row-to-row and column-to-column offset noise in DN (σ of row or column means, less the part
   * the pixel noise explains): 0 when none is detected, null when no region has enough lines.
   */
  rowSigma: number | null;
  colSigma: number | null;
  /** Clipped mean DN and kept photosite count per CFA cell (same cell indexing as `cellIndex`). */
  cellMean: number[];
  cellCount: number[];
}

/** Clipping limit for the noise statistics, in standard deviations. */
const CLIP_K = 5;

/**
 * Mean and standard deviation of a DN histogram after iterative CLIP_K·σ clipping, starting from
 * the median and MAD. The standard deviation is computed from the kept values themselves, so it
 * is not limited to whole DN the way a MAD of integer data is. `lo`/`hi` is the DN range the
 * returned statistics were computed on.
 */
function clippedStats(h: Uint32Array, n: number) {
  const quantile = (hist: Uint32Array, total: number, q: number) => {
    const target = q * (total - 1);
    let acc = 0;
    for (let v = 0; v < hist.length; v++) {
      acc += hist[v];
      if (acc > target) return v;
    }
    return hist.length - 1;
  };
  const med = quantile(h, n, 0.5);
  const dev = new Uint32Array(65536);
  for (let v = 0; v < 65536; v++) if (h[v]) dev[Math.abs(v - med)] += h[v];
  const mad = quantile(dev, n, 0.5);
  // The MAD only sets the first clipping window; at least ±1 DN so tight data isn't cut.
  let lo = Math.ceil(med - CLIP_K * Math.max(1, mad * 1.4826));
  let hi = Math.floor(med + CLIP_K * Math.max(1, mad * 1.4826));
  let out = { mean: med, sigma: 0, used: 0, lo, hi };
  for (let it = 0; it < 30; it++) {
    // Sums about the median keep the variance free of cancellation error.
    let m = 0, s = 0, s2 = 0;
    for (let v = Math.max(0, lo); v <= Math.min(65535, hi); v++) {
      const k = h[v];
      if (!k) continue;
      const d = v - med;
      m += k;
      s += d * k;
      s2 += d * d * k;
    }
    if (m < 2) break;
    const md = s / m;
    const mean = med + md;
    const sigma = Math.sqrt(Math.max(0, (s2 - m * md * md) / (m - 1)));
    out = { mean, sigma, used: m, lo, hi };
    const nlo = Math.ceil(mean - CLIP_K * Math.max(sigma, 0.5));
    const nhi = Math.floor(mean + CLIP_K * Math.max(sigma, 0.5));
    if (nlo === lo && nhi === hi) break;
    [lo, hi] = [nlo, nhi];
  }
  return out;
}

/** A rectangle of masked photosites, in raw coordinates; x1/y1 exclusive. */
export interface MaskedRegion {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  name: string;
}

/**
 * Masked border regions: the camera's own optical-black areas when known, else LibRaw's left
 * and top margins (which are not checked to be dark here). Rows/columns within `guard` of an
 * edge are skipped, since they often hold transition or dummy values.
 */
export function maskedRegions(
  rawW: number,
  rawH: number,
  left: number,
  top: number,
  known: { x: number; y: number; w: number; h: number; name: string }[],
  guard = 4,
): MaskedRegion[] {
  const out: MaskedRegion[] = [];
  const add = (x0: number, x1: number, y0: number, y1: number, name: string) => {
    if (x1 - x0 - 2 * guard >= 8 && y1 - y0 - 2 * guard >= 8) out.push({ x0: x0 + guard, x1: x1 - guard, y0: y0 + guard, y1: y1 - guard, name });
  };
  if (known.length) for (const k of known) add(k.x, k.x + k.w, k.y, k.y + k.h, k.name);
  else {
    add(0, left, top, rawH, `left ${left} px (LibRaw margin)`);
    add(left, rawW, 0, top, `top ${top} px (LibRaw margin)`);
  }
  return out;
}

/**
 * Noise of the masked border: σ pooled over regions and CFA positions, and row and column
 * offset noise. Also returns the clipped per-cell mean, used as the measured black level.
 *
 * Each region is measured on its own (its own per-cell means, clipping windows and σ), since
 * the left and top borders of a sensor can sit at slightly different levels.
 */
export function maskedNoise(
  raw: Uint16Array,
  rawW: number,
  regions: MaskedRegion[],
  cellIndex: (x: number, y: number) => number,
  cells: number,
): MaskedNoise | null {
  const pixels = regions.reduce((n, r) => n + (r.x1 - r.x0) * (r.y1 - r.y0), 0);
  if (pixels < 2000) return null;

  let varSum = 0, dof = 0, kept = 0;
  const meanSum = new Array(cells).fill(0), meanN = new Array(cells).fill(0);
  // Row/column excess variance, summed over regions as Σ (excess × lines) and Σ lines.
  const line = { row: { num: 0, den: 0 }, col: { num: 0, den: 0 } };

  for (const r of regions) {
    // Per-cell histograms of DN, so the statistics are exact.
    const hists = Array.from({ length: cells }, () => new Uint32Array(65536));
    const counts = new Array(cells).fill(0);
    for (let y = r.y0; y < r.y1; y++) {
      for (let x = r.x0; x < r.x1; x++) {
        const c = cellIndex(x, y);
        hists[c][raw[y * rawW + x]]++;
        counts[c]++;
      }
    }
    // Per cell: clipped mean and the kept DN range. An empty range (hi < lo) leaves the cell out.
    const center = new Array(cells).fill(0), keepLo = new Array(cells).fill(0), keepHi = new Array(cells).fill(-1);
    let rVar = 0, rDof = 0;
    for (let c = 0; c < cells; c++) {
      if (counts[c] < 100) continue;
      const st = clippedStats(hists[c], counts[c]);
      if (st.used < 2) continue;
      center[c] = st.mean;
      keepLo[c] = st.lo;
      keepHi[c] = st.hi;
      rVar += st.sigma * st.sigma * (st.used - 1);
      rDof += st.used - 1;
      kept += st.used;
      meanSum[c] += st.mean * st.used;
      meanN[c] += st.used;
    }
    if (!rDof) continue;
    varSum += rVar;
    dof += rDof;
    const rSigma2 = rVar / rDof;

    // Row and column offsets: the spread of row (column) means of the kept photosites, each
    // taken relative to its cell's mean. A mean of m photosites also carries pixel noise of
    // variance σ²/m, which is subtracted (σ² is the region's total pixel variance, which also
    // holds the line noise, so this slightly over-subtracts).
    for (const rows of [true, false]) {
      const [a0, a1, b0, b1] = rows ? [r.y0, r.y1, r.x0, r.x1] : [r.x0, r.x1, r.y0, r.y1];
      const means: number[] = [];
      let inv = 0;
      for (let a = a0; a < a1; a++) {
        let s = 0, m = 0;
        for (let b = b0; b < b1; b++) {
          const x = rows ? b : a, y = rows ? a : b;
          const c = cellIndex(x, y), v = raw[y * rawW + x];
          if (v < keepLo[c] || v > keepHi[c]) continue;
          s += v - center[c];
          m++;
        }
        if (m >= 8) {
          means.push(s / m);
          inv += 1 / m;
        }
      }
      // A region needs enough lines for their spread to mean anything.
      if (means.length < 16) continue;
      const mu = means.reduce((p, q) => p + q, 0) / means.length;
      const spread = means.reduce((p, q) => p + (q - mu) ** 2, 0) / (means.length - 1);
      const acc = rows ? line.row : line.col;
      acc.num += (spread - rSigma2 * (inv / means.length)) * means.length;
      acc.den += means.length;
    }
  }
  if (!dof) return null;
  // Pooled excess variance; a negative pool means nothing detectable, reported as 0.
  const lineSigma = (a: { num: number; den: number }) => (a.den ? Math.sqrt(Math.max(0, a.num / a.den)) : null);

  return {
    sigma: Math.sqrt(varSum / dof),
    used: kept,
    pixels,
    region: regions.map((r) => r.name).join(' + '),
    rowSigma: lineSigma(line.row),
    colSigma: lineSigma(line.col),
    cellMean: meanSum.map((s, c) => (meanN[c] ? s / meanN[c] : NaN)),
    cellCount: meanN,
  };
}

/** The same repeating cell, re-anchored so that its (0, 0) is the old cell's (ox, oy). */
export function shiftCell<T>(cell: T[], cw: number, ch: number, ox: number, oy: number): T[] {
  const out: T[] = [];
  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) out.push(cell[(((y + oy) % ch) + ch) % ch * cw + ((((x + ox) % cw) + cw) % cw)]);
  }
  return out;
}

// ---------- demosaic ----------

/**
 * Which photosites make up each color of a demosaiced pixel, per CFA cell and color (cell * 3 + color):
 * its own, else all of that color in the 3×3 neighborhood (5×5 if there are none).
 */
export function demosaicOffsets(site: number[], cw: number, ch: number): { dx: number[]; dy: number[] }[] {
  const offsets: { dx: number[]; dy: number[] }[] = [];
  for (let cy = 0; cy < ch; cy++) {
    for (let cx = 0; cx < cw; cx++) {
      for (let k = 0; k < 3; k++) {
        const dx: number[] = [], dy: number[] = [];
        if (site[cy * cw + cx] === k) {
          dx.push(0);
          dy.push(0);
        } else {
          for (let r = 1; r <= 2 && !dx.length; r++) {
            for (let oy = -r; oy <= r; oy++) {
              for (let ox = -r; ox <= r; ox++) {
                const sx = (((cx + ox) % cw) + cw) % cw, sy = (((cy + oy) % ch) + ch) % ch;
                if (site[sy * cw + sx] === k) {
                  dx.push(ox);
                  dy.push(oy);
                }
              }
            }
          }
        }
        offsets.push({ dx, dy });
      }
    }
  }
  return offsets;
}

/**
 * One color (`k`: 0 R, 1 G, 2 B) of one pixel, as `demosaic` makes it, and how many photosites it is
 * the mean of. `at` gives a photosite's value, and `offsets` is demosaicOffsets' entry for the pixel and color.
 */
export function demosaicAt(
  at: (x: number, y: number) => number,
  W: number,
  H: number,
  site: number[],
  cw: number,
  ch: number,
  { dx, dy }: { dx: number[]; dy: number[] },
  k: number,
  x: number,
  y: number,
): { value: number; n: number } {
  let s = 0, n = 0;
  for (let j = 0; j < dx.length; j++) {
    const xx = x + dx[j], yy = y + dy[j];
    if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
    s += at(xx, yy);
    n++;
  }
  // Near corners every usual neighbor can be outside the image (e.g. X-Trans):
  // widen the search until a photosite of this color turns up.
  for (let r = 1; !n && r <= 6; r++) {
    for (let yy = Math.max(0, y - r); yy <= Math.min(H - 1, y + r); yy++) {
      for (let xx = Math.max(0, x - r); xx <= Math.min(W - 1, x + r); xx++) {
        if (site[(yy % ch) * cw + (xx % cw)] !== k) continue;
        s += at(xx, yy);
        n++;
      }
    }
  }
  return { value: n ? s / n : 0, n };
}

/**
 * Generic bilinear-style demosaic that works for any CFA: each missing color is the mean of the
 * photosites that `demosaicOffsets` gives for it. For Bayer this is exactly bilinear interpolation.
 *
 * `norm` holds the photosite values (rows top-down) at stride `inStride`, so it can live in the
 * output's alpha lane. Writes R, G, B of `out` (rows bottom-up unless `topDown`); alpha is left
 * for the caller.
 */
export function demosaic(
  norm: Float32Array,
  inStride: number,
  inOffset: number,
  W: number,
  H: number,
  site: number[],
  cw: number,
  ch: number,
  out: Float32Array,
  topDown = false,
) {
  // Per cell and color: the neighbor offsets to average.
  const offsets = demosaicOffsets(site, cw, ch).map(({ dx, dy }) => ({ dx, dy, idx: Int32Array.from(dx.map((x, i) => (dy[i] * W + x) * inStride)) }));

  // Sparse patterns may have no match within 5×5 even in the interior. Use the
  // wider edge search there too, instead of dividing by an empty neighbor count.
  const dense = offsets.every(({ idx }) => idx.length > 0);
  // Only the R, G and B lanes are written, so input stored in the alpha lane stays intact.
  for (let y = 0; y < H; y++) {
    const outRow = (topDown ? y : H - 1 - y) * W * 4, cy = (y % ch) * cw;
    const yInner = y >= 2 && y < H - 2;
    for (let x = 0; x < W; x++) {
      const p = (y * W + x) * inStride + inOffset, o = outRow + x * 4, cell = (cy + (x % cw)) * 3;
      if (dense && yInner && x >= 2 && x < W - 2) {
        for (let k = 0; k < 3; k++) {
          const idx = offsets[cell + k].idx, n = idx.length;
          if (n === 1) {
            out[o + k] = norm[p + idx[0]];
          } else {
            let s = 0;
            for (let j = 0; j < n; j++) s += norm[p + idx[j]];
            out[o + k] = s / n;
          }
        }
      } else {
        for (let k = 0; k < 3; k++) out[o + k] = demosaicAt((xx, yy) => norm[(yy * W + xx) * inStride + inOffset], W, H, site, cw, ch, offsets[cell + k], k, x, y).value;
      }
    }
  }
}
