import assert from 'node:assert/strict';
import test from 'node:test';
import { runnerImport } from 'vite';

const { areaCloud, chromaticity, fileGamut, FRAMES, GAMUTS, holds, insideLocus, LOCUS_XY, nearestIn, onScreen, rgbOfXy, screenGamut, screenMatrix, uvToXy, xyToUv } =
  (await runnerImport('./src/gamut.ts')).module;
const { displayMatrix, lumaWeights } = (await runnerImport('./src/exr-header.ts')).module;
const { rgbToScreen, SCREEN_Y } = (await runnerImport('./src/display.ts')).module;
const { areaStats } = (await runnerImport('./src/samples.ts')).module;

const near = (a, b, e = 1e-6) => a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) < e, `${a} is not ${b}`));
const D65 = [0.3127, 0.329];
const mix = (m, [r, g, b]) => [0, 3, 6].map((i) => m[i] * r + m[i + 1] * g + m[i + 2] * b);

test('primaries and white land on their published coordinates', () => {
  near(chromaticity([1, 1, 1], 'xy'), D65);
  // CIE 15: D65 is u′ 0.1978, v′ 0.4683.
  near(chromaticity([5, 5, 5], 'uv'), [0.1978, 0.4683], 1e-4);
  const published = [[0.64, 0.33, 0.3, 0.6, 0.15, 0.06], [0.68, 0.32, 0.265, 0.69, 0.15, 0.06], [0.708, 0.292, 0.17, 0.797, 0.131, 0.046]];
  GAMUTS.forEach((g, i) => near(g.primaries.flatMap((p) => chromaticity(p, 'xy')), published[i]));
  near(uvToXy(xyToUv([0.2, 0.7])), [0.2, 0.7]);
  near(chromaticity(rgbOfXy([0.2, 0.7]), 'uv'), xyToUv([0.2, 0.7]));
});

test('colors without a chromaticity have no place', () => {
  for (const rgb of [[0, 0, 0], [NaN, 1, 1], [Infinity, 1, 1], [-1, -1, -1]]) assert.equal(chromaticity(rgb, 'uv'), null);
});

test('the gamuts that hold a color', () => {
  const held = (rgb) => GAMUTS.filter((g) => holds(g, rgb)).map((g) => g.id);
  assert.deepEqual(held([1, 0, 0]), ['709', 'p3', '2020']);
  assert.deepEqual(held(rgbOfXy([0.27, 0.67])), ['p3', '2020']);
  assert.deepEqual(held(rgbOfXy([0.18, 0.77])), ['2020']);
  assert.deepEqual(held(rgbOfXy([0.08, 0.8])), []);
  // A gamut holds its own primaries, despite rounding.
  for (const g of GAMUTS) for (const p of g.primaries) assert.ok(holds(g, p));
});

test('real colors are inside the locus', () => {
  assert.equal(LOCUS_XY.length, 65);
  assert.ok(insideLocus(xyToUv(D65)));
  assert.ok(insideLocus(xyToUv([0.08, 0.8])));
  assert.ok(!insideLocus(xyToUv([0.01, 0.8])));
  // Below the line of purples.
  assert.ok(!insideLocus(xyToUv([0.4, 0.05])));
  for (const [d, [l, r, b, t]] of Object.entries(FRAMES)) {
    for (const p of LOCUS_XY.map((xy) => (d === 'uv' ? xyToUv(xy) : xy))) assert.ok(p[0] > l && p[0] < r && p[1] > b && p[1] < t);
  }
});

test('distance to a gamut', () => {
  const red = chromaticity([1, 0, 0], 'uv');
  const beyond = nearestIn(GAMUTS[0], [red[0] + 0.05, red[1]]);
  near([beyond.distance, ...beyond.at], [0.05, ...red], 2e-3);
  assert.ok(nearestIn(GAMUTS[0], chromaticity([1, 0.5, 0], 'uv')).distance < 1e-9);
});

test('colors converted for a P3 canvas', () => {
  const P3 = [0.68, 0.32, 0.265, 0.69, 0.15, 0.06, ...D65], f32 = (c) => [...Float32Array.from(c)];
  const from709 = screenMatrix(null, 'p3');
  near(from709, [0.8225, 0.1775, 0, 0.0332, 0.9668, 0, 0.0171, 0.0724, 0.9105], 1e-4);
  near(mix(from709, [1, 1, 1]), [1, 1, 1]);
  // Every Rec.709 color fits: rounding leaves no channel below 0, for its blue (P3's too) either.
  assert.ok(from709.every((v) => v >= 0));
  // P3 files go to a P3 canvas as they are, with the float32 chromaticities a header has too.
  for (const c of [P3, f32(P3)]) assert.equal(screenMatrix(displayMatrix(c), 'p3'), null);
  // An sRGB canvas gets what it always got.
  const m = displayMatrix(P3);
  assert.equal(screenMatrix(m, 'srgb'), m);
  assert.equal(screenMatrix(null, 'srgb'), null);
  // Rec.2020 green is outside both, and P3 green only outside Rec.709.
  assert.ok(Math.min(...mix(screenMatrix(displayMatrix([0.708, 0.292, 0.17, 0.797, 0.131, 0.046, ...D65]), 'p3'), [0, 1, 0])) < 0);
  assert.ok(!holds(screenGamut('srgb'), mix(m, [0, 1, 0])) && holds(screenGamut('p3'), mix(m, [0, 1, 0])));
  for (const [space, c] of [['srgb', undefined], ['p3', P3]]) near(SCREEN_Y[space], lumaWeights(c), 1e-4);
});

test('the same color gets other code values on a P3 canvas', () => {
  // CSS Color 4: sRGB red is color(display-p3 0.9175 0.2003 0.1386).
  near(onScreen([1, 0, 0], 'p3'), [0.9175, 0.2003, 0.1386], 1e-3);
  assert.deepEqual(onScreen([1, 0.55, 0], 'srgb'), [1, 0.55, 0]);
  const p = { mode: 'linear', lo: 0.01, hi: 1, minPos: 0.01, transfer: 'srgb', blackPoint: false, logOf: 'channel' };
  assert.deepEqual(rgbToScreen([1, 0, 0], 0.2126, { ...p, space: 'srgb' }), [255, 0, 0]);
  assert.deepEqual(rgbToScreen(mix(screenMatrix(null, 'p3'), [1, 0, 0]), 0.2126, { ...p, space: 'p3' }), [234, 51, 35]);
});

test('an area is measured in the RGB of the canvas', () => {
  const img = { data: Float32Array.from([1, 0, 0, 1, 0, 1, 0, 1]), width: 2, height: 1, lumaWeights: lumaWeights(), displayMatrix: null };
  const r = { x0: 0, y0: 0, x1: 1, y1: 0 }, m = screenMatrix(null, 'p3');
  assert.equal(areaStats(img, r).screen, undefined);
  const { R, screen } = areaStats(img, r, m);
  assert.equal(R.mean, 0.5);
  near(screen.map((c) => c.mean), mix(m, [0.5, 0.5, 0]));
  near(screen.map((c) => c.max), [m[0], m[4], m[7]]);
});

test("the file's gamut", () => {
  assert.equal(fileGamut(displayMatrix([0.708, 0.292, 0.17, 0.797, 0.131, 0.046, ...D65])).id, '2020');
  assert.equal(fileGamut(displayMatrix([0.68, 0.32, 0.265, 0.69, 0.15, 0.06, ...D65])).id, 'p3');
  // ACES AP1, white near D60: its primaries move with the adaptation, and its white becomes D65.
  const m = displayMatrix([0.713, 0.293, 0.165, 0.83, 0.128, 0.044, 0.32168, 0.33767]);
  const ap1 = fileGamut(m);
  assert.equal(ap1.id, 'file');
  near(chromaticity(mix(m, [1, 1, 1]), 'xy'), D65, 1e-5);
  assert.ok(holds(ap1, mix(m, [0, 1, 0])) && !holds(GAMUTS[2], mix(m, [0, 1, 0])));
});

test('an area is counted per gamut and per cell', () => {
  const chroma = [0.708, 0.292, 0.17, 0.797, 0.131, 0.046, ...D65];
  // Rec.2020 pixels: white twice, its green, NaN, black, and a white too dark to trust.
  const px = [[1, 1, 1], [1, 1, 1], [0, 1, 0], [NaN, 0, 0], [0, 0, 0], [1 / 160, 1 / 160, 1 / 160]];
  const img = { data: Float32Array.from(px.flatMap((p) => [...p, 1])), width: 6, height: 1, lumaWeights: lumaWeights(chroma), displayMatrix: displayMatrix(chroma) };
  for (const d of ['uv', 'xy']) {
    const c = areaCloud(img, { x0: 0, y0: 0, x1: 5, y1: 0 }, d, 1);
    assert.deepEqual([c.total, c.colored, c.off, c.outside], [6, 4, 0, [1, 1, 0]]);
    for (const space of ['srgb', 'p3']) assert.equal(c.outsideCells[space].reduce((sum, v) => sum + v), 1);
    const [l, r, b] = FRAMES[d], scale = c.cols / (r - l);
    // With the cells next to it: D65 is right on an edge in xy, where rounding picks the side.
    const at = ([x, y]) => [-1, 0, 1].flatMap((j) => [-1, 0, 1].map((i) => c.cells[(Math.floor((y - b) * scale) + j) * c.cols + Math.floor((x - l) * scale) + i])).reduce((a, v) => a + v);
    near([at(chromaticity([1, 1, 1], d)), at(chromaticity(GAMUTS[2].primaries[1], d))], [2.1, 1], 1e-4);
  }
});

test('a cell on a primary uses the gamut of each pixel, even when its center lies outside', () => {
  const img = { data: Float32Array.of(1, 0, 0, 1, 1, -0.00001, 0, 1), width: 2, height: 1, lumaWeights: [0.2126, 0.7152, 0.0722] };
  for (const d of ['uv', 'xy']) {
    const c = areaCloud(img, { x0: 0, y0: 0, x1: 1, y1: 0 }, d, 1);
    const cell = c.cells.indexOf(2);
    assert.ok(cell >= 0, 'both reds fall in the same cell');
    assert.deepEqual(c.outside, [1, 0, 0]);
    assert.equal(c.outsideCells.srgb[cell], 1);
    assert.equal(c.outsideCells.p3, undefined);
  }
});
