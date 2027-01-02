import { FloatType } from 'three';
import { EXRLoader } from 'three/examples/jsm/loaders/EXRLoader.js';
import { displayMatrix, lumaWeights, parseExrLayout, pixelTypeName, remapLayer } from './exr-header';
import { canDecodeNatively, decodeNative } from './exr-decode';
import { buildHistograms } from './image-histograms';
import { decodeRaw, isExr, releaseRaw } from './raw-decode';
import type { DecodedImage, ExrPart, RawModeId, ReleaseRaw, WorkerRequest, WorkerResponse } from './types';

// Typed view of the worker global, without pulling the WebWorker lib into the DOM build.
const ctx = self as unknown as {
  postMessage(message: WorkerResponse, transfer?: Transferable[]): void;
  onmessage: ((e: MessageEvent<WorkerRequest | ReleaseRaw>) => void) | null;
};

/** The last image asked for. The page ignores the answers to earlier requests. */
let latest = 0;
/** Lets messages in that arrived during a calculation. */
const nextTask = () => new Promise((resolve) => setTimeout(resolve));

ctx.onmessage = async (e) => {
  const req = e.data;
  if (req.type === 'releaseRaw') return releaseRaw();
  latest = req.id;
  try {
    if (!req.buffer || !isExr(req.buffer)) return await developRaw(req);
    const image = await decode(req, req.buffer);
    const transfer: Transferable[] = [image.data.buffer];
    for (const h of Object.values(image.histograms)) {
      transfer.push(h.bins.buffer);
      if (h.negBins) transfer.push(h.negBins.buffer);
    }
    ctx.postMessage({ type: 'result', id: req.id, image }, transfer);
  } catch (err) {
    ctx.postMessage({ type: 'error', id: req.id, message: err instanceof Error ? err.message : String(err) });
  }
};

/** Answers with the image, twice if the highlights follow later. */
async function developRaw(req: WorkerRequest) {
  // Several settings changed in a row: only the last one counts.
  if (!req.buffer) {
    await nextTask();
    if (req.id !== latest) return;
  }
  const first = await decodeRawImage(req);
  if (!first) return ctx.postMessage({ type: 'needFile', id: req.id });
  const { keys, clipped, timings } = first.image.raw!;
  ctx.postMessage({ type: 'result', id: req.id, image: first.image }, first.transfer);
  if (!clipped?.pending) return;
  await nextTask();
  if (req.id !== latest) return;
  const last = await decodeRawImage({ ...req, have: keys, preview: false });
  if (!last) return ctx.postMessage({ type: 'needFile', id: req.id });
  const { image } = last, raw = image.raw!;
  image.timings = { decodeMs: first.image.timings.decodeMs + image.timings.decodeMs, histMs: first.image.timings.histMs + image.timings.histMs };
  raw.timings = { unpackMs: timings.unpackMs, developMs: timings.developMs + raw.timings.developMs };
  ctx.postMessage({ type: 'result', id: req.id, image }, last.transfer);
}

async function decode(req: WorkerRequest, buffer: ArrayBuffer): Promise<DecodedImage> {
  const { name, part, layer: layerId, maxTextureSize } = req;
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

/** Null if the file is needed for this. */
async function decodeRawImage({ buffer, name, fileId, layer, rawOptions, have, preview }: WorkerRequest): Promise<{ image: DecodedImage; transfer: Transferable[] } | null> {
  const mode = (layer as RawModeId | undefined) ?? 'wb';
  const t0 = performance.now();
  const r = await decodeRaw(buffer, fileId, mode, rawOptions, have, preview);
  if (!r) return null;
  const image: DecodedImage = {
    name,
    byteSize: r.byteSize,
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
    histograms: r.histograms,
    recorded: r.recorded,
    timings: { decodeMs: performance.now() - t0 - r.histMs, histMs: r.histMs },
    raw: r.raw,
  };
  return { image, transfer: r.transfer };
}
