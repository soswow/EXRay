/**
 * A 64 × 64 uncompressed 16-bit Bayer DNG, every photosite 1000. `neutral` is the camera RGB of
 * gray, the inverse of the as-shot white balance; without it the file has no white balance.
 * `matrix: false` leaves out the color matrix, which LibRaw calculates daylight gains from.
 */
export function dng({ make = 'Test', model = 'Test', neutral, matrix = true } = {}) {
  const size = 64, bytes = size * size * 2;
  const ascii = (s) => Buffer.from(s + '\0');
  const shorts = (...v) => Buffer.from(Uint16Array.from(v).buffer);
  const longs = (...v) => Buffer.from(Int32Array.from(v).buffer);
  const identity = longs(...[1, 0, 0, 0, 1, 0, 0, 0, 1].flatMap((v) => [v, 1]));
  const entries = [
    // tag, type, count, data
    [254, 4, 1, longs(0)], [256, 4, 1, longs(size)], [257, 4, 1, longs(size)], [258, 3, 1, shorts(16)],
    [259, 3, 1, shorts(1)], [262, 3, 1, shorts(32803)], [271, 2, make.length + 1, ascii(make)], [272, 2, model.length + 1, ascii(model)],
    [273, 4, 1, longs(8)], [277, 3, 1, shorts(1)], [278, 4, 1, longs(size)], [279, 4, 1, longs(bytes)],
    [33421, 3, 2, shorts(2, 2)], [33422, 1, 4, Buffer.of(0, 1, 1, 2)], [50706, 1, 4, Buffer.of(1, 4, 0, 0)],
    [50708, 2, 5, ascii('Test')], ...(matrix ? [[50721, 10, 9, identity]] : []),
    ...(neutral ? [[50728, 5, 3, longs(...neutral.flatMap((v) => [Math.round(v * 1e6), 1e6]))]] : []),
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
