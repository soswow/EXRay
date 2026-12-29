import assert from 'node:assert/strict';
import test from 'node:test';
import { runnerImport } from 'vite';

const { areaStats } = (await runnerImport('./src/samples.ts')).module;

test('area counts each invalid pixel once, including alpha only when the file has it', () => {
  const img = {
    data: Float32Array.of(1, 1, 1, NaN, 2, Infinity, 2, Infinity, 3, 3, 3, 1),
    width: 3, height: 1, hasAlpha: true, lumaWeights: [0.2126, 0.7152, 0.0722],
  };
  const rect = { x0: 0, x1: 2, y0: 0, y1: 0 };
  const stats = areaStats(img, rect);
  assert.deepEqual([stats.bad, stats.R.n, stats.G.n, stats.A.n], [2, 3, 2, 1]);
  assert.equal(areaStats({ ...img, hasAlpha: false }, rect).bad, 1);
});
