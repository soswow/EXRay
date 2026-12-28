/**
 * PIZ decompression: Huffman coding, then a 2D Haar wavelet per channel, over 16-bit words that
 * were renumbered so only the values present are used. Follows OpenEXR's ImfPizCompressor,
 * ImfHuf and ImfWav; every step is exact integer arithmetic, so the result is bit for bit the
 * file's data.
 */

const BITMAP_SIZE = 8192; // one bit per 16-bit value
const HUF_SYMBOLS = (1 << 16) + 1; // the 16-bit values and one run-length code
const FAST_BITS = 14; // codes up to this long are found with one table lookup

/** One channel's block of words: `nx` × `ny` pixels of `size` words each, stored one after another. */
export interface PizChannel {
  nx: number;
  ny: number;
  size: number;
}

/** Decompresses a chunk. Returns the channels' words one whole channel after another. */
export function unPiz(src: Uint8Array, channels: PizChannel[]): Uint16Array {
  const total = channels.reduce((n, c) => n + c.nx * c.ny * c.size, 0);
  const view = new DataView(src.buffer, src.byteOffset, src.byteLength);
  const min = view.getUint16(0, true), max = view.getUint16(2, true);
  let p = 4;
  if (max >= BITMAP_SIZE) throw new Error('Damaged PIZ data (value table)');
  const bitmap = new Uint8Array(BITMAP_SIZE);
  if (min <= max) {
    bitmap.set(src.subarray(p, p + max - min + 1), min);
    p += max - min + 1;
  }
  // The values present, in order; zero always counts as present.
  const lut = new Uint16Array(1 << 16);
  let n = 0;
  for (let i = 0; i < 1 << 16; i++) if (i === 0 || bitmap[i >> 3] & (1 << (i & 7))) lut[n++] = i;

  const length = view.getInt32(p, true);
  p += 4;
  if (length < 0 || p + length > src.length) throw new Error('Damaged PIZ data (length)');
  const out = unHuf(src.subarray(p, p + length), total);
  let at = 0;
  for (const c of channels) {
    for (let j = 0; j < c.size; j++) unWavelet(out, at + j, c.nx, c.size, c.ny, c.nx * c.size, n - 1);
    at += c.nx * c.ny * c.size;
  }
  for (let i = 0; i < total; i++) {
    if (out[i] >= n) throw new Error('Damaged PIZ data (unknown value)');
    out[i] = lut[out[i]];
  }
  return out;
}

function unHuf(src: Uint8Array, count: number): Uint16Array {
  const out = new Uint16Array(count);
  if (!src.length && !count) return out;
  if (src.length < 20) throw new Error('Damaged PIZ data (Huffman header)');
  const view = new DataView(src.buffer, src.byteOffset, src.byteLength);
  const first = view.getUint32(0, true), last = view.getUint32(4, true), bits = view.getUint32(12, true);
  if (first >= HUF_SYMBOLS || last >= HUF_SYMBOLS) throw new Error('Damaged PIZ data (Huffman symbols)');

  // Zeros after the end, so reading a whole code's worth of bits there is safe.
  const bytes = new Uint8Array(src.length + 8);
  bytes.set(src);
  let pos = 20 * 8; // in bits, most significant first
  const read = (n: number) => {
    const o = pos >> 3;
    const v = ((bytes[o] << 16) | (bytes[o + 1] << 8) | bytes[o + 2]) >> (24 - n - (pos & 7));
    pos += n;
    return v & ((1 << n) - 1);
  };

  // Code lengths, 6 bits each; 59–62 stand for 2–5 unused symbols, 63 for 6 + the next 8 bits.
  const lengths = new Uint8Array(HUF_SYMBOLS);
  for (let s = first; s <= last; ) {
    if (pos >> 3 >= src.length) throw new Error('Damaged PIZ data (code table)');
    const l = read(6);
    if (l === 63) s += read(8) + 6;
    else if (l >= 59) s += l - 57;
    else lengths[s++] = l;
  }
  pos = (pos + 7) & ~7;

  // Canonical codes: those of one length are consecutive numbers, in symbol order.
  const perLength = new Array<number>(59).fill(0);
  for (let s = first; s <= last; s++) perLength[lengths[s]]++;
  perLength[0] = 0;
  const firstCode = new Array<number>(59).fill(0), firstIndex = new Array<number>(59).fill(0);
  for (let l = 58, code = 0; l > 0; l--) {
    firstCode[l] = code;
    code = Math.floor((code + perLength[l]) / 2);
  }
  for (let l = 1, i = 0; l < 59; l++) {
    firstIndex[l] = i;
    i += perLength[l];
  }
  const symbols = new Uint32Array(perLength.reduce((a, b) => a + b, 0));
  const next = firstIndex.slice();
  for (let s = first; s <= last; s++) if (lengths[s]) symbols[next[lengths[s]]++] = s;
  // For every FAST_BITS-bit prefix: symbol × 16 + length, or 0 where a longer code starts.
  const fast = new Uint32Array(1 << FAST_BITS);
  for (let l = 1; l <= FAST_BITS; l++) {
    const span = 1 << (FAST_BITS - l);
    for (let k = 0; k < perLength[l]; k++) {
      const from = (firstCode[l] + k) * span;
      if (from + span > fast.length) throw new Error('Damaged PIZ data (code table)');
      fast.fill(symbols[firstIndex[l] + k] * 16 + l, from, from + span);
    }
  }

  const end = pos + bits;
  if (end > src.length * 8) throw new Error('Damaged PIZ data (truncated)');
  let o = 0;
  while (pos < end) {
    const b = pos >> 3;
    const entry = fast[(((bytes[b] << 16) | (bytes[b + 1] << 8) | bytes[b + 2]) >> (24 - FAST_BITS - (pos & 7))) & ((1 << FAST_BITS) - 1)];
    let symbol: number;
    if (entry) {
      pos += entry & 15;
      symbol = entry >>> 4;
    } else {
      let l = FAST_BITS, code = read(FAST_BITS);
      do {
        if (++l > 58) throw new Error('Damaged PIZ data (unknown code)');
        code = code * 2 + read(1);
      } while (code < firstCode[l] || code >= firstCode[l] + perLength[l]);
      symbol = symbols[firstIndex[l] + code - firstCode[l]];
    }
    if (symbol === last) {
      // The run-length code: repeats the previous word.
      const run = read(8);
      if (!o || o + run > count) throw new Error('Damaged PIZ data (run)');
      out.fill(out[o - 1], o, o + run);
      o += run;
    } else {
      if (o >= count) throw new Error('Damaged PIZ data (too long)');
      out[o++] = symbol;
    }
  }
  if (o !== count || pos !== end) throw new Error('Damaged PIZ data (wrong length)');
  return out;
}

/**
 * Undoes the wavelet in place on `nx` × `ny` words, `ox` and `oy` words apart, coarse to fine.
 * Values up to `max` below 2^14 were transformed as signed numbers, larger ones modulo 2^16.
 */
function unWavelet(w: Uint16Array, at: number, nx: number, ox: number, ny: number, oy: number, max: number) {
  const small = max < 1 << 14;
  // One pair: turns an average and a difference back into the two values.
  const pair = (i: number, j: number) => {
    const l = w[i], h = w[j];
    if (small) {
      const hs = (h << 16) >> 16;
      const a = ((l << 16) >> 16) + (hs & 1) + (hs >> 1);
      w[i] = a;
      w[j] = a - hs;
    } else {
      const b = (l - (h >> 1)) & 0xffff;
      w[j] = b;
      w[i] = (h + b - 0x8000) & 0xffff;
    }
  };
  let p = 1;
  const n = Math.min(nx, ny);
  while (p <= n) p <<= 1;
  p >>= 1;
  for (let p2 = p, p1 = p >> 1; p1 >= 1; p2 = p1, p1 >>= 1) {
    const ox1 = ox * p1, ox2 = ox * p2, oy1 = oy * p1, oy2 = oy * p2;
    let y = 0;
    for (; y + p2 <= ny; y += p2) {
      let i = at + (y / p2) * oy2, x = 0;
      for (; x + p2 <= nx; x += p2, i += ox2) {
        pair(i, i + oy1);
        pair(i + ox1, i + oy1 + ox1);
        pair(i, i + ox1);
        pair(i + oy1, i + oy1 + ox1);
      }
      if (nx & p1) pair(i, i + oy1); // a column left over
    }
    if (ny & p1) {
      // A row left over.
      for (let x = 0, i = at + (y / p2) * oy2; x + p2 <= nx; x += p2, i += ox2) pair(i, i + ox1);
    }
  }
}
