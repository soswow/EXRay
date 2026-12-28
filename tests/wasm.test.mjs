import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'vite';

test('a failed LibRaw download is reported and the next open retries', async (t) => {
  // Keep the Vite runner alive for the decoder's lazy import. No listening sockets.
  const server = await createServer({
    server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  t.after(() => server.close());
  const { decodeRaw } = await server.ssrLoadModule('./src/raw-decode.ts');
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response('unavailable', { status: 503 }));
  await assert.rejects(decodeRaw(new ArrayBuffer(1), 1, 'wb'), /HTTP 503/);
  fetch.mock.mockImplementation(async () => new Response('not a WASM module'));
  await assert.rejects(decodeRaw(new ArrayBuffer(1), 2, 'wb'), /Invalid LibRaw/);
  assert.equal(fetch.mock.callCount(), 2);
});
