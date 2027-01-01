import assert from 'node:assert/strict';
import test from 'node:test';
import { runnerImport } from 'vite';

const { encode, HDR_MAX, lightAt, lightOf, rgbToCode, rgbToScreen, srgbDecode, TRANSFERS, valueToDisplay } = (await runnerImport('./src/display.ts')).module;
const { BINS_PER_STOP, EV_ORIGIN, hdrHigh, NUM_BINS } = (await runnerImport('./src/histogram.ts')).module;
const { screenMatrix } = (await runnerImport('./src/gamut.ts')).module;

const near = (a, b, e = 1e-9) => assert.ok(Math.abs(a - b) <= e * Math.max(1, Math.abs(b)), `${a} is not ${b}`);
const params = (more = {}) => ({
  mode: 'linear', channel: 'rgb', lo: 0.5, hi: 4, minPos: 0.001, colormap: 'turbo', transfer: 'srgb', blackPoint: false,
  logOf: 'channel', bands: false, clip: true, isolate: false, space: 'srgb', hdr: true, ...more,
});
const light = (v, p) => lightOf(valueToDisplay(v, p).level);

/** The extended sRGB curve as CSS Color 4 gives it (gam_sRGB), written out independently. */
const css = (x) => (Math.abs(x) > 0.0031308 ? Math.sign(x) * (1.055 * Math.abs(x) ** (1 / 2.4) - 0.055) : 12.92 * x);

test('HDR, no black point: the window high is SDR white, and each doubling is one stop more', () => {
  const p = params();
  near(valueToDisplay(4, p).level, 1);
  for (const [v, white] of [[0, 0], [1, 0.25], [2, 0.5], [8, 2], [16, 4], [400, 100]]) {
    near(light(v, p), white);
    near(valueToDisplay(v, p).level, css(white));
  }
});

test('HDR with a black point: the window low is black, the high SDR white', () => {
  const p = params({ blackPoint: true });
  near(valueToDisplay(0.5, p).level, 0);
  near(valueToDisplay(4, p).level, 1);
  near(light(2.25, p), 0.5);
  near(light(7.5, p), 2);
  // Below the window low, and below 0, there is only black.
  assert.equal(valueToDisplay(0.2, p).level, 0);
  assert.equal(valueToDisplay(-3, p).level, 0);
  // A low below 0 is black too.
  near(light(0, params({ blackPoint: true, lo: -4 })), 0.5);
  near(light(12, params({ blackPoint: true, lo: -4 })), 2);
});

test('HDR changes nothing up to the window high', () => {
  for (const blackPoint of [false, true]) for (const { id: transfer } of TRANSFERS) for (const v of [-1, 0, 0.01, 0.5, 1, 3.999, 4]) {
    const on = params({ blackPoint, transfer }), off = { ...on, hdr: false };
    assert.deepEqual(valueToDisplay(v, on), valueToDisplay(v, off));
  }
});

test('above the window high, SDR clips and HDR does not; over is marked unless hidden', () => {
  const sdr = valueToDisplay(9, params({ hdr: false }));
  assert.equal(sdr.mark, 'over');
  near(sdr.level, 1);
  for (const hdr of [false, true]) {
    const marked = valueToDisplay(9, params({ hdr })), hidden = valueToDisplay(9, params({ hdr, hideOver: true }));
    assert.equal(marked.mark, 'over');
    assert.equal(hidden.mark, null);
    assert.equal(hidden.level > 1, hdr);
    // The choice is only about the mark.
    assert.equal(marked.level, hidden.level);
    // The other marks stay.
    assert.equal(valueToDisplay(0.1, params({ hdr, hideOver: true })).mark, 'under');
    assert.equal(valueToDisplay(-0.1, params({ hdr, hideOver: true })).mark, 'negative');
  }
});

test('code values stay within half floats', () => {
  assert.equal(valueToDisplay(1e30, params({ transfer: 'none' })).level, HDR_MAX);
  assert.ok(valueToDisplay(3e38, params({ hi: 1e-3 })).level <= HDR_MAX);
});

test('the other encodings go on with their own formula', () => {
  near(encode(2, 'g22'), 2 ** (1 / 2.2));
  near(encode(2, 'bt1886'), 2 ** (1 / 2.4));
  near(encode(2, 'none'), 2);
  for (const { id } of TRANSFERS) near(lightAt(1, id), 1);
  // The numbers in the menu and in docs/app/display.md.
  assert.deepEqual(TRANSFERS.map(({ id }) => lightAt(2, id).toFixed(2)), ['2.00', '1.94', '2.06', '4.95']);
});

for (const space of ['srgb', 'p3']) {
  test(`RGB in ${space}: each channel goes above white on its own, negatives are black`, () => {
    const p = params({ space });
    const code = rgbToCode([8, 4, -1], 4.6, p);
    near(lightOf(code[0]), 2);
    near(code[1], 1);
    near(code[2], 0);
    // 8-bit codes, and SDR, end at white.
    assert.deepEqual(rgbToScreen([8, 4, -1], 4.6, p), [255, 255, 0]);
    rgbToCode([8, 4, -1], 4.6, { ...p, hdr: false }).forEach((c, i) => near(c, [1, 1, 0][i]));
  });
}

test('the same highlight is the same light in sRGB and P3', () => {
  const Y = { srgb: [0.2126, 0.7152, 0.0722], p3: [0.229, 0.6917, 0.0793] };
  const rgb = [12, 6, 2], m = screenMatrix(null, 'p3');
  const p3 = [0, 3, 6].map((i) => m[i] * rgb[0] + m[i + 1] * rgb[1] + m[i + 2] * rgb[2]);
  const lum = (disp, space) => rgbToCode(disp, 1, params({ space })).reduce((s, c, i) => s + srgbDecode(c) * Y[space][i], 0);
  near(lum(rgb, 'srgb'), lum(p3, 'p3'), 1e-3);
  // A neutral stays neutral, at the same level.
  near([0, 1, 2].reduce((s, i) => s + m[i], 0), 1, 1e-5);
});

test('HDR never applies to log and false color', () => {
  for (const mode of ['log', 'false']) for (const v of [0.1, 2, 100]) assert.ok(valueToDisplay(v, params({ mode, hdr: false })).level <= 1);
});

test('HDR releases unusable devices and reports a failed frame only once', async (t) => {
  const { HdrOutput } = (await runnerImport('./src/hdr-output.ts')).module;
  let destroyed = 0;
  const device = {
    lost: new Promise(() => {}),
    destroy() { destroyed++; },
    queue: { copyExternalImageToTexture() { throw new Error('copy failed'); } },
  };
  const adapter = { limits: { maxTextureDimension2D: 8192 }, requestDevice: async () => device };
  const gpu = { requestAdapter: async () => adapter };
  const original = Object.getOwnPropertyDescriptor(navigator, 'gpu');
  Object.defineProperty(navigator, 'gpu', { configurable: true, value: gpu });
  globalThis.GPUTextureUsage = { RENDER_ATTACHMENT: 16, COPY_DST: 2, COPY_SRC: 1 };
  t.after(() => {
    if (original) Object.defineProperty(navigator, 'gpu', original);
    else delete navigator.gpu;
    delete globalThis.GPUTextureUsage;
  });
  const failures = [], report = (why) => failures.push(why);
  await assert.rejects(HdrOutput.open({ getContext: () => null }, report), /WebGPU canvas/);
  const context = { configure() {}, getCurrentTexture: () => ({}) };
  const canvas = { getContext: () => context };
  await assert.rejects(HdrOutput.open(canvas, report), /SDR white/);
  assert.equal(destroyed, 2);
  assert.deepEqual(failures, []);

  context.getConfiguration = () => ({ toneMapping: { mode: 'extended' } });
  const output = await HdrOutput.open(canvas, report);
  output.present({ canvas: { width: 8, height: 8 }, floatCanvas: true }, 'p3');
  device.onuncapturederror({ error: new Error('later device error') });
  assert.equal(destroyed, 3);
  assert.deepEqual(failures, ['copy failed']);
});

test('Auto with HDR: 99% of the picture is below SDR white, and the rest at most 3 stops above', () => {
  // Prefix sums of [stop, count] pairs, as the histogram has them.
  const high = (hi, ...counts) => {
    const cum = new Float64Array(NUM_BINS + 1), at = new Map(counts.map(([ev, n]) => [(ev - EV_ORIGIN) * BINS_PER_STOP, n]));
    for (let i = 0; i < NUM_BINS; i++) cum[i + 1] = cum[i] + (at.get(i) ?? 0);
    return hdrHigh(cum, { minPos: 2 ** counts[0][0], maxPos: 2 ** counts.at(-1)[0] }, hi);
  };
  near(high(4, [-6, 900], [0, 95], [2, 5]), 1); // lamps, 2 stops above the rest
  near(high(4, [-6, 900], [2, 100]), 4); // a large bright sky stays below white
  near(high(16, [-6, 995], [4, 5]), 2); // a tiny lamp in the dark: no more than 3 stops
  near(high(1, [-6, 900], [1, 100]), 1); // never above the window without HDR
});
