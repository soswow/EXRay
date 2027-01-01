import { FloatType } from 'three';
import { EXRLoader } from 'three/examples/jsm/loaders/EXRLoader.js';
import { displayMatrix, lumaWeights, parseExrLayout, pixelTypeName, remapLayer } from './exr-header';
import { canDecodeNatively, decodeNative } from './exr-decode';
import { HistogramAccumulator } from './histogram';
import { unpackRgb } from './highlights';
import { decodeRaw, isExr, releaseRaw } from './raw-decode';
import type { ChannelHistogram, ChannelKey, DecodedImage, ExrPart, RawModeId, ReleaseRaw, WorkerRequest, WorkerResponse } from './types';

// Typed view of the worker global, without pulling the WebWorker lib into the DOM build.
const ctx = self as unknown as {
  postMessage(message: WorkerResponse, transfer?: Transferable[]): void;
  onmessage: ((e: MessageEvent<WorkerRequest | ReleaseRaw>) => void) | null;
};

ctx.onmessage = async (e) => {
  const req = e.data;
  if (req.type === 'releaseRaw') return releaseRaw();
  try {
    const image = await decode(req);
    const transfer: Transferable[] = [image.data.buffer];
    if (image.raw) transfer.push(image.raw.dn.buffer);
    if (image.raw?.clipped?.plane) transfer.push(image.raw.clipped.plane.buffer);
    for (const h of [...Object.values(image.histograms), ...Object.values(image.recorded ?? {})]) {
      transfer.push(h.bins.buffer);
      if (h.negBins) transfer.push(h.negBins.buffer);
    }
    ctx.postMessage({ type: 'result', id: req.id, image }, transfer);
  } catch (err) {
    ctx.postMessage({ type: 'error', id: req.id, message: err instanceof Error ? err.message : String(err) });
  }
};

async function decode(req: WorkerRequest): Promise<DecodedImage> {
  const { buffer, name, part, layer: layerId, maxTextureSize } = req;
  if (!isExr(buffer)) return decodeRawImage(req);
  const layout = parseExrLayout(buffer);
  const parts = layout.parts;
  const header: ExrPart | undefined = parts[part];
  if (!header) throw new Error(`File has no part ${part}`);
  // Reject an undisplayable data window before allocating the RGBA32F buffer.
  const [x0, y0, x1, y1] = header.dataWindow;
  const w = x1 - x0 + 1, h = y1 - y0 + 1;
  if (w > maxTextureSize || h > maxTextureSize) {
    throw new Error(`Image is ${w}×${h}, but this GPU's texture limit is ${maxTextureSize}px`);
  }
  if (header.compression.startsWith('HTJ2K')) {
    throw new Error(`${header.compression} compression isn't supported by the decoder yet`);
  }
  const subsampled = header.channels.filter((c) => c.xSampling !== 1 || c.ySampling !== 1);
  if (subsampled.length && !header.compression.startsWith('B44')) {
    throw new Error(
      `Subsampled channels (${subsampled.map((c) => `${c.name} ${c.xSampling}×${c.ySampling}`).join(', ')}) ` +
        `with ${header.compression} compression aren't supported by the decoder yet`,
    );
  }
  const layer = header.layers.find((l) => l.id === layerId) ?? header.layers[0];
  if (!layer) throw new Error('This part has no channels');
  const targets = new Set(Object.values(layer.map));
  const hasAlpha = targets.has('A');
  const luminanceOnly = !targets.has('R') && !targets.has('RY');
  const dataKind = layer.data ?? null;

  const t0 = performance.now();
  let data: Float32Array, width: number, height: number;
  let missing: DecodedImage['missing'] = null, rounded = 0;
  if (canDecodeNatively(header, layer)) {
    ({ data, width, height, missing, rounded } = await decodeNative(buffer, layout, part, layer));
  } else {
    // EXRLoader reads every channel with one pixel type and treats UINT as 0 bytes wide.
    const types = new Set(header.channels.map((c) => c.pixelType));
    if (types.size > 1 || types.has(0)) {
      if (header.deep) throw new Error("Deep images (several samples per pixel) whose channels have different pixel types aren't supported yet");
      throw new Error(
        `Channels with mixed pixel types (${[...types].map(pixelTypeName).join(', ')}) ` +
          `in ${header.compression} files aren't supported by the decoder yet`,
      );
    }
    const loader = new EXRLoader();
    loader.setDataType(FloatType);
    loader.setPart(part);
    const tex = loader.parse(remapLayer(buffer, layout, part, layer));
    data = tex.data as unknown as Float32Array;
    width = tex.width as number;
    height = tex.height as number;
  }
  const t1 = performance.now();
  const weights = lumaWeights(header.chromaticities);
  const histograms = buildHistograms(data, width * height, weights);
  const t2 = performance.now();

  return {
    name,
    byteSize: buffer.byteLength,
    width,
    height,
    data,
    hasAlpha,
    luminanceOnly,
    single: layer.single ? Object.keys(layer.map)[0] : null,
    dataKind,
    part,
    layer: layer.id,
    parts,
    lumaWeights: weights,
    // A single channel is shown as gray, and data has no primaries: nothing to convert.
    displayMatrix: luminanceOnly || dataKind ? null : displayMatrix(header.chromaticities),
    histograms,
    missing,
    rounded,
    timings: { decodeMs: t1 - t0, histMs: t2 - t1 },
  };
}

async function decodeRawImage({ buffer, name, fileId, layer, rawOptions }: WorkerRequest): Promise<DecodedImage> {
  const mode = (layer as RawModeId | undefined) ?? 'wb';
  const t0 = performance.now();
  const r = await decodeRaw(buffer, fileId, mode, rawOptions);
  const t1 = performance.now();
  const pixels = r.width * r.height, { clipped } = r.raw;
  const { histograms, recorded } = clipped?.plane
    ? buildDrawnHistograms(r.data, pixels, r.lumaWeights, clipped.plane, clipped.matrix, r.photositeHistograms)
    : { histograms: buildHistograms(r.data, pixels, r.lumaWeights, r.photositeHistograms), recorded: undefined };
  const t2 = performance.now();
  return {
    name,
    byteSize: buffer.byteLength,
    width: r.width,
    height: r.height,
    data: r.data,
    hasAlpha: false,
    luminanceOnly: false,
    single: null,
    dataKind: null,
    part: 0,
    layer: r.raw.mode, // not always the one asked for
    parts: [],
    lumaWeights: r.lumaWeights,
    displayMatrix: null,
    histograms,
    recorded,
    timings: { decodeMs: t1 - t0, histMs: t2 - t1 },
    raw: r.raw,
  };
}


/**
 * Histograms for R, G, B and luminance. Luminance is computed in chunks to bound memory.
 * `rgb` supplies ready-made R/G/B histograms (RAW photosites) instead of reading them from `data`.
 */
function buildHistograms(
  data: Float32Array,
  pixels: number,
  w: [number, number, number],
  rgb?: { R: ChannelHistogram; G: ChannelHistogram; B: ChannelHistogram },
): Record<ChannelKey, ChannelHistogram> {
  const u32 = new Uint32Array(data.buffer, data.byteOffset, data.length);
  const acc = { R: new HistogramAccumulator(), G: new HistogramAccumulator(), B: new HistogramAccumulator(), L: new HistogramAccumulator() };
  if (!rgb) {
    acc.R.add(data, u32, 0, 4, pixels);
    acc.G.add(data, u32, 1, 4, pixels);
    acc.B.add(data, u32, 2, 4, pixels);
  }

  const CHUNK = 1 << 16;
  const lum = new Float32Array(CHUNK);
  const lumBits = new Uint32Array(lum.buffer);
  for (let p = 0; p < pixels; p += CHUNK) {
    const n = Math.min(CHUNK, pixels - p);
    for (let j = 0; j < n; j++) {
      const i = (p + j) * 4;
      lum[j] = w[0] * data[i] + w[1] * data[i + 1] + w[2] * data[i + 2];
    }
    acc.L.add(lum, lumBits, 0, 1, n);
  }
  return rgb ? { ...rgb, L: acc.L.result() } : { R: acc.R.result(), G: acc.G.result(), B: acc.B.result(), L: acc.L.result() };
}

/**
 * The same for a RAW image with highlights that aren't drawn as recorded (`plane`, see RawClipped): one
 * set of histograms of what is drawn and one of the recorded values. Photosites (`rgb`) have only the
 * recorded ones, as a rebuilt pixel isn't a photosite. Most pixels are in both sets, and are counted once.
 */
function buildDrawnHistograms(
  data: Float32Array,
  pixels: number,
  w: [number, number, number],
  plane: Uint32Array,
  m: number[] | null,
  rgb?: { R: ChannelHistogram; G: ChannelHistogram; B: ChannelHistogram },
): { histograms: Record<ChannelKey, ChannelHistogram>; recorded: Partial<Record<ChannelKey, ChannelHistogram>> } {
  const CHUNK = 1 << 16, keys: ChannelKey[] = rgb ? ['L'] : ['R', 'G', 'B', 'L'];
  // Values that are drawn as recorded, recorded values that aren't drawn, and what is drawn instead.
  const sets = [0, 1, 2].map(() => keys.map(() => {
    const values = new Float32Array(CHUNK);
    return { values, bits: new Uint32Array(values.buffer), acc: new HistogramAccumulator() };
  }));
  const [kept, hidden, drawn] = sets;
  const put = (set: typeof kept, j: number, r: number, g: number, b: number) => {
    const y = w[0] * r + w[1] * g + w[2] * b;
    if (rgb) set[0].values[j] = y;
    else {
      set[0].values[j] = r;
      set[1].values[j] = g;
      set[2].values[j] = b;
      set[3].values[j] = y;
    }
  };
  for (let p = 0; p < pixels; p += CHUNK) {
    const end = Math.min(pixels, p + CHUNK);
    let same = 0, other = 0;
    for (let q = p; q < end; q++) {
      const i = q * 4, packed = plane[q];
      if (!packed) {
        put(kept, same++, data[i], data[i + 1], data[i + 2]);
        continue;
      }
      put(hidden, other, data[i], data[i + 1], data[i + 2]);
      const [r, g, b] = unpackRgb(packed);
      if (m) put(drawn, other, m[0] * r + m[1] * g + m[2] * b, m[3] * r + m[4] * g + m[5] * b, m[6] * r + m[7] * g + m[8] * b);
      else put(drawn, other, r, g, b);
      other++;
    }
    for (const c of kept) c.acc.add(c.values, c.bits, 0, 1, same);
    for (const c of [...hidden, ...drawn]) c.acc.add(c.values, c.bits, 0, 1, other);
  }
  const result = (set: typeof kept) => Object.fromEntries(keys.map((k, c) => [k, set[c].acc.merge(kept[c].acc).result()]));
  return { histograms: { ...rgb, ...result(drawn) } as Record<ChannelKey, ChannelHistogram>, recorded: result(hidden) };
}
