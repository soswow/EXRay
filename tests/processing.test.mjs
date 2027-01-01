import assert from 'node:assert/strict';
import test from 'node:test';
import { runnerImport } from 'vite';

// Modules the histogram imports may add window listeners as they load.
globalThis.window ??= { addEventListener() {} };
const { demosaic, orientCell, orientPixels } = (await runnerImport('./src/raw-process.ts')).module;
const { HistogramAccumulator } = (await runnerImport('./src/histogram.ts')).module;
const { HistogramView } = (await runnerImport('./src/histogram-view.ts')).module;

test('a rectangular CFA stays aligned after rotating a square crop', () => {
  const cell = [0, 1, 2, 3, 4, 5];
  const expand = (values, w, h) => Uint16Array.from({ length: 36 }, (_, i) =>
    values[(Math.floor(i / 6) % h) * w + (i % 6) % w]);
  for (const flip of [1, 2, 3, 4, 5, 6, 7]) {
    const rotated = orientCell(cell, 3, 2, 6, 6, flip);
    assert.deepEqual(expand(rotated.cell, rotated.cw, rotated.ch), orientPixels(expand(cell, 3, 2), 6, 6, 1, flip));
  }
});

test('sparse CFA uses a wider search for missing interior colors', () => {
  const pattern = [0, 1, 1, 2, 1, 1];
  const src = Float32Array.from({ length: 144 }, (_, i) => pattern[i % 6] + 1);
  const out = new Float32Array(144 * 4);
  demosaic(src, 1, 0, 12, 12, pattern, 6, 1, out);
  for (let i = 0; i < out.length; i += 4) assert.deepEqual([...out.slice(i, i + 3)], [1, 2, 3]);
});

test('negative and zero-only data remain visible without a positive window', () => {
  globalThis.ResizeObserver = class { observe() {} };
  globalThis.requestAnimationFrame = () => 1;
  try {
    const canvas = { addEventListener() {}, clientWidth: 800 };
    for (const scale of ['log', 'linear', 'sqrt']) {
      const view = new HistogramView(canvas, canvas, {}, { onHover() {} });
      view.setXScale(scale);
      const acc = new HistogramAccumulator();
      const values = Float32Array.of(-8, -1, 0);
      acc.add(values, new Uint32Array(values.buffer), 0, 1, values.length);
      const h = acc.result();
      view.setImage({ width: 3, height: 1, histograms: { L: h, R: h, G: h, B: h } });
      assert.equal(view.dataBounds(), null);
      for (const v of values) assert.ok(view.inView(view.toU(v)), scale + ' excludes ' + v);
      if (scale === 'log') assert.equal(view.drawnU('L', view.v1) - view.drawnU('L', view.v0), 3);
    }
  } finally {
    delete globalThis.ResizeObserver;
    delete globalThis.requestAnimationFrame;
  }
});
