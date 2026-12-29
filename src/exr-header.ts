import type { ExrAttribute, ExrChannel, ExrLayer, ExrPart } from './types';

/**
 * Minimal OpenEXR header reader. It reads every attribute of every part so the UI can
 * show metadata and offer a part picker. Pixel decoding is done elsewhere.
 */

const COMPRESSION = [
  'NONE', 'RLE', 'ZIPS', 'ZIP', 'PIZ', 'PXR24', 'B44', 'B44A', 'DWAA', 'DWAB', 'HTJ2K256', 'HTJ2K32',
];
const LINE_ORDER = ['INCREASING_Y', 'DECREASING_Y', 'RANDOM_Y'];
const PIXEL_TYPE = ['uint', 'half', 'float'];
const LEVEL_MODE = ['ONE_LEVEL', 'MIPMAP_LEVELS', 'RIPMAP_LEVELS'];

export const pixelTypeName = (t: number) => PIXEL_TYPE[t] ?? `type ${t}`;

class Reader {
  offset = 0;
  constructor(readonly view: DataView, readonly bytes: Uint8Array) {}
  u8() { return this.view.getUint8(this.offset++); }
  i32() { const v = this.view.getInt32(this.offset, true); this.offset += 4; return v; }
  u32() { const v = this.view.getUint32(this.offset, true); this.offset += 4; return v; }
  f32() { const v = this.view.getFloat32(this.offset, true); this.offset += 4; return v; }
  f64() { const v = this.view.getFloat64(this.offset, true); this.offset += 8; return v; }
  cstr(end = this.bytes.length): string {
    const start = this.offset;
    while (this.offset < end && this.bytes[this.offset] !== 0) this.offset++;
    if (this.offset >= end) throw new Error('Unterminated string in EXR header');
    const s = new TextDecoder().decode(this.bytes.subarray(start, this.offset));
    this.offset++;
    return s;
  }
  str(len: number): string {
    const s = new TextDecoder().decode(this.bytes.subarray(this.offset, this.offset + len));
    this.offset += len;
    return s;
  }
}

const fmt = (n: number) => (Number.isInteger(n) ? String(n) : Number(n.toPrecision(6)).toString());

interface RawPart {
  attrs: ExrAttribute[];
  values: Map<string, unknown>;
  chlist: [number, number];
}

function readAttributeValue(r: Reader, type: string, size: number): { value: unknown; display: string } {
  const end = r.offset + size;
  if (size < 0 || end > r.bytes.length) throw new Error('Invalid EXR attribute size');
  let value: unknown;
  let display: string;
  switch (type) {
    case 'box2i': {
      const b = [r.i32(), r.i32(), r.i32(), r.i32()];
      value = b;
      display = `(${b[0]}, ${b[1]}) – (${b[2]}, ${b[3]})`;
      break;
    }
    case 'box2f': {
      const b = [r.f32(), r.f32(), r.f32(), r.f32()];
      value = b;
      display = `(${b.map(fmt).slice(0, 2).join(', ')}) – (${b.map(fmt).slice(2).join(', ')})`;
      break;
    }
    case 'chlist': {
      const chans: ExrChannel[] = [];
      while (r.offset < end - 1) {
        const name = r.cstr(end);
        if (!name || r.offset + 16 >= end) throw new Error('Invalid EXR channel entry');
        const pixelType = r.i32();
        r.offset += 4; // pLinear + 3 reserved bytes
        const xSampling = r.i32();
        const ySampling = r.i32();
        chans.push({ name, pixelType, xSampling, ySampling });
      }
      if (r.offset !== end - 1 || r.u8() !== 0) throw new Error('Unterminated EXR channel list');
      value = chans;
      display = chans.map((c) => `${c.name} (${pixelTypeName(c.pixelType)})`).join(', ');
      break;
    }
    case 'compression': {
      const c = r.u8();
      value = COMPRESSION[c] ?? `unknown (${c})`;
      display = String(value);
      break;
    }
    case 'lineOrder': {
      const l = r.u8();
      value = LINE_ORDER[l] ?? String(l);
      display = String(value);
      break;
    }
    case 'envmap': {
      const e = r.u8();
      value = e;
      display = e === 0 ? 'latlong' : e === 1 ? 'cube' : String(e);
      break;
    }
    case 'float': value = r.f32(); display = fmt(value as number); break;
    case 'double': value = r.f64(); display = fmt(value as number); break;
    case 'int': value = r.i32(); display = String(value); break;
    case 'string': value = r.str(size); display = String(value); break;
    case 'stringvector': {
      const list: string[] = [];
      while (r.offset < end) {
        const len = r.i32();
        if (len < 0 || len > end - r.offset) throw new Error('Invalid EXR string length');
        list.push(r.str(len));
      }
      value = list;
      display = list.join(', ');
      break;
    }
    case 'v2i': { const v = [r.i32(), r.i32()]; value = v; display = v.join(', '); break; }
    case 'v2f': { const v = [r.f32(), r.f32()]; value = v; display = v.map(fmt).join(', '); break; }
    case 'v3i': { const v = [r.i32(), r.i32(), r.i32()]; value = v; display = v.join(', '); break; }
    case 'v3f': { const v = [r.f32(), r.f32(), r.f32()]; value = v; display = v.map(fmt).join(', '); break; }
    case 'chromaticities': {
      const c = Array.from({ length: 8 }, () => r.f32());
      value = c;
      display = `R(${fmt(c[0])}, ${fmt(c[1])}) G(${fmt(c[2])}, ${fmt(c[3])}) B(${fmt(c[4])}, ${fmt(c[5])}) W(${fmt(c[6])}, ${fmt(c[7])})`;
      break;
    }
    case 'tiledesc': {
      const x = r.u32(), y = r.u32(), mode = r.u8();
      if (!x || !y) throw new Error('Invalid EXR tile size');
      value = { x, y, mode };
      display = `${x}×${y}, ${LEVEL_MODE[mode & 0x0f] ?? mode}${mode >> 4 ? ', round up' : ''}`;
      break;
    }
    case 'rational': {
      const n = r.i32(), d = r.u32();
      value = [n, d];
      display = `${n}/${d}`;
      break;
    }
    case 'm33f':
    case 'm44f': {
      const n = type === 'm33f' ? 9 : 16;
      const m = Array.from({ length: n }, () => r.f32());
      value = m;
      display = `[${m.map(fmt).join(', ')}]`;
      break;
    }
    case 'timecode': {
      const t = r.u32();
      r.u32();
      const bcd = (v: number) => ((v >> 4) & 0xf) * 10 + (v & 0xf);
      value = t;
      const pad = (n: number) => String(n).padStart(2, '0');
      display = `${pad(bcd((t >> 24) & 0x3f))}:${pad(bcd((t >> 16) & 0x7f))}:${pad(bcd((t >> 8) & 0x7f))}:${pad(bcd(t & 0x3f))}`;
      break;
    }
    case 'preview': {
      const w = r.u32(), h = r.u32();
      value = [w, h];
      display = `${w}×${h} preview`;
      break;
    }
    default:
      value = null;
      display = `<${type}, ${size} bytes>`;
  }
  if (r.offset > end) throw new Error('Truncated EXR attribute');
  r.offset = end;
  return { value, display };
}

function readOneHeader(r: Reader): RawPart | null {
  const attrs: ExrAttribute[] = [];
  const values = new Map<string, unknown>();
  let chlist: [number, number] = [0, 0];
  for (;;) {
    const start = r.offset;
    const name = r.cstr();
    if (name === '') break;
    const type = r.cstr();
    const size = r.i32();
    const { value, display } = readAttributeValue(r, type, size);
    attrs.push({ name, type, display });
    values.set(name, value);
    if (name === 'channels') chlist = [start, r.offset];
  }
  return attrs.length ? { attrs, values, chlist } : null;
}

export interface ExrFileLayout {
  parts: ExrPart[];
  multiPart: boolean;
  deep: boolean;
  /** Byte offset just past the last header, where the chunk offset tables begin. */
  headersEnd: number;
  /** Byte range of each part's `channels` attribute (name through value). */
  chlistRanges: [number, number][];
  /** Per part, from the `chunkCount` attribute (required for multi-part and deep files). */
  chunkCounts: (number | undefined)[];
}

export function parseExrHeaders(buffer: ArrayBuffer): ExrPart[] {
  return parseExrLayout(buffer).parts;
}

export function parseExrLayout(buffer: ArrayBuffer): ExrFileLayout {
  try {
    return parseLayout(buffer);
  } catch (e) {
    // Reading past the end of the buffer.
    if (e instanceof RangeError) throw new Error('The file ends inside its header, or the header is damaged');
    throw e;
  }
}

function parseLayout(buffer: ArrayBuffer): ExrFileLayout {
  const view = new DataView(buffer);
  if (buffer.byteLength < 8 || view.getUint32(0, true) !== 20000630) {
    throw new Error('Not an OpenEXR file (bad magic number)');
  }
  const flags = view.getUint8(5);
  const tiled = !!(flags & 0x02);
  const deep = !!(flags & 0x08);
  const multiPart = !!(flags & 0x10);
  const r = new Reader(view, new Uint8Array(buffer));
  r.offset = 8;

  const raw: RawPart[] = [];
  if (multiPart) {
    for (;;) {
      const part = readOneHeader(r);
      if (!part) break;
      raw.push(part);
    }
  } else {
    const part = readOneHeader(r);
    if (part) raw.push(part);
  }

  const parts = raw.map((p, index): ExrPart => {
    const v = p.values;
    const type = v.get('type') as string | undefined;
    return {
      index,
      name: v.get('name') as string | undefined,
      type,
      compression: (v.get('compression') as string) ?? 'NONE',
      channels: (v.get('channels') as ExrChannel[]) ?? [],
      dataWindow: (v.get('dataWindow') as [number, number, number, number]) ?? [0, 0, 0, 0],
      displayWindow: (v.get('displayWindow') as [number, number, number, number]) ?? [0, 0, 0, 0],
      tiled: type ? type === 'tiledimage' || type === 'deeptile' : tiled && !deep,
      tiles: v.get('tiles') as ExrPart['tiles'],
      deep: type ? type.startsWith('deep') : deep,
      chromaticities: v.get('chromaticities') as number[] | undefined,
      pixelAspect: v.get('pixelAspectRatio') === 1 ? undefined : (v.get('pixelAspectRatio') as number | undefined),
      attributes: p.attrs,
      layers: listLayers((v.get('channels') as ExrChannel[]) ?? []),
    };
  });
  return {
    parts,
    multiPart,
    deep,
    headersEnd: r.offset,
    chlistRanges: raw.map((p) => p.chlist),
    chunkCounts: raw.map((p) => p.values.get('chunkCount') as number | undefined),
  };
}

// ---------- layers ----------

const suffixOf = (name: string) => name.slice(name.lastIndexOf('.') + 1);
const prefixOf = (name: string) => name.slice(0, name.lastIndexOf('.') + 1);

/**
 * Groups channels into viewable layers: RGB(A) sets and luminance/chroma sets sharing a
 * prefix (e.g. "diffuse.R/G/B"), plus every remaining channel on its own.
 */
export function listLayers(channels: ExrChannel[]): ExrLayer[] {
  const names = new Set(channels.map((c) => c.name));
  const used = new Set<string>();
  const layers: ExrLayer[] = [];
  const prefixes = [...new Set(channels.map((c) => prefixOf(c.name)))];
  for (const p of prefixes) {
    const label = p ? p.slice(0, -1) : '';
    if (['R', 'G', 'B'].every((s) => names.has(p + s))) {
      const map: Record<string, string> = { [p + 'R']: 'R', [p + 'G']: 'G', [p + 'B']: 'B' };
      if (names.has(p + 'A')) map[p + 'A'] = 'A';
      const kind = map[p + 'A'] ? 'RGBA' : 'RGB';
      layers.push({ id: `rgb:${p}`, label: label ? `${label} (${kind})` : kind, map, data: label ? kindOfParts(label.split('.')) : undefined });
      Object.keys(map).forEach((n) => used.add(n));
    } else if (['Y', 'RY', 'BY'].every((s) => names.has(p + s))) {
      const map: Record<string, string> = { [p + 'Y']: 'Y', [p + 'RY']: 'RY', [p + 'BY']: 'BY' };
      if (names.has(p + 'A')) map[p + 'A'] = 'A';
      layers.push({ id: `yc:${p}`, label: label ? `${label} (YC)` : 'Y/C', map });
      Object.keys(map).forEach((n) => used.add(n));
    }
  }
  for (const c of channels) {
    if (used.has(c.name)) continue;
    layers.push({ id: `ch:${c.name}`, label: c.name, map: { [c.name]: 'Y' }, single: true, data: singleKind(c.name, names) });
  }
  // Prefer the un-prefixed RGB layer as the default.
  layers.sort((a, b) => rank(a) - rank(b));
  return layers;
}

/**
 * Names that mark data rather than light, matched against each word of a channel name's parts
 * after dropping a "VRay" prefix and "world" / "camera" affixes (VRayZDepth, Pworld, Nworld).
 */
const DATA_KINDS: [RegExp, string][] = [
  [/^(z|zback|depth|zdepth|pz|distance)$/, 'depth'],
  [/^(n|nn|ng|ns|(bump)?normals?)$/, 'normals'],
  [/^(p|pref|position|wp)$/, 'positions'],
  [/^(motion(vectors?)?|mv|vel|velocity|vector|forward|backward)$/, 'motion vectors'],
  [/^disparity/, 'disparity'],
  [/^(uvs?|st)$/, 'texture coordinates'],
  [/^(id|objectid|materialid|renderid|indexob|indexma)$|^crypto/, 'IDs'],
  [/^a$/, 'alpha coverage'],
  [/^(mask|matte)$/, 'mask'],
];
function kindOfWord(word: string): string | undefined {
  const w = word.toLowerCase().replace(/^vray/, '').replace(/^(world|camera)|(world|camera)$/g, '');
  for (const [re, kind] of DATA_KINDS) if (re.test(w)) return kind;
  return undefined;
}
/** The data kind of the first part (and then word) that names one: "Denoising Normal" → normals. */
function kindOfParts(parts: string[]): string | undefined {
  for (const p of parts) {
    const k = kindOfWord(p) ?? p.split(/[\s_-]+/).map(kindOfWord).find(Boolean);
    if (k) return k;
  }
  return undefined;
}
/**
 * A single channel's data kind: from its prefix first ("Denoising Normal.Z" is a normal, not a
 * depth), then its own last part ("Z", "depth", "A"). A bare Z next to X and Y is a coordinate.
 */
function singleKind(name: string, names: Set<string>): string | undefined {
  const parts = name.split('.');
  const last = parts.pop()!;
  const fromPrefix = kindOfParts(parts);
  if (fromPrefix) return fromPrefix;
  const prefix = parts.length ? parts.join('.') + '.' : '';
  if (last.toLowerCase() === 'z' && names.has(prefix + 'X') && names.has(prefix + 'Y')) return undefined;
  return kindOfParts([last]);
}

const rank = (l: ExrLayer) => (l.id === 'rgb:' ? 0 : l.id === 'yc:' ? 1 : l.single ? 3 : 2);

/**
 * Returns a copy of the file in which the chosen layer's channels are renamed to the
 * plain R/G/B/A (or Y) names the pixel decoder understands. Other channels get names that
 * keep their suffix (DWA compression classifies channels by suffix). Chunk offset tables
 * that the decoder reads are shifted by the change in header size.
 */
export function remapLayer(buffer: ArrayBuffer, layout: ExrFileLayout, partIndex: number, layer: ExrLayer): ArrayBuffer {
  const part = layout.parts[partIndex];
  const identity = part.channels.every((c) => (layer.map[c.name] ?? c.name) === c.name) &&
    part.channels.every((c) => layer.map[c.name] || !['R', 'G', 'B', 'A', 'Y', 'RY', 'BY'].includes(c.name));
  if (identity) return buffer;

  const src = new Uint8Array(buffer);
  const [start, end] = layout.chlistRanges[partIndex];
  const enc = new TextEncoder();

  // Rebuild the chlist value, copying each channel's 16 bytes of type/sampling data.
  const chunks: Uint8Array[] = [];
  let p = start;
  while (src[p] !== 0) p++; // attribute name
  p++;
  while (src[p] !== 0) p++; // attribute type
  p += 1 + 4; // NUL + size
  let i = 0;
  while (src[p] !== 0) {
    let q = p;
    while (src[q] !== 0) q++;
    const name = new TextDecoder().decode(src.subarray(p, q));
    const newName = layer.map[name] ?? `${i}.${suffixOf(name)}`;
    chunks.push(enc.encode(newName), new Uint8Array([0]), src.subarray(q + 1, q + 17));
    p = q + 17;
    i++;
  }
  chunks.push(new Uint8Array([0]));
  const valueLen = chunks.reduce((n, c) => n + c.length, 0);
  const head = enc.encode('channels\0chlist\0');
  const attr = new Uint8Array(head.length + 4 + valueLen);
  attr.set(head, 0);
  new DataView(attr.buffer).setInt32(head.length, valueLen, true);
  let o = head.length + 4;
  for (const c of chunks) {
    attr.set(c, o);
    o += c.length;
  }

  const delta = attr.length - (end - start);
  const out = new Uint8Array(src.length + delta);
  out.set(src.subarray(0, start), 0);
  out.set(attr, start);
  out.set(src.subarray(end), start + attr.length);

  // The decoder reads offset tables for multi-part and deep files; shift them.
  if (layout.multiPart || layout.deep) {
    const view = new DataView(out.buffer);
    const total = layout.chunkCounts.reduce<number>((n, c) => n + (c ?? 0), 0);
    let t = layout.headersEnd + delta;
    for (let k = 0; k < total; k++, t += 8) {
      view.setBigUint64(t, view.getBigUint64(t, true) + BigInt(delta), true);
    }
  }
  return out.buffer;
}

/** Rec.709 / sRGB primaries with D65 white, the OpenEXR default. */
export const REC709_CHROMATICITIES = [0.64, 0.33, 0.3, 0.6, 0.15, 0.06, 0.3127, 0.329];

/** CIE XYZ files use degenerate "primaries" (1,0), (0,1), (0,0): R, G, B already are X, Y, Z. */
export const isXyz = (c: number[]) => c[0] === 1 && c[1] === 0 && c[2] === 0 && c[3] === 1 && c[4] === 0 && c[5] === 0;

/**
 * RGB → XYZ (rows X, Y, Z) for the given chromaticities, scaled so RGB (1, 1, 1) is the white
 * point with Y = 1. Null when the primaries are degenerate.
 */
export function rgbToXyz(chroma: number[]): number[][] | null {
  const [rx, ry, gx, gy, bx, by, wx, wy] = chroma;
  // Columns: XYZ of each primary with Y = 1.
  const m = [
    [rx / ry, gx / gy, bx / by],
    [1, 1, 1],
    [(1 - rx - ry) / ry, (1 - gx - gy) / gy, (1 - bx - by) / by],
  ];
  const w = [wx / wy, 1, (1 - wx - wy) / wy];
  const inv = invert3(m);
  if (!inv) return null;
  const s = [0, 1, 2].map((i) => inv[i][0] * w[0] + inv[i][1] * w[1] + inv[i][2] * w[2]);
  if (s.some((x) => !Number.isFinite(x))) return null;
  return m.map((row) => row.map((v, j) => v * s[j]));
}

/** Whether the chromaticities give a usable RGB → XYZ (CIE XYZ files count). */
export const usableChromaticities = (c: number[]) => isXyz(c) || rgbToXyz(c) !== null;

/**
 * Luminance weights (the Y row of the RGB→XYZ matrix) for the given chromaticities.
 */
export function lumaWeights(chroma: number[] = REC709_CHROMATICITIES): [number, number, number] {
  if (isXyz(chroma)) return [0, 1, 0];
  const m = rgbToXyz(chroma);
  return m ? [m[1][0], m[1][1], m[1][2]] : [0.2126, 0.7152, 0.0722];
}

export const mul3 = (a: number[][], b: number[][]) => a.map((row) => [0, 1, 2].map((j) => row[0] * b[0][j] + row[1] * b[1][j] + row[2] * b[2][j]));
const IDENTITY = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
/** Bradford cone-response matrix (XYZ → sharpened LMS). */
const BRADFORD = [
  [0.8951, 0.2664, -0.1614],
  [-0.7502, 1.7135, 0.0367],
  [0.0389, -0.0685, 1.0296],
];
const whiteXyz = (x: number, y: number) => [x / y, 1, (1 - x - y) / y];
export const D65_XY: [number, number] = [0.3127, 0.329];
/** Whether the white point is D65 (to the 4 decimals Rec.709 states it with). */
export const isD65White = (c: number[]) => Math.abs(c[6] - D65_XY[0]) < 1e-4 && Math.abs(c[7] - D65_XY[1]) < 1e-4;

/** Bradford chromatic adaptation (XYZ → XYZ) from one white to another, both as XYZ with Y = 1. */
export function bradford(from: number[], to: number[]): number[][] {
  const lms = (xyz: number[]) => BRADFORD.map((r) => r[0] * xyz[0] + r[1] * xyz[1] + r[2] * xyz[2]);
  const a = lms(from), b = lms(to);
  const scale = [0, 1, 2].map((i) => [0, 1, 2].map((j) => (i === j ? b[i] / a[i] : 0)));
  return mul3(invert3(BRADFORD)!, mul3(scale, BRADFORD));
}

/**
 * File RGB → linear Rec.709 RGB (sRGB primaries, D65 white), row-major, for showing the image on
 * an sRGB canvas: RGB → XYZ from the file's chromaticities, a Bradford adaptation from the file's
 * white to D65, then XYZ → Rec.709. CIE XYZ files are converted without adaptation (their white
 * is not a scene white). Null when no conversion is needed or the chromaticities are unusable.
 */
export function displayMatrix(chroma?: number[]): number[] | null {
  if (!chroma) return null;
  const toXyz = isXyz(chroma) ? IDENTITY : rgbToXyz(chroma);
  if (!toXyz) return null;
  // A white within rounding of D65 needs no adaptation; Rec.709 is then built on the file's own
  // white, so that white still maps to R = G = B exactly.
  const sameWhite = !isXyz(chroma) && isD65White(chroma);
  const target = sameWhite ? [...REC709_CHROMATICITIES.slice(0, 6), chroma[6], chroma[7]] : REC709_CHROMATICITIES;
  const to709 = invert3(rgbToXyz(target)!);
  if (!to709) return null;
  const cat = isXyz(chroma) || sameWhite ? IDENTITY : bradford(whiteXyz(chroma[6], chroma[7]), whiteXyz(...D65_XY));
  const m = mul3(to709, mul3(cat, toXyz));
  if (m.flat().some((v) => !Number.isFinite(v))) return null;
  // Rec.709 files come out as the identity (up to rounding): no conversion.
  if (m.every((row, i) => row.every((v, j) => Math.abs(v - (i === j ? 1 : 0)) < 1e-5))) return null;
  return m.flat();
}

export function invert3(m: number[][]): number[][] | null {
  const [a, b, c] = m[0], [d, e, f] = m[1], [g, h, i] = m[2];
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
  const det = a * A + b * B + c * C;
  if (Math.abs(det) < 1e-12) return null;
  const k = 1 / det;
  return [
    [A * k, -(b * i - c * h) * k, (b * f - c * e) * k],
    [B * k, (a * i - c * g) * k, -(a * f - c * d) * k],
    [C * k, -(a * h - b * g) * k, (a * e - b * d) * k],
  ];
}
