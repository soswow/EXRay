import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { createServer, runnerImport } from 'vite';
import { dng } from './dng.mjs';

const { matchCamera, rankLights, resolveFit } = (await runnerImport('./src/camera-fits.ts')).module;
const { LIGHTS } = (await runnerImport('./src/types.ts')).module;
const table = JSON.parse(readFileSync(new URL('../src/camera-fits.json', import.meta.url)));
const wasm = readFileSync(createRequire(import.meta.url).resolve('@colorhythm/libraw-wasm/libraw.wasm'));

const found = (...names) => {
  const m = matchCamera(names);
  return m && [`${m.camera.make} ${m.camera.model}`, m.alias];
};
const R6 = matchCamera([['Canon', 'EOS R6']]);
/** As-shot white balance of raw-samples/r6.cr3, a photo in daylight. */
const R6_WB = [2.0938, 1, 1.3799];
const near = (a, b, tolerance, what) => assert.ok(Math.abs(a - b) <= tolerance, `${what}: ${a}, expected ${b} ± ${tolerance}`);

test('cameras match by their exact names', () => {
  assert.deepEqual(found(['Canon', 'EOS R6']), ['Canon EOS R6', null]);
  assert.deepEqual(found(['NIKON', 'd200 ']), ['Nikon D200', null]);
  // Each contains the name of a covered camera, or is contained in one.
  for (const [make, model] of [
    ['Canon', 'EOS 7D'], ['Canon', 'EOS R6 V'], ['Canon', 'EOS 5D Mark'], ['Nikon', 'D3X'], ['Nikon', 'D70s'],
    ['Nikon', 'D5'], ['Sony', 'ILCE-7'], ['Sony', 'EOS R6'], ['', 'EOS R6'], ['Canon', ''],
  ]) assert.equal(found([make, model]), null, `${make} ${model}`);
});

test('aliases lead to the camera they stand for', () => {
  assert.deepEqual(found(['Canon', 'EOS 400D']), ['Canon Digital Rebel XTi', 'same model, alternative name']);
  assert.deepEqual(found(['Nikon Corporation', 'D800']), ['Nikon D800E', 'different model, same sensor']);
  for (const a of table.aliases.models) assert.deepEqual(found([a.make, a.model]), [a.to.join(' '), a.comment]);
  // A regional name the aliases don't have, with LibRaw's normalized name for the same camera.
  assert.equal(found(['Canon', 'EOS Kiss X5']), null);
  assert.deepEqual(found(['Canon', 'EOS Kiss X5'], ['Canon', 'EOS 600D']), ['Canon EOS 600D', null]);
});

test('the table is complete, and every matrix keeps gray gray', () => {
  assert.equal(table.cameras.length, 52);
  const lights = LIGHTS.map((l) => l.id).sort();
  for (const c of table.cameras) {
    assert.deepEqual(Object.keys(c.fits).sort(), lights);
    assert.ok(c.creator && c.date);
    for (const [light, f] of Object.entries(c.fits)) {
      const name = `${c.make} ${c.model}, ${light}`;
      assert.equal(f.matrix.length, 9, name);
      for (const i of [0, 3, 6]) near(f.matrix[i] + f.matrix[i + 1] + f.matrix[i + 2], 1, 1e-9, name);
      assert.ok(f.mean > 0 && f.mean < f.p95 && f.p95 < 10, name);
    }
  }
});

test('Auto takes the light whose predicted white balance is nearest the as-shot one', () => {
  for (const { id } of LIGHTS) {
    const [r, b] = R6.camera.fits[id].wb;
    assert.equal(rankLights(R6.camera, [r, 1, b])[0].light, id);
    assert.equal(rankLights(R6.camera, [2 * r, 2, 2 * b])[0].light, id, 'only ratios count');
  }
  const fit = resolveFit(R6, 'auto', R6_WB);
  assert.deepEqual([fit.light, fit.auto.light, fit.auto.why], ['D55', 'D55', null]);
  assert.ok(Math.hypot(...fit.auto.stops) < 0.1);
  assert.deepEqual(rankLights(R6.camera, R6_WB).slice(0, 2).map((l) => l.light), ['D55', 'D65']);
  // A picked light is used, and the guess stays known.
  const picked = resolveFit(R6, 'A', R6_WB);
  assert.deepEqual([picked.light, picked.auto.light], ['A', 'D55']);
  assert.deepEqual(picked.matrix, R6.camera.fits.A.matrix);
});

test('a picked light sets the white balance, unless the as-shot one is kept', () => {
  const balance = (match, ...args) => resolveFit(match, ...args).balance;
  assert.equal(balance(R6, 'auto', R6_WB), 'file');
  assert.equal(balance(R6, 'D55', R6_WB), 'light', 'also the light Auto came to');
  assert.equal(balance(R6, 'A', R6_WB, true), 'file');
  // Nothing to keep, and nothing to set.
  assert.equal(balance(R6, 'A', null, true), 'light');
  assert.equal(balance(R6, 'auto', null), 'file');
  assert.equal(balance(matchCamera([['Nikon', 'D5100']]), 'A', R6_WB), 'file');
  assert.deepEqual(resolveFit(R6, 'A', R6_WB.map((v) => 2 * v)).asShot, [R6_WB[0], R6_WB[2]]);
});

test('without something to guess from, Auto is D65 and says why', () => {
  assert.deepEqual(resolveFit(R6, 'auto', null).auto, { light: 'D65', stops: null, why: 'no as-shot balance' });
  // Its file has every channel scaled to a peak of 1, so the ratios between them are lost.
  const d5100 = resolveFit(matchCamera([['Nikon', 'D5100']]), 'auto', R6_WB);
  assert.deepEqual([d5100.light, d5100.wb, d5100.auto.why], ['D65', null, 'lost ratios']);
});

/**
 * Figures of an independent trial for the Canon EOS R6. Two differ in the last digit: the 95th
 * percentile for 2856 K was 4.20, because the trial used Planck's law at 2856 K with today's
 * constants, and this table the CIE's definition of illuminant A.
 */
test('the Canon EOS R6 has the figures of the trial', () => {
  const { D50, D65, A, ISO7589 } = R6.camera.fits;
  const trial = [2.06, -1.322, 0.262, -0.173, 1.731, -0.558, 0.043, -0.636, 1.593];
  D65.matrix.forEach((v, i) => near(v, trial[i], 0.0006, `D65 matrix, value ${i}`));
  for (const [name, f, mean, p95] of [['D65', D65, 1.08, 2.44], ['D50', D50, 1.16, 2.75], ['A', A, 1.71, 4.2], ['ISO 7589', ISO7589, 1.59, 3.89]]) {
    near(f.mean, mean, 0.0051, `${name} mean`);
    near(f.p95, p95, 0.0101, `${name} 95th percentile`);
  }
});

test('a file is developed with the fitted matrix, or with LibRaw\'s when its camera is not covered', async (t) => {
  const server = await createServer({
    logLevel: 'error',
    server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  t.after(() => server.close());
  t.mock.method(globalThis, 'fetch', async () => new Response(wasm));
  let reply;
  globalThis.self = { postMessage(message) { reply = message; } };
  t.after(() => delete globalThis.self);
  await server.ssrLoadModule('./src/decode.worker.ts');
  let fileId = 0;
  const decode = async (file, layer, rawOptions) => {
    await self.onmessage({ data: { type: 'decode', id: 1, fileId: ++fileId, buffer: dng(file), name: 'x.dng', part: 0, layer, rawOptions, maxTextureSize: 4096 } });
    assert.equal(reply.type, 'result', reply.message);
    return reply.image;
  };
  // The matrix is the one LibRaw has for it.
  const r6 = { make: 'Canon', model: 'EOS R6', neutral: R6_WB.map((v) => 1 / v), matrix: [8293, -1611, -1132, -4759, 12711, 2275, -1013, 2415, 5509] };

  for (const [choice, light] of [[undefined, 'D55'], ['auto', 'D55'], ['A', 'A']]) {
    const img = await decode(r6, 'fit', choice && { light: choice });
    assert.deepEqual([img.layer, img.raw.mode, img.raw.fit.light, img.raw.options.light], ['fit', 'fit', light, choice ?? 'auto']);
    assert.deepEqual(img.lumaWeights, [0.2126, 0.7152, 0.0722]);
    // Every photosite is alike, so any pixel is the matrix times the balanced camera RGB.
    const v = img.raw.wb.map((gain) => (gain * 1000) / img.raw.ref.range), m = R6.camera.fits[light].matrix;
    for (let c = 0; c < 3; c++) near(img.data[c], m[c * 3] * v[0] + m[c * 3 + 1] * v[1] + m[c * 3 + 2] * v[2], 1e-6, `${light}, channel ${c}`);
  }
  // A picked light replaces the as-shot white balance in this mode only, and only when asked to.
  const near3 = (a, b, what) => a.forEach((v, i) => near(v, b[i], 2e-4, `${what}, channel ${i}`));
  const wbA = [R6.camera.fits.A.wb[0], 1, R6.camera.fits.A.wb[1]];
  for (const [layer, options, wb, source] of [
    ['fit', { light: 'auto' }, R6_WB, /^as shot/], ['fit', { light: 'A' }, wbA, /^predicted .*illuminant A/],
    ['fit', { light: 'A', keepWb: true }, R6_WB, /^as shot/], ['wb', { light: 'A' }, R6_WB, /^as shot/], ['709', { light: 'A' }, R6_WB, /^as shot/],
  ]) {
    const { raw } = await decode(r6, layer, options), what = `${layer} ${JSON.stringify(options)}`;
    near3(raw.wb, wb, what);
    near3([0, 1, 2].map((c) => raw.cellScale[raw.cellColor.indexOf(c)] * raw.ref.range), wb, `${what}, scale`);
    assert.match(raw.wbSource, source, what);
    assert.equal(raw.options.light, options.light, what);
  }
  const red = await decode({ ...r6, neutral: [0.05, 1, 1] }, 'fit');
  assert.ok(red.data[0] > 0 && red.data[1] < 0, 'a color outside Rec.709 keeps its channel below 0');

  // LibRaw's mode is as it was, for covered cameras too.
  const libraw = await decode(r6, '709'), k = libraw.raw.rgbCam;
  const v = libraw.raw.wb.map((gain) => (gain * 1000) / libraw.raw.ref.range);
  for (let c = 0; c < 3; c++) near(libraw.data[c], k[c * 3] * v[0] + k[c * 3 + 1] * v[1] + k[c * 3 + 2] * v[2], 1e-6, `rgb_cam, channel ${c}`);

  const other = await decode({ neutral: r6.neutral }, 'fit');
  assert.deepEqual([other.layer, other.raw.mode, other.raw.fit], ['709', '709', null]);
  assert.ok(other.raw.notes.some((n) => n.includes('rawtoaces-data has no sensitivities for this camera')));
  assert.equal((await decode({}, 'wb')).raw.fit, null);
  const missing = { ...r6, neutral: undefined };
  const auto = (await decode(missing, 'fit')).raw;
  assert.equal(auto.fit.auto.why, 'no as-shot balance');
  assert.equal(auto.fit.light, 'D65');
  assert.equal(auto.wbSource, 'daylight (LibRaw pre_mul)');
  assert.equal(auto.wbFallback, auto.wbSource);
  assert.deepEqual(auto.wb, (await decode(missing, 'wb')).raw.wb);
  const picked = (await decode(missing, 'fit', { light: 'A' })).raw;
  assert.match(picked.wbSource, /^predicted .*illuminant A/);
  assert.equal(picked.wbFallback, auto.wbSource);
  assert.equal(libraw.raw.wbFallback, null);

  // The WB menu's choice is for the modes without a Light menu.
  assert.deepEqual(libraw.raw.wbs.map((c) => c.id), ['shot', 'libraw']);
  assert.equal(libraw.raw.wbOdd, null);
  const day = libraw.raw.wbs[1].gains;
  for (const [layer, wb, source] of [['wb', day, /^daylight/], ['709', day, /^daylight/], ['fit', R6_WB, /^as shot/]]) {
    const { raw } = await decode(r6, layer, { wb: 'libraw' });
    near3(raw.wb, wb, layer);
    near3([0, 1, 2].map((c) => raw.cellScale[raw.cellColor.indexOf(c)] * raw.ref.range), wb, `${layer}, scale`);
    assert.match(raw.wbSource, source);
    assert.equal(raw.options.wb, 'libraw');
  }
  // A choice that the file doesn't have falls back to the default.
  assert.equal((await decode(r6, 'wb', { wb: 'shade' })).raw.options.wb, 'shot');

  // UniWB and the like: still applied, but called unusual, and no light is guessed from it.
  for (const gains of [[1, 1, 1], [0.41, 1, 0.61]]) {
    const { raw } = await decode({ ...r6, neutral: gains.map((v) => 1 / v) }, 'fit');
    near3(raw.wb, gains, 'unusual');
    near(raw.wbOdd, Math.log2((gains[0] * gains[2]) / (day[0] * day[2])) / 2, 1e-3, 'stops');
    assert.deepEqual([raw.fit.auto.why, raw.fit.light], ['unusual balance', 'D65']);
  }
  // Tungsten light isn't unusual.
  assert.equal((await decode({ ...r6, neutral: wbA.map((v) => 1 / v) }, 'wb')).raw.wbOdd, null);

  // An unknown camera without a color matrix: LibRaw's gains are 1, 1, 1, which isn't daylight.
  const unity = (await decode({ matrix: false }, 'wb')).raw;
  assert.deepEqual(unity.wb, [1, 1, 1]);
  assert.equal(unity.wbSource, 'unity (LibRaw has no gains for this file)');
  assert.equal(unity.wbFallback, unity.wbSource);
  // Equal gains that the file does have are still its own.
  const equal = (await decode({ matrix: false, neutral: [1, 1, 1] }, 'wb')).raw;
  assert.deepEqual([equal.wb, equal.wbSource, equal.wbFallback], [[1, 1, 1], 'as shot (LibRaw cam_mul)', null]);
});
