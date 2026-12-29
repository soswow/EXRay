import assert from 'node:assert/strict';
import test from 'node:test';
import { ciede2000, daylight, errors, fitMatrix, heldOutErrors, illuminantA, scene, summary, WAVELENGTHS } from '../scripts/color-fit.mjs';

const near = (a, b, tolerance, what) => assert.ok(Math.abs(a - b) <= tolerance, `${what}: ${a}, expected ${b} ± ${tolerance}`);
const bump = (center, width) => WAVELENGTHS.map((w) => Math.exp(-(((w - center) / width) ** 2)));

test('CIEDE2000 agrees with the test pairs of Sharma, Wu and Dalal', () => {
  for (const [a, b, expected] of [
    [[50, 2.6772, -79.7751], [50, 0, -82.7485], 2.0425],
    [[50, 0, 0], [50, -1, 2], 2.3669],
    [[50, 2.5, 0], [73, 25, -18], 27.1492],
    [[50, 2.5, 0], [56, -27, -3], 31.903],
    [[60.2574, -34.0099, 36.2677], [60.4626, -34.1751, 39.4387], 1.2644],
    [[2.0776, 0.0795, -1.135], [0.9033, -0.0636, -0.5514], 0.9082],
  ]) {
    near(ciede2000(a, b), expected, 6e-5, `${a} and ${b}`);
    near(ciede2000(b, a), expected, 6e-5, `${b} and ${a}`);
  }
});

test('lights have the values the CIE publishes', () => {
  // S0, S1 and S2 at the wavelengths compared here and at the 10 nm next to 385.
  const s = [[380, 63.4, 38.5, 3], [390, 65.8, 35, 1.2], [400, 94.8, 43.4, -1.1], [560, 100, 0, 0], [600, 90.5, -5.8, 3.2], [780, 65, -10.4, 6.8]];
  const series = Array.from({ length: 41 }, (_, i) => s.find((r) => r[0] === 380 + 10 * i) ?? [380 + 10 * i, 0, 0, 0]);
  const at = (spectrum, w) => spectrum[(w - 380) / 5];
  const d65 = daylight(6500, series);
  for (const [w, v] of [[380, 49.9755], [385, 52.3118], [400, 82.7549], [560, 100], [600, 90.0062], [780, 63.3828]]) near(at(d65, w), v, 6e-4, `D65 at ${w} nm`);
  const a = illuminantA();
  for (const [w, v] of [[380, 9.7951], [560, 100], [780, 241.675]]) near(at(a, w), v, 6e-4, `A at ${w} nm`);
});

test('a camera that sees like the observer is fitted without error, under any light', () => {
  const observer = [bump(600, 50).map((v, i) => v + 0.35 * bump(445, 25)[i]), bump(555, 60), bump(450, 30).map((v) => 1.7 * v)];
  const mix = [[0.9, 0.2, 0], [0.2, 0.9, 0.1], [0, 0.15, 0.8]];
  const camera = mix.map((m) => WAVELENGTHS.map((_, i) => m[0] * observer[0][i] + m[1] * observer[1][i] + m[2] * observer[2][i]));
  const patches = Array.from({ length: 40 }, (_, i) => bump(400 + 9 * i, 30 + (i % 7) * 15).map((v) => 0.05 + 0.7 * v));
  for (const light of [WAVELENGTHS.map(() => 1), illuminantA()]) {
    const s = scene(camera, light, observer, patches), m = fitMatrix(s);
    for (const row of m) near(row[0] + row[1] + row[2], 1, 1e-12, 'row sum');
    assert.ok(Math.max(...errors(s, m)) < 1e-4);
    assert.ok(summary(heldOutErrors(s)).p95 < 1e-4);
  }
});

test('the 95th percentile is a value that 95% of the errors do not exceed', () => {
  const { mean, p95 } = summary(Array.from({ length: 190 }, (_, i) => 190 - i));
  assert.deepEqual([mean, p95], [95.5, 181]);
});
