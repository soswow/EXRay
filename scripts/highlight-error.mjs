/**
 * Measures how far rebuilt highlights are from the truth, for docs/raw/highlights.md.
 *
 *   node scripts/highlight-error.mjs photo.cr2 photo.nef …
 *
 * The truth behind a clipped photosite is unknown, so this clips photos that have it: it lowers the
 * limit of all photosites to the level that the brightest 4% of the green ones exceed, rebuilds, and
 * compares green with what was recorded. Photosites that were clipped already are left out, and so
 * are pixels less than 5% above the lowered limit.
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename } from 'node:path';
import { createServer } from 'vite';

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

const at = (sorted, share) => sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))];
const summary = (errors) => {
  const s = Float32Array.from(errors).sort();
  return s.length < 100 ? null : [at(s, 0.5), at(s, 0.95)];
};

/** Errors in stops: [median, 95th percentile] with one or two clipped channels, and with three. */
async function measure(path, id) {
  const file = readFileSync(path);
  const img = await decodeRaw(file.buffer.slice(file.byteOffset, file.byteOffset + file.length), id, 'wb', { highlights: 'recorded' });
  const { raw, width: W, height: H } = img;
  if (raw.kind !== 'cfa') return null;
  const { dn, cellW, cellH, cellBlack, cellWhite, cellScale } = raw, site = raw.cellColor.map((c) => (c === 3 ? 1 : c));
  const cellAt = (x, y) => (y % cellH) * cellW + (x % cellW);

  const green = [];
  for (let y = 0; y < H; y += 3) for (let x = 0; x < W; x += 3) {
    const c = cellAt(x, y);
    if (site[c] === 1) green.push(dn[y * W + x] - cellBlack[c]);
  }
  const limit = Math.round(Math.max(60, at(Float32Array.from(green).sort(), 0.96)));
  const levels = cellBlack.map((b) => Math.floor(b + limit)), unit = raw.ref.range / limit;

  // Develop the photo with the lower limit, scaled so that green clips at 1 again.
  const low = new Uint16Array(dn.length), data = new Float32Array(W * H * 4);
  for (let y = 0, i = 0; y < H; y++) for (let x = 0; x < W; x++, i++) {
    const c = cellAt(x, y);
    low[i] = Math.min(dn[i], levels[c]);
    data[i * 4 + 3] = (low[i] - cellBlack[c]) * cellScale[c] * unit;
  }
  demosaic(data, 4, 3, W, H, site, cellW, cellH, data);
  const mask = clippedChannels(low, W, H, site, cellW, cellH, levels);
  const before = clippedChannels(dn, W, H, site, cellW, cellH, cellWhite.map((w, i) => cellBlack[i] + (w - cellBlack[i]) * 0.97));
  if (!mask) return null;
  const { plane } = rebuildHighlights(data, mask, W, H, [1, 1], raw.wb);

  const some = [], all = [];
  for (let p = 0; p < plane.length; p += 7) {
    const truth = img.data[p * 4 + 1] * unit;
    if (!mask[p] || before?.[p] || !(truth > 1.05)) continue;
    (mask[p] === 7 ? all : some).push(Math.abs(Math.log2(unpackRgb(plane[p])[1] / truth)));
  }
  return [summary(some), summary(all)];
}

const show = (e) => (e ? e.map((v) => v.toFixed(2)).join('  ') : ' –     –  ');
console.log('Error of green in stops: median, 95th percentile\n1–2 clipped   3 clipped');
const results = [];
for (const [i, path] of process.argv.slice(2).entries()) {
  const r = await measure(path, i + 1).catch((e) => console.log(`${basename(path)}: ${e.message}`));
  if (!r) continue;
  results.push(r);
  console.log(`${show(r[0])}    ${show(r[1])}    ${basename(path)}`);
}
for (const [k, name] of ['one or two clipped channels', 'three'].entries()) {
  const rows = results.map((r) => r[k]).filter(Boolean);
  for (const [j, what] of ['median', '95th percentile'].entries()) {
    const s = rows.map((r) => r[j]).sort((a, b) => a - b);
    if (s.length) console.log(`${name}, ${what}: middle photo ${at(s, 0.5).toFixed(2)}, three quarters up to ${at(s, 0.75).toFixed(2)}, worst ${s.at(-1).toFixed(2)} (${s.length} photos)`);
  }
}
await server.close();
