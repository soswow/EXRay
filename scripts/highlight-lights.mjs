/**
 * Measures how far rebuilt colored lights are from the truth, for docs/raw/highlights.md.
 *
 *   node scripts/highlight-lights.mjs lights.arw …
 *
 * Like highlight-error.mjs, this clips photos that have the real values: it lowers the limit of all
 * photosites by 2 stops, rebuilds, and compares. Here the pixels are sorted by their real color, and the
 * error is that of the brightest clipped channel. Pixels that were clipped already are left out, and so
 * are those less than 5% above the lowered limit.
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename } from 'node:path';
import { createServer } from 'vite';

const STOPS = 2;
const wasm = readFileSync(createRequire(import.meta.url).resolve('@colorhythm/libraw-wasm/libraw.wasm'));
const server = await createServer({
  logLevel: 'error',
  server: { middlewareMode: true, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true },
});
globalThis.fetch = async () => new Response(wasm);
const { decodeRaw } = await server.ssrLoadModule('/src/raw-decode.ts');
const { clippedChannels, rebuildHighlights, unpackRgb } = await server.ssrLoadModule('/src/highlights.ts');
const { demosaic } = await server.ssrLoadModule('/src/raw-process.ts');

/** The name of a strong color: one channel is this far above both others, as a natural logarithm. */
const colorOf = (v) => {
  const over = (c) => Math.log(v[c] / Math.max(...v.filter((_, k) => k !== c)));
  return over(0) > 1 ? 'red' : over(1) > 0.5 ? 'green' : over(2) > 0.7 ? 'blue' : 'other';
};

/** Errors in stops by color and number of clipped channels. */
async function measure(path, id) {
  const file = readFileSync(path);
  const img = await decodeRaw(file.buffer.slice(file.byteOffset, file.byteOffset + file.length), id, 'wb', { highlights: 'recorded' });
  const { raw, width: W, height: H } = img;
  if (raw.kind !== 'cfa') return null;
  const { dn, cellW, cellH, cellBlack, cellWhite, cellScale } = raw, site = raw.cellColor.map((c) => (c === 3 ? 1 : c));
  const limit = Math.round((cellWhite[0] - cellBlack[0]) / 2 ** STOPS);
  const levels = cellBlack.map((b) => Math.floor(b + limit)), unit = raw.ref.range / limit;

  // Develop the photo with the lower limit, scaled so that green clips at 1 again.
  const low = new Uint16Array(dn.length), data = new Float32Array(W * H * 4);
  for (let y = 0, i = 0; y < H; y++) for (let x = 0; x < W; x++, i++) {
    const c = (y % cellH) * cellW + (x % cellW);
    low[i] = Math.min(dn[i], levels[c]);
    data[i * 4 + 3] = (low[i] - cellBlack[c]) * cellScale[c] * unit;
  }
  demosaic(data, 4, 3, W, H, site, cellW, cellH, data);
  const mask = clippedChannels(low, W, H, site, cellW, cellH, levels);
  const before = clippedChannels(dn, W, H, site, cellW, cellH, cellWhite.map((w, i) => cellBlack[i] + (w - cellBlack[i]) * 0.97));
  if (!mask) return null;
  const { plane } = rebuildHighlights(data, mask, W, H, [1, 1], raw.wb);

  const errors = new Map();
  for (let p = 0; p < plane.length; p += 5) {
    if (!mask[p] || before?.[p]) continue;
    const truth = [0, 1, 2].map((c) => Math.max(1e-3, img.data[p * 4 + c] * unit)), clipped = [0, 1, 2].filter((c) => mask[p] & (1 << c));
    const c = clipped.reduce((a, b) => (truth[b] > truth[a] ? b : a));
    if (truth[c] < 1.05 * raw.wb[c]) continue;
    const key = `${colorOf(truth).padEnd(5)}  ${clipped.length}`;
    if (!errors.has(key)) errors.set(key, []);
    errors.get(key).push(Math.abs(Math.log2(unpackRgb(plane[p])[c] / truth[c])));
  }
  return errors;
}

const at = (sorted, share) => sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))];
console.log('Error of the brightest clipped channel in stops\ncolor  clipped  median  95th percentile  pixels');
for (const [i, path] of process.argv.slice(2).entries()) {
  const errors = await measure(path, i + 1).catch((e) => console.log(`${basename(path)}: ${e.message}`));
  if (!errors) continue;
  console.log(basename(path));
  for (const [key, list] of [...errors].sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (list.length < 300) continue;
    const s = Float32Array.from(list).sort();
    console.log(`${key}        ${at(s, 0.5).toFixed(2)}    ${at(s, 0.95).toFixed(2)}             ${s.length}`);
  }
}
await server.close();
