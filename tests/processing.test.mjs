import assert from 'node:assert/strict';
import test from 'node:test';
import { runnerImport } from 'vite';

// Modules the histogram imports may add window listeners as they load.
globalThis.window ??= { addEventListener() {} };
const raw = (await runnerImport('./src/raw-process.ts')).module;
const { demosaic, orientCell, orientPixels } = raw;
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

test('one color of one pixel is demosaiced as in the whole image', () => {
  const { demosaicAt, demosaicOffsets } = raw;
  // Bayer, and a sparse pattern whose corners need the wider search.
  for (const [pattern, cw, ch] of [[[0, 1, 1, 2], 2, 2], [[0, 1, 1, 2, 1, 1], 6, 1]]) {
    const W = 12, H = 10, src = Float32Array.from({ length: W * H }, (_, i) => (i * 37) % 101), out = new Float32Array(W * H * 4);
    demosaic(src, 1, 0, W, H, pattern, cw, ch, out, true);
    const offsets = demosaicOffsets(pattern, cw, ch);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        for (let k = 0; k < 3; k++) {
          const { value, n } = demosaicAt((xx, yy) => src[yy * W + xx], W, H, pattern, cw, ch, offsets[((y % ch) * cw + (x % cw)) * 3 + k], k, x, y);
          assert.ok(n > 0 && Math.abs(value - out[(y * W + x) * 4 + k]) < 1e-4, `${x}, ${y}, ${k}`);
        }
      }
    }
  }
});
