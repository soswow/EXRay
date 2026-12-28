import assert from 'node:assert/strict';
import test from 'node:test';
import { runnerImport } from 'vite';

const { parseExrLayout } = (await runnerImport('./src/exr-header.ts')).module;
const { decodeNative } = (await runnerImport('./src/exr-decode.ts')).module;

function int(n) {
  const b = Buffer.alloc(4);
  b.writeInt32LE(n);
  return b;
}
const attr = (name, type, data) => Buffer.concat([Buffer.from(name + '\0' + type + '\0'), int(data.length), data]);
const magic = Buffer.concat([int(20000630), int(2)]);
const asArrayBuffer = (b) => b.buffer.slice(b.byteOffset, b.byteOffset + b.length);

test('header lengths must fit inside their enclosing file and attribute', () => {
  for (const invalid of [
    Buffer.concat([Buffer.from('name\0string\0'), int(-1)]),
    attr('views', 'stringvector', int(-1)),
    attr('views', 'stringvector', int(2)),
    attr('channels', 'chlist', Buffer.from('R\0')),
    attr('tiles', 'tiledesc', Buffer.alloc(9)),
  ]) {
    const file = Buffer.concat([magic, invalid, Buffer.alloc(32)]);
    assert.throws(() => parseExrLayout(asArrayBuffer(file)), /EXR/);
  }
});

// Two rows of four HALF samples. The first is stored verbatim and the second uses RLE.
function scanlines(encoded) {
  const header = Buffer.concat([
    magic,
    attr('channels', 'chlist', Buffer.concat([Buffer.from('Y\0'), int(1), int(0), int(1), int(1), Buffer.of(0)])),
    attr('compression', 'compression', Buffer.of(1)),
    attr('dataWindow', 'box2i', Buffer.concat([int(0), int(0), int(3), int(1)])),
    Buffer.of(0),
  ]);
  const first = Buffer.concat([int(0), int(8), Buffer.from('003c'.repeat(4), 'hex')]);
  const second = Buffer.concat([int(1), int(encoded.length), Buffer.from(encoded)]);
  const table = Buffer.alloc(16);
  table.writeBigUInt64LE(BigInt(header.length + 16));
  table.writeBigUInt64LE(BigInt(header.length + 16 + first.length), 8);
  return asArrayBuffer(Buffer.concat([header, table, first, second]));
}

async function decode(encoded) {
  const buffer = scanlines(encoded);
  const layout = parseExrLayout(buffer);
  return decodeNative(buffer, layout, 0, layout.parts[0].layers[0]);
}

test('valid RLE literals and repeats decode alongside uncompressed blocks', async () => {
  const { data, missing } = await decode([255, 0, 6, 128]);
  assert.equal(missing, null);
  assert.deepEqual([...data.slice(0, 4)], [0, 0, 0, 1]);
  assert.deepEqual([...data.slice(16, 20)], [1, 1, 1, 1]);
});

test('damaged runs are missing pixels and leave the readable row intact', async () => {
  for (const encoded of [[7], [248, 0], [8, 0], [7, 0, 0], Array(9).fill(0)]) {
    const { data, missing } = await decode(encoded);
    assert.deepEqual(missing, { blocks: 1, of: 2, pixels: 4 });
    for (let i = 0; i < 16; i += 4) {
      assert.deepEqual([...data.slice(i, i + 4)], [NaN, NaN, NaN, 1]);
      assert.deepEqual([...data.slice(i + 16, i + 20)], [1, 1, 1, 1]);
    }
  }
});

test('worker rejects oversized EXR windows before decoding', async () => {
  let response;
  globalThis.self = { postMessage(message) { response = message; } };
  try {
    await runnerImport('./src/decode.worker.ts');
    await self.onmessage({ data: { id: 1, part: 0, buffer: scanlines([7, 0]), maxTextureSize: 3 } });
    assert.equal(response.type, 'error');
    assert.match(response.message, /texture limit is 3px/);
  } finally {
    delete globalThis.self;
  }
});
