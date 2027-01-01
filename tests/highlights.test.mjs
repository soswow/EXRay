import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test, { after, before } from 'node:test';
import { createServer } from 'vite';
import { dng } from './dng.mjs';

// Clipped highlights: finding them, and what is drawn in their place.
const wasm = readFileSync(createRequire(import.meta.url).resolve('@colorhythm/libraw-wasm/libraw.wasm'));
const realFetch = globalThis.fetch;
let server, decodeRaw, decodeFile, hl, id = 0;

before(async () => {
  server = await createServer({
    logLevel: 'error',
    server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  globalThis.fetch = async () => new Response(wasm);
  ({ decodeRaw } = await server.ssrLoadModule('./src/raw-decode.ts'));
  hl = await server.ssrLoadModule('./src/highlights.ts');
  // The worker, which adds the histograms.
  let reply;
  globalThis.self = { postMessage(message) { reply = message; } };
  await server.ssrLoadModule('./src/decode.worker.ts');
  decodeFile = async (buffer, layer, rawOptions) => {
    await self.onmessage({ data: { type: 'decode', id: 1, fileId: ++id, buffer, name: 'x.dng', part: 0, layer, rawOptions, maxTextureSize: 4096 } });
    assert.equal(reply.type, 'result', reply.message);
    return reply.image;
  };
});
after(async () => {
  globalThis.fetch = realFetch;
  delete globalThis.self;
  await server.close();
});

const near = (a, b, tol, what) => assert.ok(Math.abs(a - b) <= tol * Math.abs(b), `${what ?? ''} ${a}, expected ${b}`);

test('packed colors are good to 1 in 500 of the largest channel', () => {
  for (const rgb of [[1, 1, 1], [1.678, 1.465, 1.254], [0.001, 0.5, 7.99], [511.4, 0, 3], [2 ** -12, 0, 0], [0.99951, 1, 0.2]]) {
    const got = hl.unpackRgb(hl.packRgb(...rgb)), tol = Math.max(...rgb) / 500;
    got.forEach((v, c) => assert.ok(Math.abs(v - rgb[c]) <= tol, `${rgb} → ${got}`));
  }
  assert.equal(hl.packRgb(0, 0, 0), 0);
  assert.equal(hl.packRgb(-1, 0, 0), 0);
});

test('the clip level is the pile at the end of the counts, wherever it is', () => {
  const counts = (end, pile, upTo = end) => {
    const h = new Uint32Array(65536);
    for (let v = 200; v <= upTo; v++) h[v] = 20;
    h[end] += pile;
    return h;
  };
  // Below, at and above the white level in use.
  for (const end of [15300, 16383, 16900]) {
    const l = hl.clipLevel(counts(end, 100000), 512, 16383);
    assert.ok(l.pile && l.dn <= end && l.dn >= end - 170, `${end}: ${JSON.stringify(l)}`);
  }
  assert.equal(hl.clipLevel(counts(9000, 0), 512, 16383), null, 'nothing near the white level');
  assert.equal(hl.clipLevel(counts(9000, 100000), 512, 16383), null, 'a bright flat area far below it');
  // A few at the white level, too few for a pile.
  const few = counts(16383, 5, 12000);
  assert.deepEqual(hl.clipLevel(few, 512, 16383), { dn: Math.ceil(16383 - 0.005 * (16383 - 512)), pile: false });
  // Counts that run on far above the white level: the level is too low, and nothing clips.
  assert.equal(hl.clipLevel(counts(16000, 0), 512, 12000), null);
});

// A gray wall, brighter to the right. Green clips at x = 32 and would go on to twice the limit. CAM is
// what the sensor sees of gray, so the as-shot gains are its inverse. The matrix agrees with it: where it
// doesn't, the white balance counts as unusual and daylight is taken for gray.
const LIMIT = 65535, CAM = [0.6, 1, 0.5];
const MATRIX = [0.6, 0, 0, 0, 1, 0, 0, 0, 0.5].map((v) => v * 10000);
const wall = (x) => (LIMIT * 2 * (x + 0.5)) / 64;
const site = (x, y) => (y % 2 === 0 ? (x % 2 === 0 ? 0 : 1) : x % 2 === 0 ? 1 : 2);
const photo = (k = CAM) => dng({ neutral: CAM, matrix: MATRIX, pixel: (x, y) => Math.min(LIMIT, Math.round(wall(x) * k[site(x, y)])) });
const open = (mode, options, k) => decodeRaw(photo(k), ++id, mode, options);
const drawn = (r, x, y = 30) => {
  const p = r.raw.clipped.plane[(r.height - 1 - y) * r.width + x];
  return p ? hl.unpackRgb(p) : null;
};

test('a clipped channel is estimated from the others, and the recorded values stay', async () => {
  const r = await open('wb'), c = r.raw.clipped;
  assert.equal(r.raw.options.highlights, 'rebuilt');
  assert.equal(c.matrix, null);
  assert.equal(drawn(r, 20), null, 'not clipped');
  // Only green is clipped at 40 and 45, red too at 60.
  for (const x of [40, 45, 60]) for (const v of drawn(r, x)) near(v, wall(x) / LIMIT, 0.01, `at ${x}`);
  assert.ok(c.pixels[0] > 0 && c.pixels[1] > 0 && c.pixels[2] === 0, `${c.pixels}`);
  // Red isn't clipped there, and is drawn as recorded.
  const i = ((r.height - 1 - 30) * r.width + 40) * 4;
  near(drawn(r, 40)[0], r.data[i], 0.004, 'red');
  near(r.data[i + 1], 1, 0.001, 'the recorded green');
  const plain = await open('wb', { highlights: 'recorded' });
  assert.equal(plain.raw.clipped.plane, null);
  assert.equal(plain.raw.clipped.photosites, c.photosites);
  assert.deepEqual(plain.data, r.data);
  assert.deepEqual(plain.photositeHistograms.G.stats, r.photositeHistograms.G.stats);
});

test('white cuts all channels where the first one clips', async () => {
  const r = await open('wb', { highlights: 'white' }, [0.9, 1, 0.95]), c = r.raw.clipped;
  near(c.limit, Math.min(...r.raw.clip.map((k) => k.value)), 0.02, 'limit');
  for (const v of drawn(r, 60)) near(v, c.limit, 0.004);
});

test('there is nothing to rebuild in camera RGB, and where nothing clips', async () => {
  assert.equal((await open('cam')).raw.clipped, null);
  assert.equal((await decodeRaw(dng({ pixel: () => 20000 }), ++id, 'wb')).raw.clipped, null);
});

test('the chosen white balance scales the estimate like a recorded value', async () => {
  // Estimates are made from ratios, so gains on the input come out as the same gains on the output.
  const W = 64, H = 64, v = (x, k) => Math.min(k === 1 ? 1 : 9, (2 * (x + 0.5) * CAM[k]) / 64);
  const make = (gr, gb) => {
    const data = new Float32Array(W * H * 4), mask = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const p = y * W + x;
      data.set([v(x, 0) * gr, v(x, 1), v(x, 2) * gb, 1], p * 4);
      if (v(x, 1) >= 1) mask[p] = 2;
    }
    return hl.rebuildHighlights(data, mask, W, H, [2 / gr, 1.5 / gb], [gr, 1, gb]).plane;
  };
  const a = make(1, 1), b = make(2.4, 0.7), p = 30 * W + 50;
  const [r1, g1, b1] = hl.unpackRgb(a[p]), [r2, g2, b2] = hl.unpackRgb(b[p]);
  near(g2, g1, 0.01);
  near(r2, r1 * 2.4, 0.01);
  near(b2, b1 * 0.7, 0.01);
});

test('a clipped sky above trees does not turn pink', () => {
  // Blue sky, brighter toward the horizon, where only red isn't clipped. The nearest unclipped pixels are warm trees.
  const W = 64, H = 128, data = new Float32Array(W * H * 4), mask = new Uint8Array(W * H), clip = [2, 1, 1.3];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const p = y * W + x, v = 1 + y / 100;
    const rgb = y < 32 ? [0.5, 0.4, 0.2] : [0.8 * v, 1.05 * v, 1.35 * v];
    rgb.forEach((c, k) => {
      data[p * 4 + k] = Math.min(c, clip[k]);
      if (c >= clip[k]) mask[p] |= 1 << k;
    });
  }
  const { plane } = hl.rebuildHighlights(data, mask, W, H, [1, 1], clip);
  for (const y of [34, 60, 100, 120]) {
    const p = y * W + 30, [r, g, b] = hl.unpackRgb(plane[p]);
    assert.equal(mask[p], 6, 'green and blue are clipped');
    assert.ok(g >= 0.95 * Math.sqrt(r * b), `row ${y}: ${[r, g, b]}`);
  }
});

test('fully clipped areas take half of the color around them, without an edge', () => {
  // An orange lamp that gets brighter to the right: blue clips last, where all three are at their limits.
  const W = 128, H = 32, lamp = [1.5, 1, 0.6], clip = [2, 1, 1.3], data = new Float32Array(W * H * 4), mask = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const p = y * W + x;
    lamp.forEach((k, c) => {
      const v = (k * 3 * (x + 0.5)) / W;
      data[p * 4 + c] = Math.min(v, clip[c]);
      if (v >= clip[c]) mask[p] |= 1 << c;
    });
  }
  const { plane } = hl.rebuildHighlights(data, mask, W, H, [1, 1], clip), at = (x) => hl.unpackRgb(plane[16 * W + x]);
  const first = mask.subarray(16 * W, 17 * W).indexOf(7), strength = ([r, , b]) => Math.log(r / b) / Math.log(1.5 / 0.6);
  assert.ok(first > 64 && first < 120);
  // Slightly under half, as a little neutral goes into the color of so few pixels.
  near(strength(at(124)), 0.5, 0.08, 'color kept');
  assert.ok(strength(at(mask.subarray(16 * W, 17 * W).indexOf(3))) > 0.7, 'more of it while blue is far from its limit');
  for (let x = first - 3; x < first + 3; x++) at(x).forEach((v, c) => near(v, at(x + 1)[c], 0.04, `step at ${x}, channel ${c}`));
});

test('a clipped sky takes its color from the sky above it, not from the trees below', () => {
  // The sky gets brighter toward the trees: first blue clips, then green too. The trees are much closer to most of it.
  const W = 128, H = 512, clip = [2, 1, 1.3], sky = [0.7, 1, 1.4], tree = [0.5, 0.4, 0.2];
  const data = new Float32Array(W * H * 4), mask = new Uint8Array(W * H);
  const light = (y) => 0.8 + (0.6 * y) / 400;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const p = y * W + x;
    (y < 400 ? sky.map((c) => c * light(y)) : tree.map((c) => c * (1 + ((x * 7 + y * 3) % 5) / 2))).forEach((c, k) => {
      data[p * 4 + k] = Math.min(c, clip[k]);
      if (c >= clip[k]) mask[p] |= 1 << k;
    });
  }
  const { plane } = hl.rebuildHighlights(data, mask, W, H, [1, 1], clip);
  for (const y of [200, 300, 360, 390]) {
    const p = y * W + 60, [r, g, b] = hl.unpackRgb(plane[p]);
    assert.equal(mask[p], 6, 'green and blue are clipped');
    // Somewhat paler than the sky really is, as red gets closer to its limit.
    assert.ok(r / g < 0.85 && b / g > 1.15, `row ${y}: R/G ${r / g}, B/G ${b / g}`);
  }
});

test('an unusual white balance in the file does not color the estimates', async () => {
  // The same wall, in a file that says gains of 1, 1, 1 (UniWB). Daylight is then taken for gray.
  const pixel = (x, y) => Math.min(LIMIT, Math.round(wall(x) * CAM[site(x, y)]));
  const r = await decodeRaw(dng({ neutral: [1, 1, 1], matrix: MATRIX, pixel }), ++id, 'wb');
  const [red, green, blue] = drawn(r, 45);
  near(green, wall(45) / LIMIT, 0.05, 'green');
  near(red / green, CAM[0], 0.05);
  near(blue / green, CAM[2], 0.05);
});

test('the histogram counts what is drawn, and the recorded values separately', async () => {
  const count = (h) => h.bins.reduce((a, b) => a + b, 0) + h.stats.neg + h.stats.zero;
  for (const mode of ['wb', '709']) {
    const plain = await decodeFile(photo(), mode, { highlights: 'recorded' });
    assert.equal(plain.recorded, undefined);
    for (const highlights of ['rebuilt', 'white']) {
      const img = await decodeFile(photo(), mode, { highlights }), { plane, matrix: m, max } = img.raw.clipped;
      // Photosites are never rebuilt, so only Y has two sets in camera RGB.
      assert.deepEqual(Object.keys(img.recorded).sort(), mode === 'wb' ? ['L'] : ['B', 'G', 'L', 'R']);
      if (mode === 'wb') assert.deepEqual(img.histograms.G, plain.histograms.G);
      for (const k of Object.keys(img.recorded)) {
        assert.deepEqual(img.recorded[k].stats, plain.histograms[k].stats, `${mode} ${highlights} ${k}`);
        assert.deepEqual(img.recorded[k].bins, plain.histograms[k].bins);
        assert.equal(count(img.histograms[k]), img.width * img.height);
      }
      const peak = [0, 0, 0, 0];
      for (let p = 0; p < plane.length; p++) {
        let v = plane[p] ? hl.unpackRgb(plane[p]) : [...img.data.subarray(p * 4, p * 4 + 3)];
        if (plane[p] && m) v = [0, 3, 6].map((i) => m[i] * v[0] + m[i + 1] * v[1] + m[i + 2] * v[2]);
        [...v, v.reduce((y, c, i) => y + c * img.lumaWeights[i], 0)].forEach((c, i) => (peak[i] = Math.max(peak[i], c)));
      }
      near(img.histograms.L.stats.maxPos, peak[3], 1e-6, 'Y');
      if (mode === '709') ['R', 'G', 'B'].forEach((k, i) => near(img.histograms[k].stats.maxPos, peak[i], 1e-6, k));
      // Full ends at the largest value drawn.
      if (mode === '709' && highlights === 'rebuilt') near(Math.max(...Object.values(img.histograms).map((h) => h.stats.maxPos)), max, 1e-6, 'max');
    }
  }
});

test('the color of an area and its place on the gamut diagram are those drawn', async () => {
  const { areaStats } = await server.ssrLoadModule('./src/samples.ts'), { areaCloud } = await server.ssrLoadModule('./src/gamut.ts');
  const gray = (v) => Math.max(...v) / Math.min(...v);
  const rebuilt = await open('709'), plain = await open('709', { highlights: 'recorded' });
  // Only green is clipped here: recorded, a gray wall comes out pink.
  const clipped = { x0: 42, x1: 46, y0: 20, y1: 24 }, dark = { x0: 4, x1: 8, y0: 20, y1: 24 };
  const own = [1, 0, 0, 0, 1, 0, 0, 0, 1], s = areaStats(rebuilt, clipped, own), r = areaStats(plain, clipped, own);
  const means = (list) => list.map((v) => v.mean);
  assert.equal(s.replaced, 25);
  assert.ok(gray(means([s.R, s.G, s.B])) > 1.2, 'the recorded values stay');
  assert.deepEqual([s.R, s.G, s.B, s.L, s.dn], [r.R, r.G, r.B, r.L, r.dn]);
  assert.ok(gray(means(s.drawn.slice(0, 3))) < 1.03, `drawn ${means(s.drawn)}`);
  near(s.drawn[3].mean, wall(44) / LIMIT, 0.02, 'luminance');
  s.screen.forEach((v, c) => near(v.mean, s.drawn[c].mean, 1e-6, 'on screen'));
  assert.deepEqual(means(r.screen), means([r.R, r.G, r.B]));
  for (const a of [areaStats(rebuilt, dark), r]) assert.deepEqual([a.drawn, a.replaced], [undefined, undefined]);
  // The cloud moves from the recorded pink to gray.
  const center = (c) => {
    let x = 0, y = 0, n = 0;
    c.cells.forEach((v, i) => ((x += v * (i % c.cols)), (y += v * Math.floor(i / c.cols)), (n += v)));
    return [x / n, y / n];
  };
  const [white, a, b] = [[rebuilt, dark], [rebuilt, clipped], [plain, clipped]].map(([img, rect]) => center(areaCloud(img, rect, 'uv', 1)));
  const from = (p) => Math.hypot(p[0] - white[0], p[1] - white[1]);
  assert.ok(from(a) < 0.3 * from(b), `${from(a)} and ${from(b)} cells from gray`);
});

test('a converted color whose terms cancel is 0, not a rounding rest', () => {
  assert.notEqual(0.1 + 0.2 - 0.3, 0);
  assert.deepEqual(hl.convertDrawn([0.1, 0.2, -0.3, 1, 0, 0, 0, 0, 1], [1, 1, 1]), [0, 1, 1]);
});

// A blurred disc on black, with an orange lamp further away. Its color is the same everywhere in it.
for (const [name, color, limits] of [
  ['green', [0.23, 1, 0.47], [0.32, 0.6]],
  ['red', [1, 0.08, 0.02], [0.12, 0.05]],
  ['blue', [0.05, 0.15, 1], [0.1, 0.22]],
]) {
  test(`a ${name} lamp keeps its color through the clipped middle, without steps`, () => {
    const W = 256, H = 128, clip = [2.16, 1, 2.01], data = new Float32Array(W * H * 4), mask = new Uint8Array(W * H);
    const main = color.indexOf(1), others = [0, 1, 2].filter((c) => c !== main);
    const truth = (x, y) => {
      const g = 12 / (1 + Math.exp((Math.hypot(x - 64, y - 64) - 34) / 3)), o = 0.9 / (1 + Math.exp((Math.hypot(x - 200, y - 64) - 20) / 3));
      return color.map((c, k) => c * g + [1, 0.5, 0.1][k] * o + 0.002);
    };
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      truth(x, y).forEach((v, c) => {
        data[(y * W + x) * 4 + c] = Math.min(v, clip[c]);
        if (v >= clip[c]) mask[y * W + x] |= 1 << c;
      });
    }
    const { plane } = hl.rebuildHighlights(data, mask, W, H, [1, 1], clip);
    const at = (x) => (plane[64 * W + x] ? hl.unpackRgb(plane[64 * W + x]) : [...data.subarray((64 * W + x) * 4, (64 * W + x) * 4 + 3)]);
    assert.ok(mask[64 * W + 64] & (1 << main));
    let last = at(20);
    for (let x = 21; x <= 64; x++) {
      const v = at(x)[main], was = last[main];
      assert.ok(v >= was * 0.97, `falls at ${x}: ${was} to ${v}`);
      // No step is clearly larger than that of the real light.
      assert.ok(v / was < (truth(x, 64)[main] / truth(x - 1, 64)[main]) * 1.1, `jumps at ${x}: ${was} to ${v}`);
      last = at(x);
    }
    others.forEach((c, k) => assert.ok(last[c] / last[main] < limits[k], `middle ${last}`));
  });
}

test('the color of a red lamp gets stronger toward the clipped middle, as in its rim', () => {
  // Weak white light on everything, so the rim is less red than the middle, and the more so the darker it is.
  const W = 128, H = 128, clip = [2.16, 1, 2.01], data = new Float32Array(W * H * 4), mask = new Uint8Array(W * H);
  const truth = (x, y) => {
    const g = 8 / (1 + Math.exp((Math.hypot(x - 64, y - 64) - 34) / 4));
    return [g, 0.06 * g, 0.012 * g].map((v) => v + 0.03);
  };
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    truth(x, y).forEach((v, c) => {
      data[(y * W + x) * 4 + c] = Math.min(v, clip[c]);
      if (v >= clip[c]) mask[y * W + x] |= 1 << c;
    });
  }
  const { plane } = hl.rebuildHighlights(data, mask, W, H, [1, 1], clip), p = 64 * W + 64, [r] = hl.unpackRgb(plane[p]);
  assert.equal(mask[p], 1);
  // With only the color of the rim it would be 0.17 stops too dark.
  assert.ok(Math.abs(Math.log2(r / truth(64, 64)[0])) < 0.1, `red ${r} instead of ${truth(64, 64)[0]}`);
});
