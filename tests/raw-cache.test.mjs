import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { createServer } from 'vite';

const wasm = readFileSync(createRequire(import.meta.url).resolve('@colorhythm/libraw-wasm/libraw.wasm'));

/** A 64 × 64 uncompressed 16-bit Bayer DNG, every photosite 1000. */
function dng() {
  const size = 64, bytes = size * size * 2;
  const ascii = (s) => Buffer.from(s + '\0');
  const shorts = (...v) => Buffer.from(Uint16Array.from(v).buffer);
  const longs = (...v) => Buffer.from(Int32Array.from(v).buffer);
  const matrix = longs(...[1, 0, 0, 0, 1, 0, 0, 0, 1].flatMap((v) => [v, 1]));
  const entries = [
    // tag, type, count, data
    [254, 4, 1, longs(0)], [256, 4, 1, longs(size)], [257, 4, 1, longs(size)], [258, 3, 1, shorts(16)],
    [259, 3, 1, shorts(1)], [262, 3, 1, shorts(32803)], [271, 2, 5, ascii('Test')], [272, 2, 5, ascii('Test')],
    [273, 4, 1, longs(8)], [277, 3, 1, shorts(1)], [278, 4, 1, longs(size)], [279, 4, 1, longs(bytes)],
    [33421, 3, 2, shorts(2, 2)], [33422, 1, 4, Buffer.of(0, 1, 1, 2)], [50706, 1, 4, Buffer.of(1, 4, 0, 0)],
    [50708, 2, 5, ascii('Test')], [50721, 10, 9, matrix],
  ];
  const ifd = 8 + bytes;
  let extra = ifd + 2 + entries.length * 12 + 4;
  const table = [], tail = [];
  for (const [tag, type, count, data] of entries) {
    const inline = data.length <= 4;
    table.push(shorts(tag, type), longs(count), inline ? Buffer.concat([data, Buffer.alloc(4 - data.length)]) : longs(extra));
    if (inline) continue;
    const padded = Buffer.concat([data, Buffer.alloc(data.length % 2)]);
    tail.push(padded);
    extra += padded.length;
  }
  const file = Buffer.concat([
    Buffer.from('II*\0'), longs(ifd), Buffer.from(new Uint16Array(size * size).fill(1000).buffer),
    shorts(entries.length), ...table, longs(0), ...tail,
  ]);
  return file.buffer.slice(file.byteOffset, file.byteOffset + file.length);
}

test('unpacked RAW data is kept for mode changes and freed on release', async (t) => {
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
  const decode = async (fileId, buffer) => {
    await self.onmessage({ data: { type: 'decode', id: 1, fileId, buffer, name: 'x.dng', part: 0, maxTextureSize: 4096 } });
    return reply;
  };
  const release = () => self.onmessage({ data: { type: 'releaseRaw' } });
  // Not a RAW file: it can only "decode" from what was unpacked before.
  const junk = () => new ArrayBuffer(64);

  const first = await decode(1, dng());
  assert.equal(first.type, 'result', first.message);
  assert.equal(first.image.raw.dn[0], 1000);
  assert.equal((await decode(1, junk())).type, 'result');
  reply = null;
  release();
  assert.equal(reply, null);
  assert.equal((await decode(1, junk())).type, 'error');

  // Released while a file is still being unpacked: it is answered, but not kept.
  const late = decode(2, dng());
  release();
  assert.equal((await late).type, 'result');
  assert.equal((await decode(2, junk())).type, 'error');
});
