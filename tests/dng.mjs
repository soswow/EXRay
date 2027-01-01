/**
 * A square (64 × 64) uncompressed 16-bit Bayer DNG, every photosite 1000. `neutral` is the camera RGB of
 * gray, the inverse of the as-shot white balance; without it the file has no white balance.
 * `matrix` is the color matrix, XYZ → camera RGB in 1/10000, which LibRaw calculates daylight gains
 * from: true for 1, 0, 0…, false for none.
 * `mono` makes it a sensor without filters, `colors` gives the four filter colors of a 2 × 2 cell
 * as DNG numbers (0 red, 1 green, 2 blue, 3 cyan), `crop` is [x, y, width, height], `activeTop` the
 * number of masked rows at the top, `orientation` the TIFF number, and `pixel(x, y)` the value of a photosite.
 */
export function dng({ make = 'Test', model = 'Test', neutral, matrix = true, mono = false, colors, crop, activeTop, orientation, pixel = () => 1000, size = 64 } = {}) {
  const bytes = size * size * 2;
  const pixels = Uint16Array.from({ length: size * size }, (_, i) => pixel(i % size, Math.floor(i / size)));
  const ascii = (s) => Buffer.from(s + '\0');
  const shorts = (...v) => Buffer.from(Uint16Array.from(v).buffer);
  const longs = (...v) => Buffer.from(Int32Array.from(v).buffer);
  const xyz = Array.isArray(matrix) ? matrix : [1, 0, 0, 0, 1, 0, 0, 0, 1, ...(colors ? [0, 1, 0] : [])].map((v) => v * 10000);
  const entries = [
    // tag, type, count, data
    [254, 4, 1, longs(0)], [256, 4, 1, longs(size)], [257, 4, 1, longs(size)], [258, 3, 1, shorts(16)],
    [259, 3, 1, shorts(1)], [262, 3, 1, shorts(mono ? 34892 : 32803)], [271, 2, make.length + 1, ascii(make)], [272, 2, model.length + 1, ascii(model)],
    [273, 4, 1, longs(8)],
    ...(orientation ? [[274, 3, 1, shorts(orientation)]] : []), [277, 3, 1, shorts(1)], [278, 4, 1, longs(size)], [279, 4, 1, longs(bytes)],
    ...(mono ? [] : [[33421, 3, 2, shorts(2, 2)], [33422, 1, 4, Buffer.from(colors ?? [0, 1, 1, 2])]]), [50706, 1, 4, Buffer.of(1, 4, 0, 0)],
    [50708, 2, 5, ascii('Test')], ...(colors ? [[50710, 1, 4, Buffer.of(0, 1, 2, 3)]] : []),
    ...(crop ? [[50719, 3, 2, shorts(crop[0], crop[1])], [50720, 3, 2, shorts(crop[2], crop[3])]] : []),
    ...(activeTop ? [[50829, 3, 4, shorts(activeTop, 0, size, size)]] : []),
    ...(matrix && !mono ? [[50721, 10, xyz.length, longs(...xyz.flatMap((v) => [v, 10000]))]] : []),
    ...(neutral ? [[50728, 5, neutral.length, longs(...neutral.flatMap((v) => [Math.round(v * 1e6), 1e6]))]] : []),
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
    Buffer.from('II*\0'), longs(ifd), Buffer.from(pixels.buffer),
    shorts(entries.length), ...table, longs(0), ...tail,
  ]);
  return file.buffer.slice(file.byteOffset, file.byteOffset + file.length);
}
