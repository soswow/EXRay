import './style.css';
import { COLORMAPS, colormapCss, colormapLut, type ColormapId } from './colormaps';
import { CLIP_COLORS, clampWindow, LOG_OF, rgbToScreen, TRANSFERS, type DisplayMode, type DisplayParams, type LogOf, type Transfer, type ViewChannel } from './display';
import { isD65White, isXyz, pixelTypeName, usableChromaticities } from './exr-header';
import { fmtBytes, fmtLevel, fmtLinear, fmtRange, fmtValue, escapeHtml, fmtDigits, fmtStored, STORED_WIDTH, fromStops, gridCeil, gridFloor, inputToValue, rawReadout, setRawReadout, valueToInput, SHOW_STOPS } from './format';
import { percentile } from './histogram';
import { HistogramView, type CountPer, type HistMarker, type XScale, type YScale } from './histogram-view';
import { Picker } from './picker';
import { Renderer, type HoverRanges } from './renderer';
import { RAW_MODES, type ChannelHistogram, type ChannelKey, type ChannelStats, type RawModeId, type DecodedImage, type LevelCandidate, type RawImage, type RawOptions, type WorkerRequest, type WorkerResponse } from './types';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

// ---------- saved settings ----------

/** The choices the user makes in the UI, kept in localStorage so they survive a reload. */
const SETTINGS_KEY = 'exray:settings';
const saved: Record<string, unknown> = (() => {
  try {
    const s = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}');
    return s && typeof s === 'object' ? s : {};
  } catch {
    return {};
  }
})();
const oneOf = <T extends string>(values: readonly T[]) => (v: unknown): v is T => values.includes(v as T);
const isBool = (v: unknown): v is boolean => typeof v === 'boolean';
/** The saved value for `key` if it is still a valid choice, else `fallback`. */
const pick = <T,>(key: string, ok: (v: unknown) => v is T, fallback: T): T => (ok(saved[key]) ? saved[key] : fallback);

// ---------- state ----------

const params: DisplayParams = {
  mode: pick('mode', oneOf<DisplayMode>(['log', 'linear', 'false']), 'log'),
  channel: pick('channel', oneOf<ViewChannel>(['rgb', 'l', 'r', 'g', 'b', 'a']), 'rgb'),
  lo: 2 ** (SHOW_STOPS ? fromStops(-6) : -8),
  hi: 2 ** (SHOW_STOPS ? fromStops(6) : 4),
  minPos: 2 ** -8,
  colormap: pick('colormap', oneOf(Object.keys(COLORMAPS) as ColormapId[]), 'turbo'),
  transfer: pick('transfer', oneOf(TRANSFERS.map((t) => t.id)), 'srgb'),
  blackPoint: pick('blackPoint', isBool, false),
  logOf: pick('logOf', oneOf(LOG_OF.map((t) => t.id)), 'channel'),
  bands: pick('bands', isBool, false),
  clip: pick('clip', isBool, true),
  isolate: pick('isolate', isBool, false),
};

let image: DecodedImage | null = null;
/** Re-reads the current file so another part or layer can be decoded. */
let reload: ((part: number, layer?: string) => Promise<void>) | null = null;
/** RAW: which black/white levels and sensor area to use; empty means the defaults. */
let rawOptions: Partial<RawOptions> = {};
/** CSS px per image px, and CSS px offset of the image's top-left corner. */
const view = { scale: 1, x: 0, y: 0 };
/** Values hovered on the histogram, per curve shown: the image highlights pixels that have them. */
let hover: HoverRanges | null = null;
/** RAW sensor view: the mosaic of photosites, the demosaiced image, or the mosaic once zoomed in. */
type SensorView = 'auto' | 'demosaic' | 'mosaic';
let sensorView: SensorView = pick('sensor', oneOf<SensorView>(['auto', 'mosaic', 'demosaic']), 'auto');
/** CSS px per photosite at which 'auto' switches to the mosaic. */
const MOSAIC_ZOOM = 4;
/** RAW: the mode a newly opened RAW file is decoded in (the last one picked). */
// Only a mode the user picked is saved (as rawModeChosen). The older `rawMode` key was written
// on every visit, so it can't tell a choice from the old default and is ignored.
let rawModeChosen: RawModeId | null = pick('rawModeChosen', oneOf(RAW_MODES.map((m) => m.id)), null);
let rawMode: RawModeId = rawModeChosen ?? 'wb';
/** How a newly opened image's window is set: the last of Auto / Full that was pressed. */
type WindowFit = 'auto' | 'full';
let windowFit: WindowFit = pick('windowFit', oneOf<WindowFit>(['auto', 'full']), 'auto');
/** The sensor view asks for the mosaic (always, or because the image is zoomed in far enough). */
const mosaicWanted = () => !!image?.raw && image.raw.kind === 'cfa' && (sensorView === 'mosaic' || (sensorView === 'auto' && view.scale >= MOSAIC_ZOOM));
/**
 * Why the demosaiced image is shown although the mosaic is wanted, or null. A single photosite
 * has no luminance, and no Rec.709 R/G/B either (those mix all three camera channels).
 */
const mosaicBlocked = () =>
  params.channel === 'l' ? 'Y needs all three channels'
  : params.channel === 'rgb' && params.mode === 'log' && params.logOf === 'luminance' ? 'log₂ of Y needs all three channels'
  : image?.raw?.mode === '709' && 'rgb'.includes(params.channel) && params.channel.length === 1 ? 'Rec.709 channels mix all three camera channels'
  : null;
const mosaicShown = () => mosaicWanted() && !mosaicBlocked();

/** The gray channel's name: a single-channel layer's own ("Z", "N.x"), else Y (luminance). */
const grayName = (img: DecodedImage) => (img.single && (img.dataKind || !/(^|\.)Y$/.test(img.single)) ? img.single : 'Y');
/** Data with three channels (normals, motion vectors…): no luminance, so no Y channel or curve. */
const dataRgb = (img: DecodedImage) => !!img.dataKind && !img.luminanceOnly;

/** For three-channel data, which has no luminance: the R, G and B values pooled into one histogram. */
const pooled = new WeakMap<object, ChannelHistogram>();
function pooledHistogram(img: DecodedImage): ChannelHistogram | undefined {
  if (!dataRgb(img)) return undefined;
  let p = pooled.get(img.histograms);
  if (!p) {
    const hs = (['R', 'G', 'B'] as const).map((k) => img.histograms[k]);
    const bins = new Uint32Array(hs[0].bins.length);
    for (const h of hs) for (let i = 0; i < bins.length; i++) bins[i] += h.bins[i];
    let negBins: Uint32Array | undefined;
    for (const h of hs) {
      if (!h.negBins) continue;
      negBins ??= new Uint32Array(h.negBins.length);
      for (let i = 0; i < negBins.length; i++) negBins[i] += h.negBins[i];
    }
    const s = hs.map((h) => h.stats);
    const withPos = s.filter((x) => x.pos);
    const sum = (f: (x: ChannelStats) => number) => s.reduce((a, x) => a + f(x), 0);
    p = {
      bins,
      negBins,
      stats: {
        zero: sum((x) => x.zero), neg: sum((x) => x.neg), nan: sum((x) => x.nan), inf: sum((x) => x.inf), pos: sum((x) => x.pos),
        minPos: withPos.length ? Math.min(...withPos.map((x) => x.minPos)) : 0,
        maxPos: withPos.length ? Math.max(...withPos.map((x) => x.maxPos)) : 0,
        minNeg: Math.min(...s.map((x) => x.minNeg)),
        maxNeg: s.some((x) => x.neg) ? Math.max(...s.filter((x) => x.neg).map((x) => x.maxNeg)) : 0,
      },
    };
    pooled.set(img.histograms, p);
  }
  return p;
}

/**
 * What the Auto window and the range stats are taken from: the histogram's L slot, which holds
 * luminance Y, a single channel, or for three-channel data the R, G and B values pooled.
 */
function rangeSource(img: DecodedImage): { cum: Float64Array; stats: ChannelStats; name: string } | null {
  const cum = hist.cumFor('L');
  if (!cum) return null;
  const p = pooledHistogram(img);
  return p ? { cum, stats: p.stats, name: 'value' } : { cum, stats: img.histograms.L.stats, name: img.raw ? 'Y' : grayName(img) };
}

/** Alpha coverage counts, for the note on premultiplied RGB. */
const alphaCounts = new WeakMap<object, { partial: number; zero: number; emissive: number; outside: number }>();
function alphaStats(img: DecodedImage) {
  let c = alphaCounts.get(img.data);
  if (!c) {
    c = { partial: 0, zero: 0, emissive: 0, outside: 0 };
    const d = img.data;
    for (let i = 0; i < d.length; i += 4) {
      const a = d[i + 3];
      // Within one half-float step of 1 is opaque (some files store 1 + 2⁻¹⁰).
      if (Math.abs(a - 1) <= 1 / 1024) continue;
      if (a > 0 && a < 1) c.partial++;
      else if (a < 0 || a > 1) c.outside++;
      else if (a === 0) {
        c.zero++;
        if (d[i] > 0 || d[i + 1] > 0 || d[i + 2] > 0) c.emissive++;
      }
    }
    alphaCounts.set(img.data, c);
  }
  return c;
}

// ---------- components ----------

const viewport = $('viewport');
const canvas = $<HTMLCanvasElement>('image');
let renderer: Renderer;
try {
  renderer = new Renderer(canvas);
} catch (e) {
  showError(e instanceof Error ? e.message : String(e));
  throw e;
}
renderer.setLut(colormapLut(params.colormap));

const hist = new HistogramView($<HTMLCanvasElement>('hist'), $<HTMLCanvasElement>('hist-overview'), $('hist-tip'), {
  onWindow(lo, hi) {
    setWindow(lo, hi);
    syncControls();
    requestRender();
  },
  onHover(ranges) {
    hover = ranges;
    requestRender();
  },
});
hist.display = params;
hist.yScale = pick('histY', oneOf<YScale>(['linear', 'sqrt', 'log']), hist.yScale);
// Sqrt only (the other axes count per unit of the axis). A new key: the old one was for every axis.
hist.countPer = pick('histPerSqrt', oneOf<CountPer>(['axis', 'value']), hist.countPer);
/** The x axis the user picked. EXR files show Log₂ in place of Sqrt, without forgetting the choice. */
let xScaleChosen: XScale = pick('histX', oneOf<XScale>(['log', 'linear', 'sqrt']), hist.xScale);
hist.setXScale(xScaleChosen);
const savedChannels = pick('histChannels', (v): v is ChannelKey[] => Array.isArray(v) && v.length > 0 && v.every(oneOf<ChannelKey>(['L', 'R', 'G', 'B'])), null);
if (savedChannels) hist.channels = new Set(savedChannels);
$('info').hidden = !pick('info', isBool, false);
const savedHistH = pick('histHeight', (v): v is number => typeof v === 'number' && Number.isFinite(v), null);
if (savedHistH) document.body.style.setProperty('--hist-h', `${Math.min(window.innerHeight * 0.8, Math.max(140, savedHistH))}px`);
const MIN_INFO_W = 240;
const savedInfoW = pick('infoWidth', (v): v is number => typeof v === 'number' && Number.isFinite(v), null);
if (savedInfoW) document.body.style.setProperty('--info-w', `${Math.max(MIN_INFO_W, savedInfoW)}px`);

let savedJson = JSON.stringify(saved);
function saveSettings() {
  const histH = parseFloat(document.body.style.getPropertyValue('--hist-h'));
  const infoW = parseFloat(document.body.style.getPropertyValue('--info-w'));
  const json = JSON.stringify({
    mode: params.mode,
    channel: params.channel,
    colormap: params.colormap,
    transfer: params.transfer,
    blackPoint: params.blackPoint,
    logOf: params.logOf,
    bands: params.bands,
    clip: params.clip,
    isolate: params.isolate,
    sensor: sensorView,
    rawModeChosen: rawModeChosen ?? undefined,
    windowFit,
    histX: xScaleChosen,
    histY: hist.yScale,
    histPerSqrt: hist.countPer,
    histChannels: [...hist.channels],
    info: !$('info').hidden,
    histHeight: Number.isFinite(histH) ? histH : undefined,
    infoWidth: Number.isFinite(infoW) ? infoW : undefined,
  });
  if (json === savedJson) return;
  savedJson = json;
  try {
    localStorage.setItem(SETTINGS_KEY, json);
  } catch {
    // Storage full or blocked: settings just won't persist.
  }
}
window.addEventListener('pagehide', saveSettings);

const makeWorker = () => new Worker(new URL('./decode.worker.ts', import.meta.url), { type: 'module' });
let worker = makeWorker();

// ---------- rendering ----------

let frame = 0;
function requestRender() {
  hist.redraw();
  if (frame) return;
  frame = requestAnimationFrame(() => {
    frame = 0;
    render();
    saveSettings();
  });
}

/** The display settings as drawn: three-channel data has no luminance to take the log of. */
const drawParams = (img: DecodedImage): DisplayParams => (dataRgb(img) ? { ...params, logOf: 'channel' } : params);

function render() {
  const dpr = window.devicePixelRatio || 1;
  const w = Math.round(viewport.clientWidth * dpr), h = Math.round(viewport.clientHeight * dpr);
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  if (!image) return;
  if (pointer) updateProbe(pointer);
  renderer.render(
    { scale: view.scale * dpr, offsetX: view.x * dpr, offsetY: view.y * dpr },
    drawParams(image),
    hover,
    image.lumaWeights,
    mosaicShown(),
    image.displayMatrix,
    gamutMarks(),
    image.raw?.mode !== '709',
  );
  // Mosaic and demosaiced views mark different things; zooming can switch between them.
  syncLegend();
  const raw =
    image.raw?.kind === 'cfa'
      ? `  ·  ${mosaicShown() ? `mosaic (${image.raw.pattern}${image.raw.mode === '709' ? ', camera × WB' : ''})` : mosaicWanted() ? `demosaiced: ${mosaicBlocked()}` : 'demosaiced'}`
      : '';
  $('zoom-label').textContent = `${view.scale >= 1 ? Math.round(view.scale * 100) : (view.scale * 100).toFixed(1)}%  ·  ${image.width}×${image.height}${raw}`;
}

new ResizeObserver(() => {
  // Draw now, before the browser paints: a frame later, the old picture would show stretched.
  render();
  requestRender();
}).observe(viewport);

// ---------- loading ----------

function setBusy(text: string | null) {
  $('busy').hidden = text === null;
  if (text) $('busy-text').textContent = text;
}

function showError(msg: string | null) {
  const el = $('error');
  el.hidden = msg === null;
  el.textContent = msg ?? '';
}
$('error').title = 'Click to dismiss';
$('error').addEventListener('click', () => showError(null));

function decodeInWorker(req: WorkerRequest, transfer: Transferable[] = []): Promise<DecodedImage> {
  return new Promise((resolve, reject) => {
    worker.onmessage = (e: MessageEvent<WorkerResponse>) => {
      if (e.data.id !== req.id) return; // the answer to an earlier request
      if (e.data.type === 'result') resolve(e.data.image);
      else reject(new Error(e.data.message));
    };
    worker.onerror = (e) => reject(new Error(e.message || 'Worker failed'));
    worker.postMessage(req, transfer);
  });
}

/** Counts loads, so a slower earlier one can't replace what was asked for last. */
let loads = 0;
async function load(name: string, getBuffer: () => Promise<ArrayBuffer>, part = 0, layer?: string, originalId?: number) {
  const id = ++loads;
  const keepView = originalId !== undefined;
  const fileId = originalId ?? id;
  showError(null);
  if (!keepView) rawOptions = {};
  if (!keepView && image?.raw && image.byteSize > 80 * 2 ** 20) {
    // LibRaw's WebAssembly memory never shrinks. After a very large file, a fresh worker gives
    // it back (at the cost of compiling LibRaw again, so it isn't done after every file).
    worker.terminate();
    worker = makeWorker();
  }
  setBusy(`Reading ${name}…`);
  try {
    const buffer = await getBuffer();
    if (id !== loads) return;
    setBusy(`Decoding ${name} (${fmtBytes(buffer.byteLength)})…`);
    const img = await decodeInWorker({
      type: 'decode', id, fileId, maxTextureSize: renderer.maxTextureSize, buffer, name, part, layer, rawOptions,
    }, [buffer]);
    if (id !== loads) return;
    setImage(img, keepView);
    reload = (p, l) => load(name, getBuffer, p, l, fileId);
  } catch (e) {
    if (id !== loads) return;
    showError(`Couldn't open ${name}: ${e instanceof Error ? e.message : String(e)}`);
    // The image on screen is still the previous one: the pickers must say so.
    if (image) {
      partPick.value = String(image.part);
      layerPick.value = image.layer;
      rawOptions = { ...image.raw?.options };
      if (image.raw) {
        rawMode = image.layer as RawModeId;
        renderInfo();
      }
    }
  } finally {
    if (id === loads) setBusy(null);
  }
}

function loadFile(file: File) {
  load(file.name, () => file.arrayBuffer(), 0, rawMode);
}

function loadUrl(url: string) {
  let name = url.split(/[?#]/)[0].split('/').pop() || url;
  try {
    name = decodeURIComponent(name);
  } catch {
    // A bare "%" in the name: keep it as it is.
  }
  // Keep one snapshot, just like a local File. A reload must refer to the same
  // bytes even if the remote file changes between layer or RAW mode selections.
  let source: Blob | undefined;
  load(name, async () => {
    if (!source) {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      source = await res.blob();
    }
    return source.arrayBuffer();
  }, 0, rawMode);
}

function setImage(img: DecodedImage, keepView: boolean) {
  renderer.setImage(img.width, img.height, img.data);
  renderer.setMosaic(img.raw?.kind === 'cfa' ? mosaicTable(img.width, img.height, img.raw) : null);
  const first = image === null;
  image = img;
  $('empty').hidden = true;
  $('filename').textContent = img.name;
  $('filename').title = img.name;
  document.title = `${img.name} — EXRay`;

  partPick.hidden = img.parts.length < 2;
  partPick.setItems(img.parts.map((p) => ({ id: String(p.index), label: p.name ?? `part ${p.index}` })), String(img.part));

  sensorPick.hidden = img.raw?.kind !== 'cfa';
  if (img.raw) {
    rawOptions = { ...img.raw.options };
    if (keepView && rawMode !== img.raw.mode) rawModeChosen = img.raw.mode;
    rawMode = img.raw.mode;
  }
  showRawLevels(img.raw);
  const layers = img.raw
    ? RAW_MODES.map((m) => ({ ...m, icon: m.id }))
    : (img.parts[img.part]?.layers ?? []).map((l) => ({ id: l.id, label: l.label }));
  $('layer').dataset.name = img.raw ? 'Input RGB' : 'Layer';
  layerPick.hidden = layers.length < 2;
  layerPick.setItems(layers, img.layer);
  // Offer only the channels the image has. RAW never has alpha (its alpha lane holds photosites).
  const offered = (c: ViewChannel) =>
    c === 'a' ? img.hasAlpha : c === 'l' ? !dataRgb(img) : !img.luminanceOnly || c === 'rgb';
  for (const b of channelButtons) b.hidden = !offered(b.dataset.v as ViewChannel);
  if (!offered(params.channel)) params.channel = 'rgb';
  // Say which R, G, B these are: a camera's own channels, or Rec.709 primaries.
  const rgbName = img.raw ? (img.raw.mode === '709' ? 'Rec.709 ' : 'Camera ') : '';
  // A single channel is named for itself unless it is luminance; data says what it holds.
  const grayN = grayName(img);
  const kindNote = img.dataKind ? ` (${img.dataKind})` : '';
  const yName = img.raw ? 'Luminance (Y, estimated)' : grayN === 'Y' && !img.dataKind ? 'Luminance (Y)' : `${grayN}${kindNote}`;
  // CIE XYZ files store X, Y, Z in the R, G, B channels.
  const chroma = img.raw ? undefined : img.parts[img.part]?.chromaticities;
  const xyz = !!chroma && isXyz(chroma);
  const chName = (c: string) => (xyz ? `${'XYZ'['RGB'.indexOf(c)]} (stored as ${c})` : rgbName + c);
  const shortN = grayN.slice(grayN.lastIndexOf('.') + 1);
  const shortGray = shortN.length <= 6 ? shortN : `${shortN.slice(0, 5)}…`;
  for (const b of channelButtons) {
    const v = b.dataset.v!;
    if (v === 'l') {
      b.textContent = shortGray;
      b.title = yName;
    } else if (v !== 'rgb' && v !== 'a') b.title = chName(v.toUpperCase());
  }
  const photosites = img.raw?.kind === 'cfa' && img.raw.mode !== '709' ? ' photosites (exact)' : '';
  histChannels.querySelectorAll<HTMLButtonElement>('button').forEach((b) => {
    b.title = b.dataset.v === 'L'
      ? img.raw ? 'Estimated relative luminance Y (camera RGB through rgb_cam)' : grayN === 'Y' && !img.dataKind ? 'Relative luminance Y' : `${grayN}${kindNote}`
      : `${chName(b.dataset.v ?? '')}${photosites}`;
  });
  const lBtn = histChannels.querySelector<HTMLButtonElement>('[data-v="L"]')!;
  lBtn.textContent = shortGray;
  lBtn.hidden = dataRgb(img);
  hist.lName = grayN;
  hist.lHidden = dataRgb(img);
  hist.lOnly = img.luminanceOnly;
  // A single channel has one curve: nothing to pick.
  histChannels.hidden = img.luminanceOnly;

  // RAW axis and window positions read out as green DN, on the green channel's black and white
  // level, while the values are camera channels; not in Rec.709 mode, where they are mixes, nor
  // for files LibRaw had to demosaic, whose integers are LibRaw's output, not the file's.
  const dnReadout = !!img.raw && img.raw.mode !== '709' && img.raw.fileIntegers;
  setRawReadout(img.raw ? greenLevels(img.raw) : null, dnReadout);
  if (!SHOW_STOPS) {
    const gn = img.raw?.ref.name ?? 'G';
    $('win-unit').textContent = ` ${gn} DN`;
    $('win-unit').hidden = !dnReadout;
    $('win-label').title = dnReadout
      ? `Window in ${gn} DN: the ${gn} raw integer each level stands for (black + value × ${gn} range)`
      : img.raw ? `Window in multiples of the ${gn} white level` : '';
  }
  hist.markers = img.raw ? rawMarkers(img.raw) : [];
  const of = img.raw || (grayN === 'Y' && !img.dataKind) ? 'luminance' : dataRgb(img) ? 'R, G and B values pooled' : `${grayN} values`;
  $('win-auto').title = `Fit window to the ${img.raw ? '0.001–99.999' : '0.5–99.9'}% percentiles of positive ${of} (A)`;
  // The Sqrt x axis is for RAW: it makes photon shot noise about equally wide. EXR gets Log₂ or Lin.
  $('xscale').querySelector<HTMLElement>('[data-v="sqrt"]')!.hidden = !img.raw;
  hist.setXScale(img.raw || xScaleChosen !== 'sqrt' ? xScaleChosen : 'log');
  hist.setImage(img, pooledHistogram(img));
  params.minPos = hist.dataBounds()?.minPos ?? params.minPos;
  if (!keepView || first) {
    if (windowFit === 'full') fullWindow();
    else autoWindow();
    fitImage();
  } else {
    setWindow(params.lo, params.hi, true); // the new layer may have a different range
  }
  if (img.missing) {
    const { blocks, of, pixels } = img.missing;
    showError(`${img.name} is incomplete: ${blocks.toLocaleString()} of its ${of.toLocaleString()} blocks are cut off or damaged. Their ${pixels.toLocaleString()} pixels are shown and counted as NaN.`);
  }
  syncControls(); // window inputs: the range or their units (RAW mode) may have changed
  renderInfo();
  requestRender();
}

// ---------- window ----------

/**
 * Sets the display window (values), kept inside the image's values: the low down to the lowest
 * value (0 or below where there are any), the high up to the largest.
 */
function setWindow(lo: number, hi: number, keepSpan = false) {
  [params.lo, params.hi] = clampWindow(lo, hi, hist.dataBounds(), keepSpan);
}

function autoWindow() {
  const src = image && rangeSource(image);
  if (!image || !src || !src.stats.pos) return;
  const cum = src.cum;
  // RAW: the 0.001–99.999% luminance percentiles; otherwise 0.5–99.9%.
  const [pLo, pHi] = image.raw ? [0.00001, 0.99999] : [0.005, 0.999];
  let lo = percentile(cum, pLo, src.stats);
  let hi = percentile(cum, pHi, src.stats);
  // Under a stop wide: half a stop more on each side.
  if (hi < lo * 2) {
    lo /= Math.SQRT2;
    hi *= Math.SQRT2;
  }
  // RAW windows land exactly on the percentiles; others snap outward to quarter stops.
  if (image.raw) setWindow(lo, hi);
  else setWindow(2 ** gridFloor(Math.log2(lo), 4), 2 ** gridCeil(Math.log2(hi), 4));
  syncControls();
  requestRender();
}

/** Window covers exactly the smallest to the largest positive value in any channel. */
function fullWindow() {
  const d = hist.dataBounds();
  if (!image || !d) return;
  setWindow(d.minPos, d.max);
  syncControls();
  requestRender();
}

// ---------- image view: pan & zoom ----------

function fitImage() {
  if (!image) return;
  const w = viewport.clientWidth, h = viewport.clientHeight;
  view.scale = Math.min(w / image.width, h / image.height) * 0.96;
  view.x = (w - image.width * view.scale) / 2;
  view.y = (h - image.height * view.scale) / 2;
  requestRender();
}

function zoomAt(cx: number, cy: number, newScale: number) {
  newScale = Math.min(512, Math.max(1 / 64, newScale));
  const ix = (cx - view.x) / view.scale, iy = (cy - view.y) / view.scale;
  view.scale = newScale;
  view.x = cx - ix * newScale;
  view.y = cy - iy * newScale;
  requestRender();
}

viewport.addEventListener('wheel', (e) => {
  if (!image) return;
  e.preventDefault();
  const r = viewport.getBoundingClientRect();
  const k = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015) * (e.deltaMode === 1 ? 20 : 1));
  zoomAt(e.clientX - r.left, e.clientY - r.top, view.scale * k);
}, { passive: false });

let pan: { x: number; y: number; vx: number; vy: number } | null = null;
viewport.addEventListener('pointerdown', (e) => {
  if (!image || e.button !== 0 || (e.target as HTMLElement).closest('button, .error')) return;
  pan = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y };
  viewport.setPointerCapture(e.pointerId);
  viewport.classList.add('panning');
});
viewport.addEventListener('pointermove', (e) => {
  if (pan) {
    view.x = pan.vx + e.clientX - pan.x;
    view.y = pan.vy + e.clientY - pan.y;
    requestRender();
  }
  pointer = { clientX: e.clientX, clientY: e.clientY };
  updateProbe(pointer);
});
const endPan = (e: PointerEvent) => {
  if (!pan) return;
  pan = null;
  viewport.releasePointerCapture(e.pointerId);
  viewport.classList.remove('panning');
};
viewport.addEventListener('pointerup', endPan);
viewport.addEventListener('pointercancel', endPan);
viewport.addEventListener('pointerleave', () => {
  pointer = null;
  $('probe').hidden = true;
  hist.setProbe(null);
});
viewport.addEventListener('dblclick', () => fitImage());

// ---------- pixel probe ----------

/** Where the pointer is over the image; the probe is redone there when the view or image changes. */
let pointer: { clientX: number; clientY: number } | null = null;

function updateProbe(e: { clientX: number; clientY: number }) {
  if (!image) return;
  const r = viewport.getBoundingClientRect();
  const x = Math.floor((e.clientX - r.left - view.x) / view.scale);
  const y = Math.floor((e.clientY - r.top - view.y) / view.scale);
  const probe = $('probe');
  if (x < 0 || y < 0 || x >= image.width || y >= image.height) {
    probe.hidden = true;
    hist.setProbe(null);
    return;
  }
  const i = ((image.height - 1 - y) * image.width + x) * 4;
  const d = image.data;
  const [R, G, B, A] = [d[i], d[i + 1], d[i + 2], d[i + 3]];
  const w = image.lumaWeights;
  const L = w[0] * R + w[1] * G + w[2] * B;
  const raw = image.raw;
  if (raw) return rawProbe(probe, raw, x, y, R, G, B, L);
  const part = image.parts[image.part];
  // Stored values get every digit they need in their channel's pixel type. Computed ones (Y, and
  // RGB from luminance/chroma files) get five.
  const map = part?.layers.find((l) => l.id === image!.layer)?.map ?? {};
  const typeOf = (to: string) => part?.channels.find((c) => map[c.name] === to)?.pixelType;
  const computed = (v: number) => (Number.isFinite(v) ? fmtDigits(Number(v.toPrecision(5))) : fmtValue(v));
  const stored = (v: number, to: string) => (typeOf(to) === undefined ? computed(v) : fmtStored(v, typeOf(to)!));
  const width = Math.max(...(part?.channels ?? []).filter((c) => map[c.name]).map((c) => STORED_WIDTH[c.pixelType] ?? 15), 11);
  // What the RGB view makes of the pixel: linear Rec.709 (where the file's RGB is something else),
  // then the code values on screen.
  const m = image.displayMatrix;
  const onScreen = params.channel === 'rgb' && params.mode !== 'false';
  const disp = m ? [0, 1, 2].map((r) => m[r * 3] * R + m[r * 3 + 1] * G + m[r * 3 + 2] * B) : [R, G, B];
  const row = (k: string, v: number, label = k, text = stored(v, k === 'L' ? 'Y' : k)) => {
    const c = 'RGB'.indexOf(k);
    const line = `<span class="k${k}">${label}</span> ${text.padStart(width)}`;
    if (!onScreen || !m || c < 0) return line;
    return `${line}   <span class="k${k}">${k}</span> <span class="${disp[c] < 0 ? 'out' : ''}">${computed(disp[c]).padStart(11)}</span>`;
  };
  const lines = [coordLine(x, y)];
  if (onScreen && m) lines.push(`<span class="ev">  ${'file'.padStart(width)}     ${'Rec.709'.padStart(11)}</span>`);
  const chroma = part?.chromaticities;
  if (image.luminanceOnly) lines.push(row('L', R, escapeHtml(grayName(image))));
  else if (dataRgb(image)) lines.push(row('R', R), row('G', G), row('B', B));
  // CIE XYZ files store X, Y, Z as R, G, B; Y is the luminance.
  else if (chroma && isXyz(chroma)) lines.push(row('R', R, 'X'), row('G', G, 'Y'), row('B', B, 'Z'));
  else lines.push(row('R', R), row('G', G), row('B', B), row('L', L, 'Y', computed(L)));
  if (image.hasAlpha) lines.push(row('A', A));
  if (onScreen) lines.push(...screenLines(image, disp, L, image.dataKind || image.luminanceOnly ? null : 'rec709'));
  probe.innerHTML = lines.join('\n');
  probe.hidden = false;
  hist.setProbe(image.luminanceOnly ? { L: R } : dataRgb(image) ? { R, G, B } : { R, G, B, L });
}

/**
 * The probe's last lines in the RGB view: whether the color fits Rec.709, and the color drawn, as
 * it is without marks. `disp` is what the screen gets, taken as linear Rec.709, and `Y` the pixel's
 * luminance. `gamut` is 'rec709' to test it, a reason why there is none to test, or null to say nothing.
 */
function screenLines(img: DecodedImage, disp: number[], Y: number, gamut: string | null): string[] {
  const lines: string[] = [];
  if (gamut !== null) {
    const below = ['R', 'G', 'B'].filter((_, c) => disp[c] < 0).join(', ');
    const finite = disp.every(Number.isFinite);
    // Near black, sensor noise alone takes a channel below 0.
    const outside = `outside Rec.709${img.raw ? ' (or noise)' : ''}: `;
    const [text, out] =
      gamut !== 'rec709' ? [`none: ${gamut}`, false]
      : !finite ? ['–', false]
      : Y < 0 ? ['Y below 0', false]
      : below ? [`${outside}${below} < 0`, true]
      : ['inside Rec.709', false];
    lines.push(`<span class="ev">gamut </span> <span class="${out ? 'out' : ''}">${escapeHtml(text.padEnd(outside.length + 8))}</span>`);
  }
  const code = rgbToScreen(disp, Y, drawParams(img));
  const how = params.mode === 'log' ? 'log₂ window' : params.blackPoint ? 'window, ' : `÷ ${fmtValue(params.hi)}${rawReadout() ? ` (${img.raw!.ref.name} ${fmtLinear(params.hi)} DN)` : ''}, `;
  const encoding = params.mode === 'log' ? '' : TRANSFERS.find((t) => t.id === params.transfer)!.label.replace('None', 'no encoding');
  lines.push(
    code
      ? `<span class="ev">screen</span> <i class="chip" style="background: rgb(${code.join(' ')})"></i> ${code.map((c) => String(c).padStart(3)).join(' ')}  <span class="ev">8-bit, ${how}${encoding}</span>`
      : '<span class="ev">screen</span> NaN / Inf mark',
  );
  return lines;
}

/**
 * "x 12  y 345", padded to the image's widest coordinates so the line never shifts. An EXR's are
 * the file's own pixel coordinates, which start at its data window's corner, not always at 0, 0.
 */
function coordLine(x: number, y: number) {
  const img = image!;
  const [x0, y0] = img.parts[img.part]?.dataWindow ?? [0, 0];
  const pad = (v: number, from: number, size: number) => String(v + from).padStart(Math.max(String(from).length, String(from + size - 1).length));
  return `x ${pad(x, x0, img.width)}  y ${pad(y, y0, img.height)}`;
}

function rawProbe(probe: HTMLElement, raw: RawImage, x: number, y: number, R: number, G: number, B: number, L: number) {
  const names = ['R', 'G', 'B', 'G2'];
  const chOf = (c: number) => (c === 3 ? 1 : c);
  const { width: w, height: h } = image!;
  const lines = [coordLine(x, y)];
  const val = (v: number) => (Number.isFinite(v) ? v.toFixed(5) : fmtValue(v)).padStart(9);
  const onScreen = params.channel === 'rgb' && params.mode !== 'false';
  // Only Rec.709 mode has a gamut. Camera RGB goes to the screen as it is, with no conversion.
  const gamut = raw.mode === '709' ? 'rec709' : 'camera RGB, drawn unconverted';

  if (raw.kind === 'linear') {
    // Three raw integers per pixel, nothing interpolated.
    const head = raw.fileIntegers ? '   raw DN' : '   LibRaw';
    lines.push(`<span class="ev">${head}     value${raw.mode === '709' ? ' (Rec.709)' : ''}</span>`);
    [R, G, B].forEach((v, c) => lines.push(`<span class="k${names[c]}">${names[c]}</span> ${String(raw.dn[(y * w + x) * 3 + c]).padStart(7)} ${val(v)}`));
    lines.push(`<span class="kL">Y</span> ${''.padStart(7)} ${val(L)} <span class="ev">est. luminance</span>`);
    if (onScreen) lines.push(...screenLines(image!, [R, G, B], L, gamut));
    probe.innerHTML = lines.join('\n');
    probe.hidden = false;
    hist.setProbe({ R, G, B, L });
    return;
  }

  // The 3×3 photosites around the cursor, as raw integers in their own colors.
  const cellAt = (xx: number, yy: number) => (yy % raw.cellH) * raw.cellW + (xx % raw.cellW);
  lines.push('<span class="ev">photosites (raw DN)</span>');
  for (let dy = -1; dy <= 1; dy++) {
    const row: string[] = [];
    for (let dx = -1; dx <= 1; dx++) {
      const xx = x + dx, yy = y + dy;
      if (xx < 0 || yy < 0 || xx >= w || yy >= h) {
        row.push(' '.repeat(8));
        continue;
      }
      const c = raw.cellColor[cellAt(xx, yy)];
      const text = `${names[c].padEnd(2)}${String(raw.dn[yy * w + xx]).padStart(6)}`;
      row.push(`<span class="k${names[chOf(c)]}${dx || dy ? '' : ' here'}">${text}</span>`);
    }
    lines.push(row.join(' '));
  }
  const cell = cellAt(x, y), site = raw.cellColor[cell];
  const dn = raw.dn[y * w + x], black = raw.cellBlack[cell];
  const v = (dn - black) * raw.cellScale[cell];
  const wbNote = raw.mode === 'cam' ? '' : ` × WB ${raw.wb[chOf(site)].toFixed(3)}`;
  // Every photosite shares one divisor, the green range, so channel ratios stay as recorded.
  lines.push(`<span class="ev">${names[site]}: (DN − ${fmtDnLevel(black)}) ÷ ${fmtDnLevel(raw.ref.range)} ${raw.ref.name} range${wbNote}</span>`);
  lines.push(`<span class="k${names[chOf(site)]}">${names[site].padEnd(2)}</span> ${String(dn).padStart(6)} → ${v.toFixed(5)}`);

  if (mosaicShown()) {
    // Drawn in its own color only: one channel, whatever the others would be here.
    if (onScreen) lines.push(...screenLines(image!, [0, 1, 2].map((c) => (c === chOf(site) ? v : 0)), v, 'one photosite, one channel'));
    probe.innerHTML = lines.join('\n');
    probe.hidden = false;
    // In Rec.709 mode the histogram's R/G/B are Rec.709 channels: a camera photosite has no place there.
    hist.setProbe(raw.mode === '709' ? null : { [names[chOf(site)]]: v });
    return;
  }
  // Demosaiced values: only the photosite's own channel is measured; the others are bilinear means.
  const mixed = raw.mode === '709';
  lines.push(`<span class="ev">demosaiced (bilinear), ${mixed ? 'Rec.709: WB + rgb_cam' : 'camera RGB'}</span>`);
  [R, G, B].forEach((value, c) => {
    const tag = mixed ? 'mixed' : c === chOf(site) ? 'photosite' : 'interpolated';
    lines.push(`<span class="k${names[c]}">${names[c]} </span>${val(value)} <span class="ev">${tag}</span>`);
  });
  lines.push(`<span class="kL">Y </span>${val(L)} <span class="ev">est. luminance</span>`);
  if (onScreen) lines.push(...screenLines(image!, [R, G, B], L, gamut));
  probe.innerHTML = lines.join('\n');
  probe.hidden = false;
  hist.setProbe({ R, G, B, L });
}

/** A black or white level: integers as is, measured means with two decimals. */
const fmtDnLevel = (v: number) => (Number.isInteger(v) ? String(v) : v.toFixed(2));

/**
 * The toolbar summary of the black level, white level and sensor area in use. They set every
 * number shown, and their pickers live in the info panel, so a changed one is highlighted here.
 */
function showRawLevels(raw: RawImage | undefined) {
  const el = $('raw-levels');
  el.hidden = !raw;
  if (!raw) return;
  const area = raw.areas.find((a) => a.id === raw.options.crop);
  const def = raw.areas[0];
  const sameRect = !!area && !!def && area.x === def.x && area.y === def.y && area.w === def.w && area.h === def.h;
  const parts: [string, string, boolean][] = [
    ['area', area?.label ?? raw.options.crop, !sameRect],
    ['black', usedLabel(raw.blacks, raw.options.black), raw.options.black !== raw.defaultBlack],
    ['white', usedLabel(raw.whites, raw.options.white), raw.options.white !== 'libraw'],
  ];
  // Short on purpose: only what differs from the defaults; the tooltip has all three.
  const changed = parts.filter((p) => p[2]);
  $('raw-levels-text').innerHTML = changed.length
    ? changed.map(([k, v]) => `${k} <b class="changed">${escapeHtml(v)}</b>`).join(' · ')
    : 'Default';
  el.title =
    'RAW levels and area\n' +
    parts.map(([k, v]) => `${k}: ${v}`).join('\n') +
    '\n\nThe sensor area, black level and white level in use. Values, histograms and most statistics depend on them ' +
    '(the masked-border noise does not). Highlighted: not the default. Click to change them in the info panel.';
}
$('raw-levels').addEventListener('click', () => {
  $('info').hidden = false;
  syncControls();
  requestRender();
  document.getElementById('raw-area-section')?.scrollIntoView({ block: 'start' });
});

/** Black level and range (white − black) of the green channel: the scale every photosite shares. */
function greenLevels(raw: RawImage) {
  return { black: raw.ref.black, range: raw.ref.range, name: raw.ref.name };
}

/** Noise numbers for a RAW file, from its masked (optical black) border, when it has one. */
function rawNoise(raw: RawImage) {
  if (!raw.noise) return null;
  const { range } = greenLevels(raw);
  const sigma = raw.noise.sigma;
  // Below about 0.5 DN the spread of integer data says little about the true noise: with black on
  // a whole number it collapses towards 0, and a dynamic range from it would be absurd.
  const measurable = sigma >= 0.5;
  return { sigma, measurable, norm: sigma / range, dr: measurable ? Math.log2(range / sigma) : null };
}

const usedLabel = <T extends string>(list: LevelCandidate<T>[], id: T) => list.find((c) => c.id === id)?.label ?? id;

/** Sensor reference levels on the histogram, in displayed units (1.0 is the green white level). */
function rawMarkers(raw: RawImage): HistMarker[] {
  const { black, range } = greenLevels(raw);
  const whiteLabel = usedLabel(raw.whites, raw.options.white);
  const wbApplied = raw.mode !== 'cam';
  // Markers below are on the green scale; after WB, R and B photosites sit elsewhere, and in
  // Rec.709 mode the plotted G is a mix of all three camera channels.
  const g = raw.mode === '709' ? ' (camera G)' : wbApplied ? ' (G)' : '';
  // With Data max as the white level, the per-channel levels are the highest DN present, not
  // where the sensor clips.
  const isMax = raw.options.white === 'data';
  const m: HistMarker[] = [];
  if (raw.mode === '709') {
    m.push({
      value: 1,
      label: 'white (neutral)',
      color: '#f1f3f5',
      title:
        `1.0 = ${raw.ref.name} white, ${fmtDnLevel(raw.ref.white)} DN (${whiteLabel}). Each Rec.709 channel mixes all three ` +
        'camera channels, so their clip points have no single place here; a neutral at that white sits at 1.0.',
    });
  } else {
    // One marker per channel clip point; channels that clip at the same place share one.
    const names = ['R', 'G', 'B'], colors = ['#ff8787', '#8ce99a', '#91a7ff'];
    const groups: { value: number; ks: number[] }[] = [];
    raw.clip.forEach((c, k) => {
      if (!c || !(c.value > 0)) return;
      // Within 0.01 stop of each other.
      const same = groups.find((gr) => Math.abs(Math.log2(gr.value / c.value)) < 0.01);
      // A shared marker sits at the lowest of its channels: where clipping starts.
      if (same) [same.ks, same.value] = [[...same.ks, k], Math.min(same.value, c.value)];
      else groups.push({ value: c.value, ks: [k] });
    });
    for (const gr of groups) {
      const all = gr.ks.length === raw.clip.filter(Boolean).length;
      const detail = gr.ks.map((k) => `${names[k]} ${fmtDnLevel(raw.clip[k]!.white)} DN → ${fmtValue(raw.clip[k]!.value)}`).join(', ');
      m.push({
        value: gr.value,
        label: `${all ? '' : `${gr.ks.map((k) => names[k]).join('')} `}${isMax ? 'max' : 'white'}`.trim(),
        color: gr.ks.length === 1 ? colors[gr.ks[0]] : '#f1f3f5',
        title:
          (isMax
            ? `Highest DN in the shown area: ${detail}. Data max is the white level in use, so this is not a clip point. `
            : `Clip point (${whiteLabel}): ${detail}. `) +
          `Value = (DN − black)${wbApplied ? ' × WB' : ''} ÷ ${raw.ref.name} range ${fmtDnLevel(range)} DN, so 1.0 is where ${raw.ref.name} ${isMax ? 'peaks' : 'clips'}.`,
      });
    }
  }
  const colors = ['#ffa94d', '#ffd43b', '#e599f7'];
  raw.whites
    .filter((c) => c.id !== raw.options.white && c.values[1] !== null && c.values[1]! > black && c.values[1] !== black + range)
    .forEach((c, i) => m.push({
      value: (c.values[1]! - black) / range,
      label: `${c.label}${g}`,
      color: colors[i % colors.length],
      title: `${c.label}: ${c.values[1]} DN (G), not in use. ${c.source}`,
    }));
  if (raw.fileIntegers) {
    m.push({ value: 1 / range, label: `1 DN${g}`, color: '#66d9e8', title: `1 DN above black${g ? ' on the green scale' : ''}: one quantization step. 1 → 2 DN is a whole stop, so near here the curve is a few coarse steps` });
  }
  const n = rawNoise(raw);
  if (n?.measurable) {
    m.push({
      value: n.norm,
      label: `noise floor σ${g}`,
      color: '#b197fc',
      title:
        `Noise floor: σ ${n.sigma.toFixed(2)} DN, ${n.dr!.toFixed(2)} stops below white, measured on the masked border (${raw.noise!.region}). ` +
        'Noise with no light: read noise, ADC quantization, row/column pattern noise, dark current. Not SNR = 1: shot noise adds to it, so SNR is below 1 here.',
    });
  }
  return m;
}

/** Per-cell RGBA table for the mosaic shader: color index, black level, scale. */
function mosaicTable(width: number, height: number, raw: RawImage) {
  const cell = new Float32Array(raw.cellW * raw.cellH * 4);
  for (let i = 0; i < raw.cellW * raw.cellH; i++) {
    cell[i * 4] = raw.cellColor[i];
    cell[i * 4 + 1] = raw.cellBlack[i];
    cell[i * 4 + 2] = raw.cellScale[i];
  }
  return { width, height, dn: raw.dn, cellW: raw.cellW, cellH: raw.cellH, cell };
}

// ---------- info panel ----------

function renderInfo() {
  const el = $('info');
  if (!image) {
    el.innerHTML = '';
    return;
  }
  const img = image;
  const part = img.parts[img.part];
  const raw = img.raw;
  const rows: string[] = [];
  const dl = (pairs: [string, string][]) =>
    `<dl>${pairs.map(([k, v]) => `<dt>${escapeHtml(k)}</dt><dd>${escapeHtml(v)}</dd>`).join('')}</dl>`;

  const area = raw?.areas.find((a) => a.id === raw.options.crop);
  const fileInfo: [string, string][] = [
    ['Name', img.name],
    ['Size', fmtBytes(img.byteSize)],
    ['Resolution', `${img.width} × ${img.height}${area ? ` (${area.label})` : ''}`],
  ];
  if (part) {
    // PXR24 cuts FLOAT to 24 bits, B44 packs HALF only, DWA discards detail in color channels.
    const has = (t: number) => part.channels.some((c) => c.pixelType === t);
    const lossy = part.compression === 'PXR24' ? has(2) && 'float channels lose their last 8 bits'
      : part.compression.startsWith('B44') ? has(1) && 'lossy for half channels'
      : part.compression.startsWith('DWA') && 'lossy';
    fileInfo.push(['Compression', `${part.compression}${lossy ? ` (${lossy})` : ''}`]);
    fileInfo.push(['Storage', `${part.deep ? 'deep ' : ''}${part.tiled ? 'tiled' : 'scanline'}`]);
    fileInfo.push(['Channels', part.channels.map((c) => `${c.name}:${pixelTypeName(c.pixelType)}`).join(' ')]);
    if (img.parts.length > 1) fileInfo.push(['Parts', String(img.parts.length)]);
    const [x0, y0, x1, y1] = part.dataWindow, [dx0, dy0, dx1, dy1] = part.displayWindow;
    fileInfo.push(['Data window', `${x0},${y0} – ${x1},${y1}`]);
    if (x0 !== dx0 || y0 !== dy0 || x1 !== dx1 || y1 !== dy1) fileInfo.push(['Display window', `${dx0},${dy0} – ${dx1},${dy1}`]);
    if (part.pixelAspect) fileInfo.push(['Pixel aspect', `${fmtValue(part.pixelAspect)} — shown with square pixels`]);
    if (part.deep) fileInfo.push(['Deep data', 'Flattened: the samples of each pixel are composited front to back by alpha. Values, histogram and statistics are of the result']);
  }
  if (img.dataKind) {
    const kind = img.dataKind[0].toUpperCase() + img.dataKind.slice(1);
    fileInfo.push(['Content', `${kind}, going by the channel names: data, not light. No luminance and no color conversion`]);
  }
  if (raw || (!img.dataKind && grayName(img) === 'Y' && !img.single)) {
    fileInfo.push(['Y coefficients', `${img.lumaWeights.map((v) => v.toFixed(4)).join(', ')} — ${lumaSource(img)}`]);
  }
  fileInfo.push(['Decode', `${img.timings.decodeMs.toFixed(0)} ms · histogram ${img.timings.histMs.toFixed(0)} ms`]);
  if (raw) fileInfo.push(['RAW timing', `LibRaw ${raw.timings.unpackMs ? `${raw.timings.unpackMs.toFixed(0)} ms` : 'cached'} · develop ${raw.timings.developMs.toFixed(0)} ms`]);
  rows.push('<h2>Image</h2>', dl(fileInfo));
  if (img.missing) {
    const { blocks, of, pixels } = img.missing;
    rows.push(`<p class="note warn">${blocks.toLocaleString()} of ${of.toLocaleString()} blocks are cut off or damaged. Their ${pixels.toLocaleString()} pixels are shown and counted as NaN; the statistics cover the rest.</p>`);
  }
  if (img.rounded) {
    rows.push(`<p class="note warn">${img.rounded.toLocaleString()} UINT values are above 2²⁴ and were rounded to float32, so different IDs can read the same.</p>`);
  }
  if (raw) rows.push(...rawInfo(raw));
  if (part && !raw) {
    const c = part.chromaticities;
    const m = img.displayMatrix;
    const disp: [string, string][] = [];
    if (m) {
      const xy = c ? `${c[6].toFixed(4)}, ${c[7].toFixed(4)}` : '';
      disp.push([
        'Display',
        !c
          ? ''
          : isXyz(c)
            ? 'CIE XYZ → linear Rec.709 (sRGB primaries, D65), no adaptation'
            : isD65White(c)
              ? "File RGB → XYZ from the file's chromaticities → linear Rec.709 (sRGB primaries); both whites are D65"
              : `File RGB → XYZ from the file's chromaticities → Bradford adaptation from its white (${xy}) to D65 → linear Rec.709 (sRGB primaries)`,
      ]);
      disp.push(['Matrix', [0, 1, 2].map((i) => m.slice(i * 3, i * 3 + 3).map((v) => v.toFixed(4)).join(' ')).join('  |  ')]);
    } else {
      disp.push([
        'Display',
        img.dataKind
          ? dataRgb(img)
            ? "Data, shown as stored: R, G, B on screen are its three components. False color in the RGB view shows a mix of them weighted by the file's Y coefficients; pick a channel instead"
            : 'Data, shown as gray: no primaries to convert'
          : img.luminanceOnly
          ? 'One channel, shown as gray: no primaries to convert'
          : !c
            ? 'No chromaticities: Rec.709 primaries assumed, as OpenEXR specifies'
            : usableChromaticities(c)
              ? 'File primaries are Rec.709 with a D65 white: shown as is'
              : 'The chromaticities are unusable (degenerate primaries): Rec.709 assumed',
      ]);
    }
    rows.push('<h2>Color</h2>', dl(disp));
    if (!img.dataKind) {
      rows.push(
        `<p class="note">${m ? 'Only the RGB view is converted, and its over / under marks test the converted values. ' : ''}` +
          `Values, histograms and single channels stay in the file's own RGB; the probe shows ${m ? 'both that and Rec.709' : 'that and the color on screen'}. ` +
          'The screen is treated as sRGB. A color outside Rec.709 has a channel below 0 there: it is marked out of gamut, and drawn with that channel at 0, so less saturated than it was.</p>',
      );
    }
    if (img.hasAlpha && !img.dataKind) {
      const a = alphaStats(img);
      const n = (x: number) => x.toLocaleString();
      rows.push(
        '<p class="note">RGB is premultiplied by alpha (the OpenEXR convention), so the RGB view shows the image over black, ' +
          'and values, histograms and statistics are premultiplied too: where 0 &lt; A &lt; 1 they are the surface\'s color × A. ' +
          `${n(a.partial)} pixels have 0 &lt; A &lt; 1; ${n(a.zero)} have A = 0` +
          `${a.emissive ? `, ${n(a.emissive)} of them with RGB &gt; 0 (light with no coverage, such as a glow, added on top when composited)` : ''}` +
          `${a.outside ? `; ${n(a.outside)} have A outside 0–1 (overshoot, e.g. from a sharpening pixel filter)` : ''}.</p>`,
      );
    }
  }

  // The range of luminance in this image (a tonal range, not a dynamic range: that describes what
  // a sensor or system can capture). RAW values are ratios to the green white level, not DN.
  // Y, a single channel, or (three-channel data) R, G and B pooled.
  const src = rangeSource(img)!;
  const L = src.stats;
  const cum = src.cum;
  const q = src.name === 'value' ? 'value' : src.name;
  const stops = (lo: number, hi: number) => `(${Math.log2(hi / lo).toFixed(2)} stops)`;
  const range = (lo: number, hi: number) =>
    raw ? `${fmtValue(lo)} … ${fmtValue(hi)} × ${raw.ref.name} white ${stops(lo, hi)}` : SHOW_STOPS ? fmtRange(lo, hi) : `${fmtRange(lo, hi)} ${stops(lo, hi)}`;
  const drPairs: [string, string][] = [];
  const allY = L.pos + L.zero + L.neg + L.nan + L.inf;
  if (L.pos) {
    // RAW: the smallest positive Y is set by noise and interpolation, so only the max is shown.
    if (!raw) drPairs.push(['Min … max', range(L.minPos, L.maxPos)]);
    else drPairs.push(['Max', `${fmtValue(L.maxPos)} × ${raw.ref.name} white`]);
    for (const [a, b] of [[0.001, 0.999], [0.01, 0.99]]) {
      const pa = percentile(cum, a, L), pb = percentile(cum, b, L);
      drPairs.push([`${a * 100}–${b * 100}%`, range(pa, pb)]);
    }
    const med = percentile(cum, 0.5, L);
    drPairs.push(['Median', raw ? `${fmtValue(med)} × ${raw.ref.name} white` : fmtLevel(med)]);
  }
  const heading = src.name === 'Y' ? 'Luminance (Y) range' : src.name === 'value' ? 'Range of R, G and B, pooled' : `${escapeHtml(src.name)} range`;
  rows.push(`<h2>${heading}${area ? ` in ${escapeHtml(area.label)}` : ''}</h2>`, drPairs.length ? dl(drPairs) : '<p class="note">No positive values.</p>');
  if (drPairs.length) {
    // They set windows that start above 0, so they cover positive values only; say what that leaves out.
    const left = [[L.zero, 'zero'], [L.neg, 'negative'], [L.nan + L.inf, 'NaN or Inf']] as const;
    const out = left.filter(([n]) => n).map(([n, what]) => `${n.toLocaleString()} ${what}`);
    const share = ((L.pos / allY) * 100).toFixed(2);
    const notes = [
      out.length
        ? `Percentiles and median cover only ${escapeHtml(q)} &gt; 0${share === '100.00' ? '' : ` (${share}% of ${q === 'value' ? 'values' : 'pixels'})`}. Left out: ${out.join(', ')}.`
        : '',
      // Normals, motion vectors and the like are signed; the log views can't show negatives.
      img.dataKind && L.neg
        ? `Signed data: ${((L.neg / allY) * 100).toFixed(2)}% of ${q === 'value' ? 'values' : 'pixels'} are negative. Log₂ and false color show only positive values and mark the negatives; the histogram has both.`
        : '',
      raw ? 'No minimum for RAW: the smallest positive Y is set by noise and interpolation.' : '',
    ].filter(Boolean);
    if (notes.length) rows.push(`<p class="note">${notes.join(' ')}</p>`);
  }
  if (SHOW_STOPS && drPairs.length) rows.push('<p class="note">Stops are relative to 0.18 middle grey.</p>');

  if (raw) {
    // Photosite statistics in raw integers, straight from the file.
    const names = ['R', 'G', 'B'];
    const cols = raw.dnStats.map((d, k) => ({ k, d })).filter((c) => c.d.count);
    const pct = (n: number, t: number) => (n ? (n / t < 0.0001 ? n.toLocaleString() : `${((n / t) * 100).toFixed(2)}%`) : '·');
    const row = (label: string, f: (d: RawImage['dnStats'][number]) => string, title = '') =>
      `<tr title="${escapeHtml(title)}"><td>${label}</td>${cols.map((c) => `<td>${f(c.d)}</td>`).join('')}</tr>`;
    rows.push(
      `<h2>${raw.kind === 'cfa' ? 'Photosites' : 'Pixels'} (${raw.fileIntegers ? 'raw DN' : 'LibRaw integers'}) in ${escapeHtml(area?.label ?? '')}</h2>`,
      `<table><tr><th></th>${cols.map((c) => `<th class="k${names[c.k]}">${names[c.k]}</th>`).join('')}</tr>` +
        row('max', (d) => String(d.max)) +
        row('at max', (d) => pct(d.atMax, d.count), 'Share of photosites with exactly the maximum DN') +
        row('min', (d) => String(d.min)) +
        row('≤ black', (d) => pct(d.atOrBelowBlack, d.count), 'At or below the black level in use') +
        row('count', (d) => d.count.toLocaleString()) +
        '</table>',
    );
  } else {
    const keys: ChannelKey[] = img.luminanceOnly ? ['L'] : dataRgb(img) ? ['R', 'G', 'B'] : ['R', 'G', 'B', 'L'];
    const totals = Object.fromEntries(keys.map((k) => {
      const s = img.histograms[k].stats;
      return [k, s.pos + s.zero + s.neg + s.nan + s.inf];
    }));
    let total = img.width * img.height;
    const stat = (f: (s: DecodedImage['histograms']['L']['stats']) => string) =>
      keys.map((k) => {
        total = totals[k] || img.width * img.height;
        return `<td>${f(img.histograms[k].stats)}</td>`;
      }).join('');
    const pct = (n: number) => (n ? (n / total < 0.0001 ? n.toString() : `${((n / total) * 100).toFixed(2)}%`) : '·');
    rows.push(
      '<h2>Channels</h2>',
      `<table><tr><th></th>${keys.map((k) => `<th>${k === 'L' ? escapeHtml(grayName(img)) : k}</th>`).join('')}</tr>` +
        `<tr><td>max</td>${stat((s) => (s.pos ? fmtLinear(s.maxPos) : s.zero ? fmtLinear(0) : s.neg ? fmtLinear(s.maxNeg) : '·'))}</tr>` +
        `<tr><td>min &gt; 0</td>${stat((s) => (s.pos ? fmtLinear(s.minPos) : '·'))}</tr>` +
        `<tr><td>min</td>${stat((s) => (s.neg ? fmtLinear(s.minNeg) : s.zero ? fmtLinear(0) : s.pos ? fmtLinear(s.minPos) : '·'))}</tr>` +
        `<tr><td>zero</td>${stat((s) => pct(s.zero))}</tr>` +
        `<tr><td>negative</td>${stat((s) => pct(s.neg))}</tr>` +
        `<tr><td>NaN</td>${stat((s) => pct(s.nan))}</tr>` +
        `<tr><td>Inf</td>${stat((s) => pct(s.inf))}</tr></table>`,
    );
  }

  if (part) {
    rows.push(
      `<details><summary>All header attributes (${part.attributes.length})</summary>`,
      dl(part.attributes.map((a) => [`${a.name}`, a.display])),
      '</details>',
    );
  }
  el.innerHTML = rows.join('');
}

/** What the luminance coefficients are and which RGB they apply to. */
function lumaSource(img: DecodedImage) {
  const raw = img.raw;
  if (raw) {
    // A camera's RGB is not an exact linear transform of the CIE color matching functions (the
    // Luther condition), so any 3×3 route to Y is an estimate.
    const est = 'An estimate: cameras don\'t meet the Luther condition, so no 3×3 matrix gives true luminance';
    if (raw.mode === '709') return `Rec.709 Y of the rgb_cam result. ${est}`;
    const on = raw.mode === 'cam' ? 'camera RGB without white balance' : 'white-balanced camera RGB';
    return `Rec.709 Y after WB and LibRaw rgb_cam, folded into weights for ${on} (negative weights and a sum ≠ 1 are expected there). ${est}`;
  }
  const c = img.parts[img.part]?.chromaticities;
  if (!c) return 'Rec.709 Y (the file has no chromaticities)';
  return usableChromaticities(c) ? 'Y row of RGB → XYZ from the file\'s chromaticities' : 'Rec.709 Y (the file\'s chromaticities are unusable)';
}

/** The RAW sections of the info panel: sensor areas, levels with their sources, and processing. */
function rawInfo(raw: RawImage): string[] {
  const out: string[] = [];
  const esc = escapeHtml;
  const opt = (name: keyof RawOptions, items: { id: string; label: string }[], value: string) =>
    items.length < 2
      ? ''
      : `<select data-opt="${name}">${items.map((i) => `<option value="${esc(i.id)}"${i.id === value ? ' selected' : ''}>${esc(i.label)}</option>`).join('')}</select>`;

  // Metadata.
  const meta: [string, string][] = raw.attributes.map((a) => [a.name, a.display]);
  meta.push(['Sensor', `${raw.pattern}${raw.kind === 'cfa' ? ` (${raw.cellW}×${raw.cellH} cell)` : ''}`]);
  out.push('<h2>RAW</h2>', dlHtml(meta.map(([k, v]) => [esc(k), esc(v)])));

  // Sensor areas.
  out.push('<h2 id="raw-area-section">Sensor area</h2>', `<table class="src"><tr><th></th><th>size</th><th>origin</th></tr>${raw.areas
    .map((a) => `<tr class="${a.id === raw.options.crop ? 'used' : ''}" title="${esc(a.source)}"><td>${esc(a.label)}</td><td>${a.w} × ${a.h}</td><td>${a.x}, ${a.y}</td></tr>`)
    .join('')}</table>`);
  const flipNote = raw.attributes.some((a) => a.name === 'Orientation') ? ' Sizes are in sensor orientation, before rotation.' : '';
  const area = raw.areas.find((a) => a.id === raw.options.crop);
  // The full readout only adds photosites when it is larger than the visible area.
  const visible = raw.areas.find((a) => a.id === 'libraw');
  const hasBorder = raw.options.crop === 'full' && !!visible && (visible.w < raw.rawSize[0] || visible.h < raw.rawSize[1]);
  const border = hasBorder ? ' It includes the border outside the image area (masked photosites), so those are in the histogram and photosite statistics too.' : '';
  out.push(
    `<p class="note">Full readout ${raw.rawSize[0]} × ${raw.rawSize[1]}. Hover a row for its source.${flipNote} ` +
      `The area shown is also the area measured: the histogram, photosite statistics, Y range, Auto window and Data max all cover ${esc(area?.label ?? '')}.${border} ` +
      `${raw.noise ? 'The masked-border noise and the masked black come from the masked border, whatever the area.' : ''}</p>`,
  );
  const crop = opt('crop', raw.areas, raw.options.crop);
  if (crop) out.push(`<label class="pick">Show and measure ${crop}</label>`);

  // Levels: every candidate, per CFA color, with the one in use highlighted.
  const order = raw.cellColor.includes(3) ? [0, 1, 3, 2] : [0, 1, 2];
  const names = ['R', 'G', 'B', 'G2'], cls = ['kR', 'kG', 'kB', 'kG'];
  const lvl = (v: number | null) => (v === null ? '·' : fmtDnLevel(Math.round(v * 100) / 100));
  const candRows = <T extends string>(list: LevelCandidate<T>[], used: T) =>
    list.map((c) => `<tr class="${c.id === used ? 'used' : ''}" title="${esc(c.source)}"><td>${esc(c.label)}</td>${order.map((k) => `<td>${lvl(c.values[k])}</td>`).join('')}</tr>` +
      (c.detail ? `<tr class="detail"><td></td>${order.map((k) => `<td>${esc(c.detail![k] ?? '')}</td>`).join('')}</tr>` : '')).join('');
  out.push('<h2>Levels (DN)</h2>',
    `<table class="src"><tr><th></th>${order.map((k) => `<th class="${cls[k]}">${names[k]}</th>`).join('')}</tr>` +
      `<tr class="group"><td colspan="${order.length + 1}">Black</td></tr>${candRows(raw.blacks, raw.options.black)}` +
      `<tr class="group"><td colspan="${order.length + 1}">White</td></tr>${candRows(raw.whites, raw.options.white)}</table>`);
  const pickB = opt('black', raw.blacks, raw.options.black), pickW = opt('white', raw.whites, raw.options.white);
  if (pickB || pickW) out.push(`<div class="pick">${pickB ? `<label>Black ${pickB}</label>` : ''}${pickW ? `<label>White ${pickW}</label>` : ''}</div>`);
  out.push('<p class="note">Highlighted rows are applied. Hover a row for where the numbers come from.</p>');

  // Processing.
  const proc: [string, string][] = [];
  const steps = [`value = (DN − black) ÷ ${fmtDnLevel(raw.ref.range)} (${raw.ref.name} white − ${raw.ref.name} black, shared by all photosites)`];
  if (raw.mode !== 'cam') steps.push('× WB');
  if (raw.mode === '709') steps.push('demosaic, then × rgb_cam');
  proc.push(['Readout', steps.join(', ')]);
  const clipText = raw.clip
    .map((c, k) => (c ? `${'RGB'[k]} ${fmtValue(c.value)}` : ''))
    .filter(Boolean)
    .join(' · ');
  const isMax = raw.options.white === 'data';
  proc.push([
    isMax ? 'Data max' : 'Clip points',
    `${clipText}: each channel's ${isMax ? 'highest DN in the area' : 'white'} − black${raw.mode !== 'cam' ? ', × WB' : ''}, on the shared scale${raw.mode === '709' ? ' (camera channels, before rgb_cam)' : ''}${isMax ? '. Not where the sensor clips' : ''}`,
  ]);
  const { range } = greenLevels(raw);
  if (raw.fileIntegers) proc.push(['Quantization', `${Math.log2(range).toFixed(2)} stops from 1 DN to white (G)`]);
  const n = rawNoise(raw);
  if (raw.noise && n) {
    const nz = raw.noise;
    const kept = `${nz.used.toLocaleString()} of ${nz.pixels.toLocaleString()} px kept`;
    proc.push(['Masked noise', n.measurable
      ? `σ ${n.sigma.toFixed(2)} DN: standard deviation of ${nz.region} after 5σ clipping (${kept}), each CFA position about its own mean, pooled. Read noise plus ADC quantization, pattern noise and dark current`
      : `σ ${n.sigma.toFixed(2)} DN, below the 1 DN quantization step, so the true noise can't be told from these integers (${nz.region}, ${kept})`]);
    const line = (v: number | null) => (v === null ? 'too few lines to tell' : v === 0 ? 'not detected' : `σ ${v.toFixed(2)} DN`);
    proc.push(['Row / column noise', `${line(nz.rowSigma)} / ${line(nz.colSigma)}: spread of masked row and column means, less the part the pixel noise explains`]);
    if (n.dr !== null) proc.push(['Engineering DR', `${n.dr.toFixed(2)} stops: log₂((white − black) ÷ masked σ), green levels`]);
  } else if (raw.kind === 'cfa') {
    proc.push(['Masked noise', 'no usable masked border in this file']);
  }
  proc.push(['White balance', `R ${raw.wb[0].toFixed(4)} · G 1 · B ${raw.wb[2].toFixed(4)} — ${raw.wbSource}, normalized to G`]);
  proc.push([
    'rgb_cam',
    [0, 1, 2].map((i) => raw.rgbCam.slice(i * 3, i * 3 + 3).map((v) => v.toFixed(4)).join(' ')).join('  |  ') +
      " — LibRaw's white-balanced camera RGB → linear Rec.709 (D65 white) matrix. One matrix for every illuminant: for most cameras " +
      "Adobe's D65 ColorMatrix from LibRaw's table, for DNG a ColorMatrix from the file; no interpolation between calibration " +
      'illuminants. White balance stands in for chromatic adaptation, as gains on camera RGB rather than in a cone space such as ' +
      "Bradford's. So colors are closest to right for scenes lit near D65.",
  ]);
  proc.push(['Demosaic', raw.kind === 'cfa' ? 'bilinear (mean of same-color neighbors)' : 'none']);
  out.push('<h2>Processing</h2>', dl2(proc));
  for (const note of raw.notes) out.push(`<p class="note">${esc(note)}</p>`);
  if (raw.kind === 'cfa' && raw.mode !== '709') out.push('<p class="note">Histogram R/G/B: exact photosite counts, one value per raw integer. Y: luminance of the demosaiced image, in bins one half-float code wide (1024 per stop).</p>');
  return out;
}

const dlHtml = (pairs: [string, string][]) => `<dl>${pairs.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl>`;
const dl2 = (pairs: [string, string][]) => dlHtml(pairs.map(([k, v]) => [escapeHtml(k), escapeHtml(v)]));

// Level and area pickers in the info panel re-develop the RAW file.
$('info').addEventListener('change', (e) => {
  const sel = (e.target as HTMLElement).closest<HTMLSelectElement>('select[data-opt]');
  if (!sel || !image?.raw) return;
  rawOptions = { ...rawOptions, [sel.dataset.opt!]: sel.value };
  reload?.(image.part, image.layer);
});

// ---------- controls ----------

function bindSeg(id: string, get: () => string, set: (v: string) => void) {
  const el = $(id);
  el.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest('button');
    if (!b?.dataset.v) return;
    set(b.dataset.v);
    syncControls();
    requestRender();
  });
  return () => el.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === get())));
}

const syncMode = bindSeg('mode', () => params.mode, (v) => (params.mode = v as DisplayMode));
const syncY = bindSeg('yscale', () => hist.yScale, (v) => (hist.yScale = v as YScale));
const syncPer = bindSeg('countper', () => hist.countPer, (v) => (hist.countPer = v as CountPer));
const syncX = bindSeg('xscale', () => hist.xScale, (v) => hist.setXScale((xScaleChosen = v as XScale)));

const histChannels = $('hist-channels');
histChannels.addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest('button');
  const k = b?.dataset.v as ChannelKey | undefined;
  if (!k) return;
  // When none of the chosen curves exist here (Y on three-channel data), start from what is shown.
  const avail = hist.availableKeys();
  if (![...hist.channels].some((c) => avail.includes(c))) hist.channels = new Set(hist.shownKeys());
  if (hist.channels.has(k) && hist.channels.size > 1) hist.channels.delete(k);
  else hist.channels.add(k);
  syncControls();
  requestRender();
});

/** A toolbar menu whose choice changes how the image is shown. */
const viewPicker = (id: string, set: (v: string) => void) =>
  new Picker($(id), (v) => {
    set(v);
    syncControls();
    requestRender();
  });
const transferPick = viewPicker('transfer', (v) => (params.transfer = v as Transfer));
transferPick.setItems(TRANSFERS, params.transfer);
const logOfPick = viewPicker('log-of', (v) => (params.logOf = v as LogOf));
logOfPick.setItems(LOG_OF, params.logOf);
const colormapPick = viewPicker('colormap', (v) => {
  params.colormap = v as ColormapId;
  renderer.setLut(colormapLut(params.colormap));
});
colormapPick.setItems(
  (Object.keys(COLORMAPS) as ColormapId[]).map((id) => {
    const lut = colormapLut(id);
    return { id, label: COLORMAPS[id].label, swatch: `linear-gradient(90deg, ${Array.from({ length: 17 }, (_, i) => colormapCss(lut, i / 16)).join(', ')})` };
  }),
  params.colormap,
);
const sensorPick = viewPicker('sensor', (v) => (sensorView = v as SensorView));
sensorPick.setItems(
  [
    { id: 'auto', icon: 'auto', label: 'Mosaic when zoomed in', short: 'Auto', note: `Photosites once each is ${MOSAIC_ZOOM} px wide, else demosaiced` },
    { id: 'mosaic', icon: 'mosaic', label: 'Mosaic', note: 'Photosites at every zoom, no interpolation' },
    { id: 'demosaic', icon: 'demosaic', label: 'Demosaiced', note: 'Interpolated image at every zoom' },
  ],
  sensorView,
);
const partPick = new Picker($('part'), (v) => reload?.(parseInt(v, 10)));
const layerPick = new Picker($('layer'), (v) => reload?.(image?.part ?? 0, v));
const syncChannel = bindSeg('channel', () => params.channel, (v) => (params.channel = v as ViewChannel));
const channelButtons = $('channel').querySelectorAll<HTMLButtonElement>('button');
const TOGGLES = ['bands', 'clip', 'isolate', 'blackPoint'] as const;
for (const id of TOGGLES) {
  $(id).addEventListener('click', () => {
    params[id] = !params[id];
    syncControls();
    requestRender();
  });
}

const winLo = $<HTMLInputElement>('win-lo'), winHi = $<HTMLInputElement>('win-hi');
// Only the side being typed in is read: the other box shows a rounded number.
const onWinInput = (side: 'lo' | 'hi') => {
  const lo = side === 'lo' ? inputToValue(parseFloat(winLo.value)) : params.lo;
  const hi = side === 'hi' ? inputToValue(parseFloat(winHi.value)) : params.hi;
  if (Number.isFinite(lo) && Number.isFinite(hi) && hi > lo && hi > 0) {
    setWindow(lo, hi);
    requestRender();
  }
};
if (!SHOW_STOPS) {
  // Window inputs take linear values; bands are per power of two.
  $('win-unit').hidden = true;
  $('win-label').removeAttribute('title');
  for (const el of [winLo, winHi]) {
    el.step = 'any';
    el.classList.add('no-spin');
  }
  $('bands').title = 'Bands: one color band per power of two (B)';
}
winLo.addEventListener('input', () => onWinInput('lo'));
winHi.addEventListener('input', () => onWinInput('hi'));
// On commit, show the window as it actually is (typed values may have been clamped).
for (const [el, side] of [[winLo, 'lo'], [winHi, 'hi']] as const) {
  const show = () => (el.value = valueToInput(side === 'lo' ? params.lo : params.hi));
  el.addEventListener('change', show);
  el.addEventListener('keydown', (e) => e.key === 'Enter' && show());
}
$('win-auto').addEventListener('click', () => {
  windowFit = 'auto';
  autoWindow();
});
$('win-full').addEventListener('click', () => {
  windowFit = 'full';
  fullWindow();
});
$('hist-fit').addEventListener('click', () => hist.fitView());

/**
 * Whether a channel below 0 with Y >= 0 is marked out of gamut rather than negative: in the RGB
 * view of an EXR or of RAW Rec.709 RGB. Camera RGB has no gamut, so there a channel below 0 is
 * simply below black.
 */
const gamutMarks = () =>
  !!image && params.channel === 'rgb' && !image.luminanceOnly && !image.dataKind && (!image.raw || image.raw.mode === '709') && !mosaicShown();

const legend = $('legend');
legend.innerHTML = (['under', 'over', 'nan', 'negative', 'gamut'] as const)
  .map((k) => `<span data-k="${k}"><i style="background-color: rgb(${CLIP_COLORS[k].map((c) => Math.round(c * 255)).join(' ')})"></i><b></b></span>`)
  .join('');
/** What the "negative" mark means here: [legend label, explanation]. Also labels the histogram's count. */
function negativeMeaning(): [string, string] {
  const raw = image?.raw;
  const ch = params.channel;
  if (!raw) {
    if (ch !== 'rgb' || image?.luminanceOnly) return ['negative', 'Below 0'];
    if (image?.dataKind) return ['negative', 'A component below 0'];
    return ['negative', 'Luminance Y below 0'];
  }
  if (mosaicShown()) return ['below black', 'A photosite below the black level: noise around black'];
  const y = ch === 'l' || (ch === 'rgb' && raw.mode === '709');
  if (raw.mode === '709') {
    return y
      ? ['negative', 'Estimated Y below 0: darker than the black level, from noise']
      : ['negative', 'A Rec.709 channel below 0: a color outside Rec.709, or noise near black'];
  }
  if (ch === 'l') return ['below black', 'Estimated Y below 0: darker than the black level, from noise'];
  return ['below black', `${ch === 'rgb' ? 'A channel below' : 'Below'} the black level: noise around black`];
}

let legendKey = '';
function syncLegend() {
  legend.classList.toggle('off', !params.clip);
  legend.classList.toggle('striped', params.mode === 'false');
  // Under / over follow Y in false color and in log of Y, else each channel in the RGB view.
  const data = !!image && dataRgb(image);
  const byY =
    params.channel === 'rgb' && (params.mode === 'false' || (params.mode === 'log' && params.logOf === 'luminance' && !data)) && !mosaicShown();
  const perChannel = params.channel === 'rgb' && !byY && !image?.luminanceOnly && !mosaicShown();
  const gamut = gamutMarks() && params.mode !== 'false';
  const neg = negativeMeaning();
  // Linear mode with the window low below 0: values between it and 0 are shown, not marked.
  const lowNeg = params.mode === 'linear' && params.lo < 0;
  const onlyBelow = lowNeg ? '. With the window low below 0, only values below it are marked' : '';
  const negLabel = neg[0] === 'negative' ? 'neg' : neg[0];
  if (hist.negLabel !== negLabel) {
    hist.negLabel = negLabel;
    hist.redraw();
  }
  const key = [byY, perChannel, gamut, data, lowNeg, ...neg].join('|');
  if (key === legendKey) return;
  legendKey = key;
  const what = byY ? (data ? "The components' mix (by the Y coefficients)" : 'Y') : perChannel ? '' : mosaicShown() ? 'The photosite' : '';
  const text: Record<string, [string, string]> = {
    under: ['under', perChannel ? 'Every channel below the window low' : `${what || 'Value'} below the window low`],
    over: ['over', perChannel ? 'Any channel above the window high, as shown on screen' : `${what || 'Value'} above the window high`],
    nan: ['NaN/Inf', 'Not a number, or infinite'],
    negative: [neg[0], neg[1] + onlyBelow],
    gamut: [
      'out of gamut',
      image?.raw
        ? `A Rec.709 channel below 0 while Y ≥ 0: a color outside Rec.709, or noise near black. Clipped to 0 on screen${onlyBelow}`
        : `A channel below 0 on screen while Y ≥ 0: a color outside Rec.709, the screen's primaries. Clipped to 0 on screen${onlyBelow}`,
    ],
  };
  legend.querySelectorAll<HTMLElement>('span').forEach((s) => {
    const [label, title] = text[s.dataset.k!];
    s.querySelector('b')!.textContent = label;
    s.title = title;
    if (s.dataset.k === 'gamut') s.hidden = !gamut;
  });
}

function syncControls() {
  syncMode();
  syncY();
  syncPer();
  $('countper').hidden = hist.xScale !== 'sqrt';
  syncX();
  const shown = hist.shownKeys();
  histChannels.querySelectorAll('button').forEach((b) =>
    b.setAttribute('aria-pressed', String(shown.includes(b.dataset.v as ChannelKey))),
  );
  colormapPick.hidden = $('bands').hidden = params.mode !== 'false';
  colormapPick.value = params.colormap;
  transferPick.hidden = $('blackPoint').hidden = params.mode !== 'linear';
  transferPick.value = params.transfer;
  // Log of Y only differs from log of each channel in the RGB view.
  logOfPick.hidden = params.mode !== 'log' || params.channel !== 'rgb' || (!!image && dataRgb(image));
  logOfPick.value = params.logOf;
  for (const id of TOGGLES) $(id).setAttribute('aria-pressed', String(params[id]));
  $('toggle-info').setAttribute('aria-pressed', String(!$('info').hidden));
  syncChannel();
  sensorPick.value = sensorView;
  if (document.activeElement !== winLo) winLo.value = valueToInput(params.lo);
  if (document.activeElement !== winHi) winHi.value = valueToInput(params.hi);
  syncLegend();
}

const toggleInfo = () => {
  $('info').hidden = !$('info').hidden;
  syncControls();
  requestRender();
};
$('toggle-info').addEventListener('click', toggleInfo);

// File opening.
const fileInput = $<HTMLInputElement>('file');
const openPicker = () => fileInput.click();
$('open').addEventListener('click', openPicker);
$('empty-open').addEventListener('click', openPicker);
fileInput.addEventListener('change', () => {
  const f = fileInput.files?.[0];
  if (f) loadFile(f);
  fileInput.value = '';
});

// Drag & drop anywhere.
let dragDepth = 0;
window.addEventListener('dragenter', (e) => {
  if (!e.dataTransfer?.types.includes('Files')) return;
  dragDepth++;
  $('drop').hidden = false;
});
window.addEventListener('dragleave', () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) $('drop').hidden = true;
});
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => {
  e.preventDefault();
  dragDepth = 0;
  $('drop').hidden = true;
  const f = e.dataTransfer?.files[0];
  if (f) loadFile(f);
});

// Resizable panels.
/** Drag the handle `id`: `start` returns what to do with each move, given the distance dragged. */
function bindResize(id: string, start: () => (dx: number, dy: number) => void) {
  const el = $(id);
  el.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    el.setPointerCapture(e.pointerId);
    const apply = start();
    const move = (ev: PointerEvent) => apply(ev.clientX - e.clientX, ev.clientY - e.clientY);
    el.addEventListener('pointermove', move);
    // Fires on release and on cancel alike.
    el.addEventListener('lostpointercapture', () => {
      el.removeEventListener('pointermove', move);
      saveSettings();
    }, { once: true });
  });
}
bindResize('hist-resize', () => {
  const h = $('hist-panel').getBoundingClientRect().height;
  return (_, dy) => document.body.style.setProperty('--hist-h', `${Math.min(window.innerHeight * 0.8, Math.max(140, h - dy))}px`);
});
bindResize('info-resize', () => {
  const w = $('info').getBoundingClientRect().width;
  // The stylesheet caps the width; stop at the same place, so dragging back responds at once.
  return (dx) => {
    document.body.style.setProperty('--info-w', `${Math.max(MIN_INFO_W, w - dx)}px`);
    document.body.style.setProperty('--info-w', `${Math.max(MIN_INFO_W, $('info').getBoundingClientRect().width)}px`);
  };
});
$('info-resize').addEventListener('dblclick', () => {
  document.body.style.removeProperty('--info-w');
  saveSettings();
});

// Keyboard shortcuts.
window.addEventListener('keydown', (e) => {
  if ((e.target as HTMLElement).closest('input, select, textarea') || e.metaKey || e.ctrlKey || e.altKey) return;
  const actions: Record<string, () => void> = {
    '1': () => (params.mode = 'log'),
    '2': () => (params.mode = 'linear'),
    '3': () => (params.mode = 'false'),
    c: () => (params.clip = !params.clip),
    i: () => (params.isolate = !params.isolate),
    b: () => (params.bands = !params.bands),
    a: () => {
      windowFit = 'auto';
      autoWindow();
    },
    f: fitImage,
    h: () => hist.fitView(),
    o: openPicker,
    m: () => {
      if (!image?.raw || image.raw.kind !== 'cfa') return;
      const order: SensorView[] = ['auto', 'mosaic', 'demosaic'];
      sensorView = order[(order.indexOf(sensorView) + 1) % order.length];
    },
    '0': () => image && zoomAt(viewport.clientWidth / 2, viewport.clientHeight / 2, 1 / (window.devicePixelRatio || 1)),
    // Half a stop down / up: the low too where it is above 0, else only the high.
    '[': () => setWindow(params.lo > 0 ? params.lo / Math.SQRT2 : params.lo, params.hi / Math.SQRT2, true),
    ']': () => setWindow(params.lo > 0 ? params.lo * Math.SQRT2 : params.lo, params.hi * Math.SQRT2, true),
  };
  const fn = actions[e.key];
  if (!fn) return;
  e.preventDefault();
  fn();
  syncControls();
  requestRender();
});

syncControls();

// ?url=<exr url> on startup.
const q = new URLSearchParams(location.search);
if (q.get('url')) loadUrl(q.get('url')!);
