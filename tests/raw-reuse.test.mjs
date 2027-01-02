import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test, { after, before } from 'node:test';
import { createServer } from 'vite';
import { dng } from './dng.mjs';

// Another setting for the RAW file on screen: what stays the same isn't made or sent again, and the
// result is the same as from a file just opened.

const wasm = readFileSync(createRequire(import.meta.url).resolve('@colorhythm/libraw-wasm/libraw.wasm'));
let server, replies = [], ids = 0;
before(async () => {
  server = await createServer({
    logLevel: 'error',
    server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  globalThis.fetch = async () => new Response(wasm);
  // Moves and copies the arrays as a real worker does, so one that is still needed can't be handed over unnoticed.
  globalThis.self = { postMessage: (message, transfer) => replies.push(structuredClone(message, { transfer })) };
  await server.ssrLoadModule('./src/decode.worker.ts');
});
after(() => server.close());

// A gradient whose bright end clips, green first.
const file = () => dng({
  neutral: [0.5, 1, 0.7], crop: [4, 4, 56, 56],
  pixel: (x, y) => Math.min(65535, Math.round((x + y) * 900 * (y % 2 ? (x % 2 ? 0.7 : 1) : x % 2 ? 1 : 0.5))),
});
const ask = (fileId, layer, options, more) => self.onmessage({
  data: { type: 'decode', id: ++ids, fileId, buffer: null, name: 'x.dng', part: 0, layer, rawOptions: options, maxTextureSize: 4096, ...more },
});
const open = async (fileId, layer = 'wb', options = {}) => {
  replies = [];
  await ask(fileId, layer, options, { buffer: file() });
  assert.equal(replies.length, 1);
  assert.equal(replies[0].type, 'result', replies[0].message);
  return replies[0].image;
};
/** As the page does: with what it has, and filling in what comes back empty. */
const change = async (shown, fileId, layer, options) => {
  replies = [];
  await ask(fileId, layer, options, { have: shown.raw.keys, preview: true });
  const sent = [];
  for (const { type, image, message } of replies) {
    assert.equal(type, 'result', message);
    const got = { data: image.data.length > 0, dn: image.raw.dn.length > 0, plane: !!image.raw.clipped?.plane?.length, pending: !!image.raw.clipped?.pending };
    if (!got.data) image.data = shown.data;
    if (!got.dn) image.raw.dn = shown.raw.dn;
    if (image.raw.clipped?.plane?.length === 0) image.raw.clipped.plane = shown.raw.clipped.plane;
    sent.push(got);
    shown = image;
  }
  return { image: shown, sent, first: replies[0].image };
};
const comparable = (image) => ({ ...image, timings: null, raw: { ...image.raw, timings: null } });

test('every change gives the same image as opening the file with those settings', async () => {
  const steps = [
    ['709', {}], ['wb', { highlights: 'recorded' }], ['wb', {}], ['wb', { white: 'data' }], ['709', { highlights: 'white' }], ['wb', { highlights: 'white' }],
    ['cam', {}], ['wb', { wb: 'libraw' }], ['wb', { crop: 'full' }], ['709', { crop: 'full', highlights: 'recorded' }], ['wb', {}],
  ];
  let image = await open(1);
  assert.ok(image.raw.clipped?.plane);
  const changed = [];
  for (const [layer, options] of steps) changed.push(image = (await change(image, 1, layer, options)).image);
  for (const [i, [layer, options]] of steps.entries()) {
    assert.deepEqual(comparable(changed[i]), comparable(await open(100 + i, layer, options)), `${layer} ${JSON.stringify(options)}`);
  }
});

test('only what a setting changes is sent', async () => {
  let image = await open(2), sent;
  const step = async (layer, options) => ({ image, sent } = await change(image, 2, layer, options));
  // Another color space: the highlights are the same camera RGB.
  await step('709', {});
  assert.deepEqual(sent, [{ data: true, dn: false, plane: false, pending: false }]);
  // Another way to draw highlights: the recorded values are the same.
  await step('709', { highlights: 'recorded' });
  assert.deepEqual(sent, [{ data: false, dn: false, plane: false, pending: false }]);
  await step('709', {});
  assert.deepEqual(sent, [{ data: false, dn: false, plane: true, pending: false }]);
  // The same settings again.
  await step('709', {});
  assert.deepEqual(sent, [{ data: false, dn: false, plane: false, pending: false }]);
});

test('a new level comes first with the highlights as recorded, then with them rebuilt', async () => {
  const opened = await open(3);
  const { image, sent, first } = await change(opened, 3, 'wb', { crop: 'full' });
  assert.deepEqual(sent, [{ data: true, dn: true, plane: false, pending: true }, { data: false, dn: false, plane: true, pending: false }]);
  assert.equal(first.raw.clipped.plane, null);
  assert.equal(first.raw.options.highlights, 'rebuilt');
  assert.ok(image.raw.clipped.plane.some((v) => v));
  // Not when the image is there already and only its highlights are missing.
  const recorded = await open(4, 'wb', { highlights: 'recorded' });
  assert.deepEqual((await change(recorded, 4, 'wb', {})).sent, [{ data: false, dn: false, plane: true, pending: false }]);
});

test('only the last of several changes is calculated', async () => {
  const { raw: { keys } } = await open(5);
  replies = [];
  await Promise.all(['full', 'libraw', 'full'].map((crop) => ask(5, 'wb', { crop }, { have: keys })));
  assert.deepEqual(replies.map((r) => r.id), [ids]);
  // One that arrives after the first image takes the place of the highlights.
  const shown = await open(6);
  replies = [];
  const post = self.postMessage;
  let next;
  self.postMessage = (...a) => {
    post(...a);
    next ??= ask(6, 'cam', {}, { have: shown.raw.keys });
  };
  await ask(6, 'wb', { crop: 'full' }, { have: shown.raw.keys, preview: true });
  await next;
  self.postMessage = post;
  assert.deepEqual(replies.map((r) => r.image.raw.mode), ['wb', 'cam']);
  assert.equal(replies[0].image.raw.clipped.pending, true);
});

test('the file is asked for when it is no longer unpacked', async () => {
  const { raw: { keys } } = await open(7);
  await self.onmessage({ data: { type: 'releaseRaw' } });
  replies = [];
  await ask(7, '709', {}, { have: keys, preview: true });
  assert.deepEqual(replies, [{ type: 'needFile', id: ids }]);
});
