import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runnerImport } from 'vite';

const { arrange, canOpen, find, fromDrop, PICKER_TYPES } = (await runnerImport('./src/file-tree.ts')).module;
const { previewPixels } = (await runnerImport('./src/preview.ts')).module;

const file = (name) => ({ kind: 'file', name, getFile: async () => ({ name }) });
const folder = (name, ...nodes) => ({ kind: 'folder', name, list: async () => nodes });

test('a folder lists folders first, numbers in order, and only what EXRay opens', () => {
  const names = arrange([file('b10.CR3'), file('b2.exr'), file('notes.txt'), file('._b2.exr'), folder('z'), folder('.git'), file('exr')]).map((n) => n.name);
  assert.deepEqual(names, ['z', 'b2.exr', 'b10.CR3']);
});

test('the open dialogs and the list accept the same kinds of files', () => {
  const input = /id="file"[^>]*accept="([^"]+)"/.exec(readFileSync('index.html', 'utf8'))[1].split(',').filter((e) => e.startsWith('.'));
  assert.deepEqual(Object.values(PICKER_TYPES[0].accept).flat().sort(), input.sort());
  assert.ok(input.every((e) => canOpen(`photo${e.toUpperCase()}`)));
});

test('a path finds a file in nested folders, or nothing when it is gone', async () => {
  const deep = file('a.exr'), root = folder('shoot', folder('day 1', deep));
  assert.equal(await find(root, 'day 1/a.exr'), deep);
  assert.equal(await find(root, 'day 2/a.exr'), null);
  assert.equal(await find(deep, ''), deep);
});

test('dropped items are read before the drop event ends, and something without a handle is still a file', async () => {
  let live = true;
  const item = (handle, f) => ({
    kind: 'file',
    getAsFile: () => (live ? f : null),
    webkitGetAsEntry: () => null,
    getAsFileSystemHandle: async () => (live ? handle : null),
  });
  const handle = { kind: 'file', name: 'a.exr' };
  const dropping = fromDrop({ items: [item(handle, { name: 'a.exr' }), item(null, { name: 'b.exr' }), { kind: 'string' }] });
  live = false;
  const nodes = await dropping;
  assert.deepEqual(nodes.map((n) => [n.name, n.handle]), [['a.exr', handle], ['b.exr', undefined]]);
});

test('a preview is upright, scaled by brightness, and skips NaN', () => {
  // Two rows, bottom first: dark below, bright above, with one NaN pixel.
  const data = Float32Array.of(1, 1, 1, 1, 1, 1, 1, 1, 100, 100, 100, 1, NaN, 0, 0, 1);
  const img = { data, width: 2, height: 2, displayMatrix: null, lumaWeights: [0.2126, 0.7152, 0.0722] };
  const { width, height, pixels } = previewPixels(img);
  assert.deepEqual([width, height], [2, 2]);
  assert.equal(pixels[0], 255);
  assert.ok(pixels[8] > 0 && pixels[8] < 40);
  assert.deepEqual([...pixels.slice(4, 8)], [0, 0, 0, 255]);

  const wide = previewPixels({ ...img, data: new Float32Array(400 * 2 * 4), width: 400, height: 2 });
  assert.deepEqual([wide.width, wide.height], [128, 1]);
});
