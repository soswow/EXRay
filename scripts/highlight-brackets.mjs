/**
 * Compares rebuilt highlights with darker frames of the same bracket, for docs/raw/highlights.md.
 *
 *   node scripts/highlight-brackets.mjs bright.cr3,dark.cr3,darker.cr3 …
 *
 * Each argument is one scene: the frame to rebuild, then darker ones from the same place, separated by
 * commas. Where the bright frame is clipped, the first darker frame that isn't has the truth. Its values
 * are multiplied by the ratio of the exposures, measured in the green of unclipped pixels.
 *
 * The color error is the distance between the rebuilt and the true (log2 R/G, log2 B/G), in stops.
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
const { clippedChannels, unpackRgb } = await server.ssrLoadModule('/src/highlights.ts');

const at = (values, share) => {
  const s = Float32Array.from(values).sort();
  return s[Math.min(s.length - 1, Math.floor(share * s.length))];
};
let id = 0;
async function open(path) {
  const file = readFileSync(path);
  const img = await decodeRaw(file.buffer.slice(file.byteOffset, file.byteOffset + file.length), ++id, 'wb');
  const { raw, data, width: W, height: H } = img;
  if (raw.kind !== 'cfa') throw new Error('no mosaic');
  const site = raw.cellColor.map((c) => (c === 3 ? 1 : c));
  const mask = raw.clipped && clippedChannels(raw.dn, W, H, site, raw.cellW, raw.cellH, raw.clipped.cellLevel);
  return { data, W, H, mask, wb: raw.wb, plane: raw.clipped?.plane };
}

/** For one, two and three clipped channels: [color error, green error, green error as recorded], medians in stops. */
async function measure(paths) {
  const bright = await open(paths[0]), { data, mask, plane, W, H } = bright;
  if (!mask) return null;
  const dark = [];
  for (const path of paths.slice(1)) {
    const f = await open(path), ratios = [];
    if (f.W !== W || f.H !== H) throw new Error(`${basename(path)} has another size`);
    for (let p = 0; p < W * H; p += 97) {
      const v = data[p * 4 + 1], d = f.data[p * 4 + 1];
      if (!mask[p] && v > 0.3 && v < 0.8 && d > 0) ratios.push(v / d);
    }
    const exposure = at(ratios, 0.5);
    dark.push({ ...f, scale: [0, 1, 2].map((c) => (exposure * bright.wb[c]) / f.wb[c]) });
  }
  const errors = [1, 2, 3].map(() => [[], [], []]);
  for (let p = 0; p < W * H; p += 7) {
    if (!mask[p]) continue;
    const f = dark.find((d) => !d.mask?.[p]);
    if (!f) continue;
    const truth = f.scale.map((s, c) => s * f.data[p * 4 + c]);
    // Close to the black level, the truth is mostly noise.
    if (Math.min(...truth) < 0.02) continue;
    const [r, g, b] = unpackRgb(plane[p]).map((v, c) => Math.log2(v / truth[c]));
    const e = errors[(mask[p] & 1) + ((mask[p] >> 1) & 1) + (mask[p] >> 2) - 1];
    e[0].push(Math.hypot(r - g, b - g));
    e[1].push(Math.abs(g));
    e[2].push(Math.abs(Math.log2(data[p * 4 + 1] / truth[1])));
  }
  return errors.map((e) => (e[0].length < 500 ? null : e.map((v) => at(v, 0.5))));
}

console.log('Median errors in stops: color, green, green as recorded\n1 clipped         2 clipped         3 clipped');
const all = [[], [], []];
for (const arg of process.argv.slice(2)) {
  const paths = arg.split(','), r = await measure(paths).catch((e) => console.log(`${basename(paths[0])}: ${e.message}`));
  if (!r) continue;
  r.forEach((e, n) => e && all[n].push(e));
  console.log(`${r.map((e) => (e ? e.map((v) => v.toFixed(2)).join(' ') : ' –    –    – ')).join('    ')}    ${basename(paths[0])}`);
}
all.forEach((rows, n) => {
  if (!rows.length) return;
  const range = (k) => `${Math.min(...rows.map((e) => e[k])).toFixed(2)} to ${Math.max(...rows.map((e) => e[k])).toFixed(2)}, middle ${at(rows.map((e) => e[k]), 0.5).toFixed(2)}`;
  console.log(`${n + 1} clipped (${rows.length} scenes): color ${range(0)}; green ${range(1)}; green as recorded ${range(2)}`);
});
await server.close();
