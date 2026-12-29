import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { createServer } from 'vite';
import { dng } from './dng.mjs';

const wasm = readFileSync(createRequire(import.meta.url).resolve('@colorhythm/libraw-wasm/libraw.wasm'));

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
