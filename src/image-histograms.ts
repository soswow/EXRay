import { convertDrawn, unpackRgb } from './highlights';
import { HistogramAccumulator } from './histogram';
import type { ChannelHistogram, ChannelKey } from './types';

/**
 * Histograms for R, G, B and luminance. Luminance is computed in chunks to bound memory.
 * `rgb` supplies ready-made R/G/B histograms (RAW photosites) instead of reading them from `data`.
 */
export function buildHistograms(
  data: Float32Array,
  pixels: number,
  w: [number, number, number],
  rgb?: { R: ChannelHistogram; G: ChannelHistogram; B: ChannelHistogram },
): Record<ChannelKey, ChannelHistogram> {
  const u32 = new Uint32Array(data.buffer, data.byteOffset, data.length);
  const acc = { R: new HistogramAccumulator(), G: new HistogramAccumulator(), B: new HistogramAccumulator(), L: new HistogramAccumulator() };
  if (!rgb) {
    acc.R.add(data, u32, 0, 4, pixels);
    acc.G.add(data, u32, 1, 4, pixels);
    acc.B.add(data, u32, 2, 4, pixels);
  }

  const CHUNK = 1 << 16;
  const lum = new Float32Array(CHUNK);
  const lumBits = new Uint32Array(lum.buffer);
  for (let p = 0; p < pixels; p += CHUNK) {
    const n = Math.min(CHUNK, pixels - p);
    for (let j = 0; j < n; j++) {
      const i = (p + j) * 4;
      lum[j] = w[0] * data[i] + w[1] * data[i + 1] + w[2] * data[i + 2];
    }
    acc.L.add(lum, lumBits, 0, 1, n);
  }
  return rgb ? { ...rgb, L: acc.L.result() } : { R: acc.R.result(), G: acc.G.result(), B: acc.B.result(), L: acc.L.result() };
}

/**
 * The same for a RAW image with highlights that aren't drawn as recorded (`plane`, see RawClipped): one
 * set of histograms of what is drawn and one of the recorded values. Photosites (`rgb`) have only the
 * recorded ones, as a rebuilt pixel isn't a photosite. Most pixels are in both sets, and are counted once.
 * `max` is the largest value drawn from `plane`, in any channel or luminance.
 */
export function buildDrawnHistograms(
  data: Float32Array,
  pixels: number,
  w: [number, number, number],
  plane: Uint32Array,
  m: number[] | null,
  rgb?: { R: ChannelHistogram; G: ChannelHistogram; B: ChannelHistogram },
): { histograms: Record<ChannelKey, ChannelHistogram>; recorded: Partial<Record<ChannelKey, ChannelHistogram>>; max: number } {
  const CHUNK = 1 << 16, keys: ChannelKey[] = rgb ? ['L'] : ['R', 'G', 'B', 'L'];
  // Values that are drawn as recorded, recorded values that aren't drawn, and what is drawn instead.
  const sets = [0, 1, 2].map(() => keys.map(() => {
    const values = new Float32Array(CHUNK);
    return { values, bits: new Uint32Array(values.buffer), acc: new HistogramAccumulator() };
  }));
  const [kept, hidden, drawn] = sets;
  let max = 0;
  const put = (set: typeof kept, j: number, r: number, g: number, b: number) => {
    const y = w[0] * r + w[1] * g + w[2] * b;
    if (rgb) set[0].values[j] = y;
    else {
      set[0].values[j] = r;
      set[1].values[j] = g;
      set[2].values[j] = b;
      set[3].values[j] = y;
    }
  };
  for (let p = 0; p < pixels; p += CHUNK) {
    const end = Math.min(pixels, p + CHUNK);
    let same = 0, other = 0;
    for (let q = p; q < end; q++) {
      const i = q * 4, packed = plane[q];
      if (!packed) {
        put(kept, same++, data[i], data[i + 1], data[i + 2]);
        continue;
      }
      put(hidden, other, data[i], data[i + 1], data[i + 2]);
      const v = unpackRgb(packed), [r, g, b] = m ? convertDrawn(m, v) : v;
      put(drawn, other, r, g, b);
      max = Math.max(max, r, g, b, w[0] * r + w[1] * g + w[2] * b);
      other++;
    }
    for (const c of kept) c.acc.add(c.values, c.bits, 0, 1, same);
    for (const c of [...hidden, ...drawn]) c.acc.add(c.values, c.bits, 0, 1, other);
  }
  const result = (set: typeof kept) => Object.fromEntries(keys.map((k, c) => [k, set[c].acc.merge(kept[c].acc).result()]));
  return { histograms: { ...rgb, ...result(drawn) } as Record<ChannelKey, ChannelHistogram>, recorded: result(hidden), max };
}
