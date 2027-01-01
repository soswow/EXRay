import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test, { after, before } from 'node:test';
import { createServer } from 'vite';
import { dng } from './dng.mjs';

// Sensors and files unlike the usual RGB Bayer picture, which once looked wrong or didn't open.
const wasm = readFileSync(createRequire(import.meta.url).resolve('@colorhythm/libraw-wasm/libraw.wasm'));
const realFetch = globalThis.fetch;
let server, decodeRaw, id = 0;

before(async () => {
  server = await createServer({
    logLevel: 'error',
    server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  globalThis.fetch = async () => new Response(wasm);
  ({ decodeRaw } = await server.ssrLoadModule('./src/raw-decode.ts'));
});
after(async () => {
  globalThis.fetch = realFetch;
  await server.close();
});

const decode = (file, mode = 'wb', options) => decodeRaw(dng(file), ++id, mode, options);
/** R, G, B at x, y counted from the top left. The decoded rows run from the bottom up. */
const at = (r, x, y) => [...r.data.slice(((r.height - 1 - y) * r.width + x) * 4, ((r.height - 1 - y) * r.width + x) * 4 + 3)];

test('a monochrome sensor opens with the same value in R, G and B', async () => {
  const r = await decode({ mono: true, pixel: (x, y) => 1000 + x * 10 + y });
  assert.deepEqual([r.width, r.height], [64, 64]);
  assert.deepEqual(r.raw.modes, ['cam']);
  assert.deepEqual([...r.raw.wb], [1, 1, 1]);
  for (const [x, y] of [[0, 0], [5, 3], [63, 63]]) {
    const v = at(r, x, y);
    assert.deepEqual(v, [v[0], v[0], v[0]]);
    assert.ok(Math.abs(v[0] - (1000 + x * 10 + y) / 65535) < 1e-6, `${x}, ${y}: ${v[0]}`);
  }
});

test("the camera's crop is the default area, and the masked rest stays available", async () => {
  const r = await decode({ crop: [8, 4, 40, 30] });
  assert.deepEqual([r.width, r.height], [40, 30]);
  assert.equal(r.raw.areas[0].label, 'Camera crop');
  assert.deepEqual([r.raw.areas[0].x, r.raw.areas[0].y], [8, 4]);
  const full = await decode({ crop: [8, 4, 40, 30] }, 'wb', { crop: 'full' });
  assert.deepEqual([full.width, full.height], [64, 64]);
});

test('mirrored orientations are applied', async () => {
  // TIFF number: where the bright top-left corner goes.
  const corners = { 1: [2, 2], 2: [61, 2], 3: [61, 61], 4: [2, 61], 5: [2, 2], 6: [61, 2], 7: [61, 61], 8: [2, 61] };
  for (const [orientation, [x, y]] of Object.entries(corners)) {
    const r = await decode({ orientation: Number(orientation), pixel: (px, py) => (px < 8 && py < 8 ? 9000 : 1000) });
    assert.ok(at(r, x, y)[1] > 0.1, `orientation ${orientation}`);
    assert.ok(at(r, 63 - x, 63 - y)[1] < 0.05, `orientation ${orientation}, opposite corner`);
  }
  // Orientations 2 and 5 keep different edges at the top.
  const wide = (o) => decode({ orientation: o, pixel: (px, py) => (py < 8 ? 9000 : 1000) });
  assert.ok(at(await wide(2), 32, 2)[1] > 0.1);
  assert.ok(at(await wide(5), 2, 32)[1] > 0.1);
});

test('four filter colors are turned into neutral Rec.709 by LibRaw', async () => {
  const neutral = [0.5, 1, 0.8, 0.9];
  const cell = [0, 1, 3, 2]; // red, green / cyan, blue
  const r = await decode({ colors: cell, neutral, pixel: (x, y) => 20000 * neutral[cell[(y % 2) * 2 + (x % 2)]] }, '709');
  assert.deepEqual(r.raw.modes, ['709']);
  const [R, G, B] = at(r, 32, 32);
  assert.ok(R > 0 && Math.abs(R / G - 1) < 0.02 && Math.abs(B / G - 1) < 0.02, `${R}, ${G}, ${B}`);
});

test('noise is measured in a dark border, and not in one with light in it', async () => {
  // LibRaw's black level is 0 for both. Values are spread evenly from 0 to `top`.
  const border = (top) => (x, y) => (y < 48 ? (x * 37 + y * 101) % (top + 1) : 1000);
  const dark = await decode({ activeTop: 48, size: 96, pixel: border(8) });
  assert.ok(Math.abs(dark.raw.noise.sigma - 2.58) < 0.1, String(dark.raw.noise.sigma));
  const lit = await decode({ activeTop: 48, size: 96, pixel: border(200) });
  assert.equal(lit.raw.noise, null);
  assert.ok(lit.raw.notes.some((n) => n.includes('probably not dark')));
});
