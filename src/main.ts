import './style.css';
import { COLORMAPS, colormapCss, colormapLut, type ColormapId } from './colormaps';
import { CLIP_COLORS, clampWindow, cssColor, lightAt, lightOf, LOG_OF, rgbToCode, to8bit, TRANSFERS, type DisplayMode, type DisplayParams, type LogOf, type ScreenSpace, type Transfer, type ViewChannel } from './display';
import { isD65White, isXyz, pixelTypeName, usableChromaticities } from './exr-header';
import { FilesPanel, type FileItem } from './files-panel';
import { fromDrop, fromFile, fromHandle, PICKER_TYPES, type FileNode, type TreeNode } from './file-tree';
import { fmtBytes, fmtLevel, fmtLinear, fmtRange, fmtValue, escapeHtml, fmtDigits, fmtStored, STORED_WIDTH, fromStops, gridCeil, gridFloor, inputToValue, rawReadout, setRawReadout, valueToInput, SHOW_STOPS } from './format';
import { hdrHigh, percentile } from './histogram';
import { areaCloud, chromaticity, DIAGRAMS, fileGamut, GAMUTS, holds, insideLocus, nearestIn, screenGamut, screenMatrix, type Cloud, type Diagram, type Gamut } from './gamut';
import { GamutDiagram, type GamutContent } from './gamut-diagram';
import { HdrOutput } from './hdr-output';
import { HistogramView, type CountPer, type HistMarker, type XScale, type YScale } from './histogram-view';
import { isPanPress } from './pan-input';
import { GroupPicker, iconSvg, moveInMenu, Picker, placeMenu, type PickItem } from './picker';
import { makePreview } from './preview';
import { Renderer, type HoverRanges } from './renderer';
import { SampleOverlay, type PlacedSample } from './sample-overlay';
import { areaStats, isPixel, nextName, pixelCount, sampleOrigin, sameRect, shiftRect, type AreaStats, type Corner, type Rect, type Sample, type Summary } from './samples';
import { drawnRgb, type HighlightId } from './highlights';
import { demosaicAt, demosaicOffsets } from './raw-process';
import { showTips, tip } from './tips';
import { fitToolbar } from './toolbar-fit';
import { isRec709, LIGHTS, RAW_MODES, type ChannelHistogram, type ChannelKey, type ChannelStats, type RawModeId, type DecodedImage, type LevelCandidate, type LightChoice, type LightId, type RawClipped, type RawFit, type RawImage, type RawOptions, type ReleaseRaw, type WorkerRequest, type WorkerResponse, type WbId } from './types';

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
  // What is drawn: see drawParams.
  space: 'srgb',
  hdr: false,
};

/** The canvas's color space: follow the screen the window is on, or always the same. */
type ScreenChoice = 'auto' | ScreenSpace;
let screenChoice: ScreenChoice = pick('screen', oneOf<ScreenChoice>(['auto', 'srgb', 'p3']), 'auto');
/** Whether the screen shows about all of P3. Changes when the window moves to another screen. */
const p3Screen = matchMedia('(color-gamut: p3)');
/** The space picked, or the screen's. An image without primaries doesn't get it: see spaceOf. */
const screenSpace = (): ScreenSpace =>
  !renderer.canP3 ? 'srgb' : screenChoice !== 'auto' ? screenChoice : p3Screen.matches ? 'p3' : 'srgb';

/** The HDR button. It stays as picked while HDR isn't available, so it returns with the screen. */
let hdrOn = pick('hdr', isBool, false);
/** Red marks also where the picture shows or hides what is above the window: picked in the legend. */
let markOver = pick('markOver', isBool, false);
/** Whether the screen can go above SDR white. Changes when the window moves to another screen. */
const hdrScreen = matchMedia('(dynamic-range: high)');
let hdrOutput: HdrOutput | null = null;
/** Why hdrOutput can't be used, or null while that isn't known. */
let hdrMissing: string | null = null;
const hdrReady = () => !!hdrOutput && hdrScreen.matches;
/** Values above the window are shown brighter than SDR white. Log₂ and false color map the window to 0–1 by design. */
const hdrShown = () => hdrOn && hdrReady() && params.mode === 'linear';

let image: DecodedImage | null = null;
/** Re-reads the current file so another part or layer can be decoded. */
let reload: ((part: number, layer?: string) => Promise<void>) | null = null;
/** RAW: which black/white levels, sensor area and light to use; empty means the defaults. */
let rawOptions: Partial<RawOptions> = {};
/** CSS px per image px, and CSS px offset of the image's top-left corner. */
const view = { scale: 1, x: 0, y: 0 };
/** Values hovered on the histogram, per curve shown: the image highlights pixels that have them. */
let hover: HoverRanges | null = null;
/** RAW sensor view: the mosaic of photosites, the demosaiced image, or the mosaic once zoomed in. */
type SensorView = 'auto' | 'demosaic' | 'mosaic';
let sensorView: SensorView = pick('sensor', oneOf<SensorView>(['auto', 'mosaic', 'demosaic']), 'auto');
/** RAW: how clipped highlights are drawn. A taste, not a property of one file, so it is kept for the next one. */
let highlights: HighlightId = pick('highlights', oneOf<HighlightId>(['rebuilt', 'white', 'recorded']), 'rebuilt');
/** CSS px per photosite at which 'auto' switches to the mosaic. */
const MOSAIC_ZOOM = 4;
/** RAW: the mode a newly opened RAW file is decoded in (the last one picked). A file that can't have it is shown in another. */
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
  : isRec709(image?.raw?.mode) && 'rgb'.includes(params.channel) && params.channel.length === 1 ? 'Rec.709 channels mix all three camera channels'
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
/** Covers the other one while HDR is shown: a canvas is either WebGL or WebGPU for good. */
const hdrCanvas = $<HTMLCanvasElement>('image-hdr');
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
/** What the sidebar shows, when it is open. */
type Panel = 'info' | 'picker';
let panel: Panel = pick('panel', oneOf<Panel>(['info', 'picker']), 'info');
$('sidebar').hidden = !pick('info', isBool, false);
/** The color picker is on: the image is for picking samples, and dragging no longer pans it. */
const picking = () => panel === 'picker' && !$('sidebar').hidden;
$('hist-panel').classList.toggle('collapsed', !pick('hist', isBool, true));
const savedHistH = pick('histHeight', (v): v is number => typeof v === 'number' && Number.isFinite(v), null);
if (savedHistH) document.body.style.setProperty('--hist-h', `${Math.min(window.innerHeight * 0.8, Math.max(140, savedHistH))}px`);
/** The list of files is shown. Null until it is opened or closed for the first time: adding a file then opens it. */
let filesShown: boolean | null = pick('files', isBool, null);
$('files').hidden = !filesShown;
const MIN_FILES_W = 160;
const savedFilesW = pick('filesWidth', (v): v is number => typeof v === 'number' && Number.isFinite(v), null);
if (savedFilesW) document.body.style.setProperty('--files-w', `${Math.max(MIN_FILES_W, savedFilesW)}px`);
const MIN_INFO_W = 240;
const savedInfoW = pick('infoWidth', (v): v is number => typeof v === 'number' && Number.isFinite(v), null);
if (savedInfoW) document.body.style.setProperty('--info-w', `${Math.max(MIN_INFO_W, savedInfoW)}px`);

let savedJson = JSON.stringify(saved);
function saveSettings() {
  const histH = parseFloat(document.body.style.getPropertyValue('--hist-h'));
  const infoW = parseFloat(document.body.style.getPropertyValue('--info-w'));
  const filesW = parseFloat(document.body.style.getPropertyValue('--files-w'));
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
    screen: screenChoice,
    hdr: hdrOn,
    markOver,
    sensor: sensorView,
    highlights,
    rawModeChosen: rawModeChosen ?? undefined,
    windowFit,
    histX: xScaleChosen,
    histY: hist.yScale,
    histPerSqrt: hist.countPer,
    histChannels: [...hist.channels],
    info: !$('sidebar').hidden,
    panel,
    gamut: gamutNow.el.open,
    gamutDiagram: diagram,
    hist: !$('hist-panel').classList.contains('collapsed'),
    histHeight: Number.isFinite(histH) ? histH : undefined,
    infoWidth: Number.isFinite(infoW) ? infoW : undefined,
    files: filesShown ?? undefined,
    filesWidth: Number.isFinite(filesW) ? filesW : undefined,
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

/** Whether the image's RGB has primaries. Camera RGB has none until a camera matrix, nor do data and single channels. */
const hasPrimaries = (img: DecodedImage) => !img.luminanceOnly && !img.dataKind && (!img.raw || isRec709(img.raw.mode));
/** RAW: the camera matrix behind the Rec.709 values, or behind the luminance of camera RGB. */
const matrixName = (raw: RawImage) => (raw.mode === 'fit' ? 'fitted matrix' : 'rgb_cam');
const lightName = (id: LightId) => LIGHTS.find((l) => l.id === id)!.short;
/** The space the image's colors are converted to. Without primaries there is nothing to convert: sRGB code values, as they are. */
const spaceOf = (img: DecodedImage): ScreenSpace => (hasPrimaries(img) ? screenSpace() : 'srgb');
/**
 * RAW: the picture hides clipping (rebuilt or white highlights), so the red marks don't cover it, as
 * long as the window reaches up to where the sensor clips, or as far as Auto puts it. Below that,
 * red says what it always says: above the window. The mosaic shows the recorded values, with marks.
 */
const overHidden = () => {
  const c = image?.raw?.clipped;
  // Also while they are still being rebuilt, or the picture would turn red for that time.
  return !!c && (!!c.plane || c.pending) && !mosaicShown() && params.hi >= Math.min(c.limit, autoRange(image!, false)?.[1] ?? Infinity) * (1 - 1e-6);
};
/** Whether red is left out unless it is asked for: HDR shows the values above the window, or see overHidden. */
const overOptional = () => !!image && (hdrShown() || overHidden());
/**
 * The display settings as drawn: three-channel data has no luminance to take the log of, and only
 * the RGB view of the finished image needs more than sRGB (grays, colormaps and photosites don't).
 */
const drawParams = (img: DecodedImage): DisplayParams => ({
  ...params,
  logOf: dataRgb(img) ? 'channel' : params.logOf,
  space: colorsShown() && !mosaicShown() ? spaceOf(img) : 'srgb',
  hdr: hdrShown(),
  hideOver: !markOver && overOptional(),
});

// Start the mosaic on a whole device pixel so a whole zoom never splits a photosite.
// The shader, probe and sample overlay must all use the same origin.
function displayedView() {
  if (!mosaicShown()) return view;
  const dpr = window.devicePixelRatio || 1;
  return { scale: view.scale, x: Math.round(view.x * dpr) / dpr, y: Math.round(view.y * dpr) / dpr };
}

function render() {
  const dpr = window.devicePixelRatio || 1;
  const w = Math.round(viewport.clientWidth * dpr), h = Math.round(viewport.clientHeight * dpr);
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  if (!image) return;
  updateProbe();
  const drawn = drawParams(image), origin = displayedView();
  renderer.render(
    { scale: view.scale * dpr, offsetX: origin.x * dpr, offsetY: origin.y * dpr },
    drawn,
    hover,
    image.lumaWeights,
    mosaicShown(),
    screenMatrix(image.displayMatrix, drawn.space),
    gamutMarks(),
    !isRec709(image.raw?.mode),
  );
  if (drawn.hdr) hdrOutput!.present(renderer, drawn.space);
  // Swapped in the task that draws, so the browser never shows one canvas with the other's frame.
  hdrCanvas.hidden = !drawn.hdr || !hdrOutput;
  // Mosaic and demosaiced views mark different things; zooming can switch between them.
  syncLegend();
  const raw =
    image.raw?.kind === 'cfa'
      ? `  ·  ${mosaicShown() ? `mosaic (${image.raw.pattern}${isRec709(image.raw.mode) ? ', camera × WB' : ''})` : mosaicWanted() ? `demosaiced: ${mosaicBlocked()}` : 'demosaiced'}`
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

/** Null if the worker needs the file for it. `preview` gets an image whose highlights follow later. */
function decodeInWorker(req: WorkerRequest, preview?: (img: DecodedImage) => void): Promise<DecodedImage | null> {
  return new Promise((resolve, reject) => {
    worker.onmessage = (e: MessageEvent<WorkerResponse>) => {
      if (e.data.id !== req.id) return; // the answer to an earlier request
      if (e.data.type === 'needFile') resolve(null);
      else if (e.data.type === 'error') reject(new Error(e.data.message));
      else if (e.data.image.raw?.clipped?.pending) preview?.(e.data.image);
      else resolve(e.data.image);
    };
    worker.onerror = (e) => reject(new Error(e.message || 'Worker failed'));
    worker.postMessage(req, req.buffer ? [req.buffer] : []);
  });
}

/** Fills in the arrays that the worker left out because the image on screen has them: see RawKeys. */
function fillFrom(shown: DecodedImage | null, img: DecodedImage) {
  const raw = img.raw, clipped = raw?.clipped;
  if (!raw || !shown?.raw) return;
  if (!img.data.length) img.data = shown.data;
  if (!raw.dn.length) raw.dn = shown.raw.dn;
  if (clipped?.plane?.length === 0) clipped.plane = shown.raw.clipped!.plane;
}

/** Where an image comes from. */
interface Source {
  name: string;
  getBuffer(): Promise<ArrayBuffer>;
  /** Its place in the list of files, if it is there. */
  item?: FileItem;
}
/** Of the image on screen. */
let source: Source | null = null;

/** Counts loads, so a slower earlier one can't replace what was asked for last. */
let loads = 0;
async function load(from: Source, part = 0, layer?: string, originalId?: number) {
  const { name } = from;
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
  // Another setting for the RAW file on screen: the worker still has it unpacked.
  const have = keepView ? image?.raw?.keys : undefined;
  const req: WorkerRequest = {
    type: 'decode', id, fileId, maxTextureSize: renderer.maxTextureSize, buffer: null, name, part, layer, rawOptions: { ...rawOptions, highlights }, have, preview: !!have,
  };
  let stored: Sample[] = [];
  const show = (img: DecodedImage) => {
    fillFrom(image, img);
    source = from;
    setImage(img, keepView, stored);
  };
  const preview = (img: DecodedImage) => {
    if (id !== loads) return;
    show(img);
    setBusy('Rebuilding highlights…');
  };
  setBusy(have ? `Updating ${name}…` : `Reading ${name}…`);
  try {
    let img = have ? await decodeInWorker(req, preview) : null;
    if (id !== loads) return;
    if (!img) {
      const buffer = await from.getBuffer();
      if (!keepView) stored = await files.samples(from.item, name);
      if (id !== loads) return;
      setBusy(`Decoding ${name} (${fmtBytes(buffer.byteLength)})…`);
      img = await decodeInWorker({ ...req, buffer }, preview);
      if (id !== loads) return;
      if (!img) throw new Error('the decoder lost the file');
    }
    show(img);
    reload = (p, l) => load(from, p, l, fileId);
    if (!keepView) {
      files.setCurrent(from.item ?? null);
      const { item } = from;
      // After the picture is on screen.
      if (item) setTimeout(() => makePreview(img).then((p) => files.setPreview(item, p)).catch((e) => console.warn('No preview', e)), 50);
    }
    // Only now: had this failed, the RAW image would still be on screen, its modes a click away.
    if (!img.raw) worker.postMessage({ type: 'releaseRaw' } satisfies ReleaseRaw);
  } catch (e) {
    if (id !== loads) return;
    showError(`Couldn't open ${name}: ${e instanceof Error ? e.message : String(e)}`);
    // The image on screen is still the previous one: the pickers must say so.
    if (image) {
      partPick.value = String(image.part);
      layerPick.value = image.layer;
      rawOptions = { ...image.raw?.options };
      setLights(image.raw);
      setBalances(image.raw);
      if (image.raw) highlights = image.raw.options.highlights;
      setHighlights(image.raw);
      if (image.raw) {
        showRawLevels(image.raw);
        renderInfo();
      }
    }
  } finally {
    if (id === loads) setBusy(null);
  }
}

async function loadFile(node: FileNode, item?: FileItem) {
  try {
    // One snapshot: see loadUrl.
    const file = await node.getFile();
    await load({ name: file.name, getBuffer: () => file.arrayBuffer(), item }, 0, rawMode);
  } catch (e) {
    showError(`Couldn't open ${node.name}: ${e instanceof Error ? e.message : String(e)}`);
  }
}

const files = new FilesPanel($('files-list'), {
  open: (item) => void loadFile(item.node, item),
  error: showError,
  changed: syncFiles,
});

/** Adds files and folders to the list, and opens the first file. */
async function addFiles(nodes: TreeNode[]) {
  const items = await files.add(nodes);
  // A single file is also visible without the list, so that stays closed if it was closed.
  if (!files.empty && (filesShown === null || nodes.length > 1 || nodes[0]?.kind === 'folder')) showFiles(true);
  if (items.length) void files.open(items[0]);
  else {
    // A name EXRay doesn't know: try it, but don't keep it.
    const other = nodes.find((n) => n.kind === 'file');
    if (other) void loadFile(other as FileNode);
  }
}

function showFiles(on: boolean) {
  filesShown = on;
  syncFiles();
  requestRender();
}
function syncFiles() {
  $('files').hidden = !filesShown;
  $('toggle-files').setAttribute('aria-pressed', String(!!filesShown));
  $('add-folder').hidden = !window.showDirectoryPicker;
  // Not hidden: the buttons beside it would move under the pointer.
  $<HTMLButtonElement>('clear-files').disabled = files.empty;
  const keeps = 'showOpenFilePicker' in window;
  $('files-note').textContent = files.empty ? `Drop files or folders here, or press O.${keeps ? '' : ' This browser forgets them when the page is closed.'}`
    : keeps ? '' : 'This browser forgets the list when the page is closed.';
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
  let blob: Blob | undefined;
  load({
    name,
    async getBuffer() {
      if (!blob) {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        blob = await res.blob();
      }
      return blob.arrayBuffer();
    },
  }, 0, rawMode);
}

/** `stored` are the samples saved for a newly opened file. */
function setImage(img: DecodedImage, keepView: boolean, stored: Sample[]) {
  renderer.setImage(img.width, img.height, img.data);
  renderer.setMosaic(img.raw?.kind === 'cfa' ? mosaicTable(img.width, img.height, img.raw) : null);
  const clipped = img.raw?.clipped;
  renderer.setHighlights(clipped?.plane ? { width: img.width, height: img.height, plane: clipped.plane, matrix: clipped.matrix } : null);
  const first = image === null, before = image?.raw?.mode;
  // How highlights are drawn changes where the automatic and the full window end, so the window follows.
  const refit = keepView && image && image.raw?.options.highlights !== img.raw?.options.highlights
    ? windowIs(autoRange(image)) ? autoWindow : windowIs(hist.fullRange()) ? fullWindow : null
    : null;
  image = img;
  if (!keepView || first) {
    samples = stored;
    draft = press = null;
  }
  $('reading').style.minHeight = '';
  $('empty').hidden = true;
  $('filename').textContent = img.name;
  $('filename').title = img.name;
  document.title = `${img.name} — EXRay`;

  partPick.hidden = img.parts.length < 2;
  partPick.setItems(img.parts.map((p) => ({ id: String(p.index), label: p.name ?? `part ${p.index}` })), String(img.part));

  sensorPick.hidden = img.raw?.kind !== 'cfa';
  if (img.raw) {
    rawOptions = { ...img.raw.options };
    // Only a change made here is a choice: a new file may not have the chosen mode.
    if (keepView && before !== img.raw.mode) rawModeChosen = rawMode = img.raw.mode;
  }
  showRawLevels(img.raw);
  const fallback = img.raw?.wbFallback, balance = img.raw && usedBalance(img.raw);
  const layers = img.raw
    ? RAW_MODES.filter((m) => img.raw!.modes.includes(m.id)).map((m) =>
        m.id === 'wb' && (fallback || balance!.id !== 'shot')
          ? { ...m, icon: m.id, label: 'Camera RGB × WB', note: `${fallback ? 'No as-shot balance. ' : ''}Using ${balance!.source}` }
          : { ...m, icon: m.id })
    : (img.parts[img.part]?.layers ?? []).map((l) => ({ id: l.id, label: l.label }));
  $('layer').dataset.name = img.raw ? 'Values' : 'Layer';
  $('layer').toggleAttribute('data-show-name', !!img.raw);
  layerPick.hidden = layers.length < 2;
  layerPick.setItems(layers, img.layer);
  setLights(img.raw);
  setBalances(img.raw);
  setHighlights(img.raw);
  // Offer only the channels the image has. RAW never has alpha (its alpha lane holds photosites).
  const offered = (c: ViewChannel) =>
    c === 'a' ? img.hasAlpha : c === 'l' ? !dataRgb(img) : !img.luminanceOnly || c === 'rgb';
  if (!offered(params.channel)) params.channel = 'rgb';
  // Say which R, G, B these are: a camera's own channels, or Rec.709 primaries.
  const rgbName = img.raw ? (isRec709(img.raw.mode) ? 'Rec.709 ' : 'Camera ') : '';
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
  channelPick.setItems(
    channelItems(
      { text: shortGray, label: yName },
      (c) => (xyz ? { label: chName(c) } : rgbName ? { note: rgbName + c } : {}),
    ).filter((it) => offered(it.id as ViewChannel)),
    params.channel,
  );
  const photosites = img.raw?.kind === 'cfa' && !isRec709(img.raw.mode) ? ' photosites (exact)' : '';
  histChannels.querySelectorAll<HTMLButtonElement>('button').forEach((b) => {
    b.title = b.dataset.v === 'L'
      ? img.raw ? `Estimated relative luminance Y (camera RGB through ${img.raw.mode === 'fit' ? 'the ' : ''}${matrixName(img.raw)})` : grayN === 'Y' && !img.dataKind ? 'Relative luminance Y' : `${grayN}${kindNote}`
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
  // level, while the values are camera channels; not in the Rec.709 modes, where they are mixes, nor
  // for files LibRaw had to demosaic, whose integers are LibRaw's output, not the file's.
  const dnReadout = !!img.raw && !isRec709(img.raw.mode) && img.raw.fileIntegers;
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
  autoTitle();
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
    // The new layer may have a different range. Without its highlights, the range isn't known yet.
    if (!img.raw?.clipped?.pending) setWindow(params.lo, params.hi, true);
    refit?.();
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

type Range = [number, number];
const autoRanges = new WeakMap<DecodedImage, { sdr: Range; hdr: Range } | null>();
/** The automatic window of an image, or null when it has no positive values. It ends lower while HDR shows what is above it. */
function autoRange(image: DecodedImage, hdr = hdrShown()): Range | null {
  let ranges = autoRanges.get(image);
  if (ranges === undefined) autoRanges.set(image, (ranges = findAutoRanges(image)));
  return ranges && (hdr ? ranges.hdr : ranges.sdr);
}
function findAutoRanges(image: DecodedImage): { sdr: Range; hdr: Range } | null {
  const src = rangeSource(image);
  if (!src || !src.stats.pos) return null;
  const cum = src.cum;
  // RAW: the 0.001–99.999% luminance percentiles; otherwise 0.5–99.9%.
  const [pLo, pHi] = image.raw ? [0.00001, 0.99999] : [0.005, 0.999];
  let lo = percentile(cum, pLo, src.stats);
  let hi = percentile(cum, pHi, src.stats);
  // Noise around black leaves a few values at a tiny fraction of a DN. On a log axis each halving
  // of those takes as much room as a stop of the picture, so start where the sensor does.
  if (image.raw) {
    const dn = 1 / greenLevels(image.raw).range, n = rawNoise(image.raw);
    // Noise may hide 1% of a dark photo at most.
    const floor = Math.max(dn, n?.measurable ? Math.min(n.norm, percentile(cum, 0.01, src.stats)) : 0);
    // Where highlights are cut to white, that is the white of the picture.
    if (image.raw.options.highlights === 'white' && image.raw.clipped) hi = Math.min(hi, image.raw.clipped.limit);
    lo = Math.min(Math.max(lo, floor), hi / 2);
  }
  const range = (lo: number, hi: number): Range => {
    // Under a stop wide: half a stop more on each side.
    if (hi < lo * 2) {
      lo /= Math.SQRT2;
      hi *= Math.SQRT2;
    }
    // RAW windows land exactly on the percentiles; others snap outward to quarter stops.
    return clampWindow(...(image.raw ? [lo, hi] as const : [2 ** gridFloor(Math.log2(lo), 4), 2 ** gridCeil(Math.log2(hi), 4)] as const), hist.dataBounds());
  };
  // Data such as depth has no white to be brighter than.
  const picture = !image.dataKind && !dataRgb(image);
  return { sdr: range(lo, hi), hdr: range(lo, picture ? hdrHigh(cum, src.stats, hi) : hi) };
}

function autoTitle() {
  if (!image) return;
  const grayN = grayName(image);
  const of = image.raw || (grayN === 'Y' && !image.dataKind) ? 'luminance' : dataRgb(image) ? 'R, G and B values pooled' : `${grayN} values`;
  $('win-auto').title = `Fit window to the ${image.raw ? '0.001–99.999' : '0.5–99.9'}% percentiles of positive ${of} (A)` +
    (hdrShown() && !image.dataKind && !dataRgb(image) ? '. With HDR, the high end is at 99%, so the brightest things go above SDR white, by about 3 stops at most' : '');
}

function autoWindow() {
  const range = image && autoRange(image);
  if (!range) return;
  setWindow(...range);
  syncControls();
  requestRender();
}

/** Whether the window is this one, and not moved since. */
const windowIs = (range: Range | null) => !!range && [params.lo, params.hi].every((v, i) => Math.abs(v / range[i] - 1) < 1e-6);

/** Window covers exactly the smallest to the largest positive value drawn, in any channel. */
function fullWindow() {
  const d = hist.fullRange();
  if (!image || !d) return;
  setWindow(...d);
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
/** A left press while picking: a click so far, or dragging out an area. `at` is the image point pressed. */
let press: { x: number; y: number; at: [number, number]; dragging: boolean } | null = null;
/** How far the pointer moves before a press is a drag, in CSS px. */
const DRAG_START = 4;

/** Where a pointer event is on the image, in image px. */
function imagePoint(e: { clientX: number; clientY: number }): [number, number] {
  const r = viewport.getBoundingClientRect(), origin = displayedView();
  return [(e.clientX - r.left - origin.x) / view.scale, (e.clientY - r.top - origin.y) / view.scale];
}

viewport.addEventListener('pointerdown', (e) => {
  if (!image || (e.target as HTMLElement).closest('button, .error')) return;
  // A tap, or a click before the mouse has moved, has no pointermove first.
  pointer = { clientX: e.clientX, clientY: e.clientY };
  if (isPanPress(e) || (e.button === 0 && !picking())) {
    pan = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y };
    viewport.classList.add('panning');
  } else if (e.button === 0) press = { x: e.clientX, y: e.clientY, at: imagePoint(e), dragging: false };
  else return;
  viewport.setPointerCapture(e.pointerId);
});
viewport.addEventListener('pointermove', (e) => {
  pointer = { clientX: e.clientX, clientY: e.clientY };
  if (pan) {
    view.x = pan.vx + e.clientX - pan.x;
    view.y = pan.vy + e.clientY - pan.y;
    requestRender();
  } else if (press) {
    press.dragging ||= Math.hypot(e.clientX - press.x, e.clientY - press.y) >= DRAG_START;
    if (press.dragging) dragArea(press.at, imagePoint(e));
  }
  updateProbe();
});
const endPress = (e: PointerEvent) => {
  const p = press;
  if (!pan && !p) return;
  pan = press = null;
  viewport.releasePointerCapture(e.pointerId);
  viewport.classList.remove('panning');
  if (!p) return;
  if (e.type === 'pointercancel') draft = null;
  else if (!p.dragging) pickPixel(p.at);
  if (draft && samples.some((s) => sameRect(s.rect, draft!.rect))) draft = null; // already a sample
  updateProbe();
};
viewport.addEventListener('pointerup', endPress);
viewport.addEventListener('pointercancel', endPress);
viewport.addEventListener('pointerleave', (e) => {
  // A finger leaves when it lifts: what it tapped stays read, with its add or delete button.
  if (e.pointerType === 'touch') return;
  pointer = null;
  updateProbe();
});
// While picking, two quick clicks pick two pixels.
viewport.addEventListener('dblclick', () => !picking() && fitImage());

// ---------- pixel probe ----------

/** Where the pointer is over the image; the probe is redone there when the view or image changes. */
let pointer: { clientX: number; clientY: number } | null = null;

/** Shows the pixel under the pointer: over the image, or in the color picker panel when that is open. */
function updateProbe() {
  if (!image) return;
  const [x, y] = pointer ? imagePoint(pointer).map(Math.floor) : [-1, -1];
  const pixel = x >= 0 && y >= 0 && x < image.width && y < image.height ? readPixel(image, x, y) : null;
  hist.setProbe(pixel?.marks ?? null);
  const probe = $('probe');
  probe.hidden = !pixel || picking();
  if (!probe.hidden) probe.innerHTML = pixel!.lines.join('\n');
  if (picking()) updatePicker(pixel && { lines: pixel.lines, rect: { x0: x, y0: y, x1: x, y1: y } });
  else overlay.hide();
}

/** A channel as the probe lists it: its letter in the image's data (L is luminance, or the only one) and its name. */
interface ShownChannel {
  k: ChannelKey | 'A';
  label: string;
}
function shownChannels(img: DecodedImage): ShownChannel[] {
  const chroma = img.parts[img.part]?.chromaticities;
  const list: ShownChannel[] =
    img.luminanceOnly ? [{ k: 'L', label: grayName(img) }]
    // CIE XYZ files store X, Y, Z as R, G, B; Y is the luminance.
    : (['R', 'G', 'B'] as const).map((k, c) => ({ k, label: !dataRgb(img) && chroma && isXyz(chroma) ? 'XYZ'[c] : k }));
  if (!img.luminanceOnly && !dataRgb(img) && !(chroma && isXyz(chroma))) list.push({ k: 'L', label: 'Y' });
  if (img.hasAlpha) list.push({ k: 'A', label: 'A' });
  return list;
}

/** The pixel's stored values, and its luminance (L), or the channel itself when there is just one. */
function pixelValues(img: DecodedImage, x: number, y: number) {
  const i = ((img.height - 1 - y) * img.width + x) * 4;
  const [R, G, B, A] = img.data.subarray(i, i + 4);
  const w = img.lumaWeights;
  return { R, G, B, A, L: img.luminanceOnly ? R : w[0] * R + w[1] * G + w[2] * B };
}

/** Five digits, for numbers that aren't in the file. */
const fmtComputed = (v: number) => (Number.isFinite(v) ? fmtDigits(Number(v.toPrecision(5))) : fmtValue(v));
/** RAW values: a fixed five decimals. */
const fmtRaw = (v: number) => (Number.isFinite(v) ? v.toFixed(5) : fmtValue(v));

/**
 * EXR: how to write a channel's values. Stored ones get every digit they need in their channel's
 * pixel type. Computed ones (Y, and RGB from luminance/chroma files) get five.
 */
function storedFormat(img: DecodedImage) {
  const part = img.parts[img.part];
  const map = part?.layers.find((l) => l.id === img.layer)?.map ?? {};
  const typeOf = (to: string) => part?.channels.find((c) => map[c.name] === to)?.pixelType;
  const fmt = (v: number, k: ChannelKey | 'A') => {
    const type = k === 'L' ? (img.luminanceOnly ? typeOf('Y') : undefined) : typeOf(k);
    return type === undefined ? fmtComputed(v) : fmtStored(v, type);
  };
  const width = Math.max(...(part?.channels ?? []).filter((c) => map[c.name]).map((c) => STORED_WIDTH[c.pixelType] ?? 15), 11);
  return { fmt, width };
}

/** Whether the RGB view draws colors (false color shows Y only). */
const colorsShown = () => params.channel === 'rgb' && params.mode !== 'false';
const times = (m: number[] | null, [R, G, B]: number[]) =>
  m ? [0, 1, 2].map((r) => m[r * 3] * R + m[r * 3 + 1] * G + m[r * 3 + 2] * B) : [R, G, B];
/** The matrix from the image's RGB to what the RGB view draws, null when they are the same. */
const matrixOf = (img: DecodedImage) => screenMatrix(img.displayMatrix, spaceOf(img));
/** What the RGB view gets for the image's RGB values: linear RGB of the canvas's space. */
const toScreenRgb = (img: DecodedImage, rgb: number[]) => times(matrixOf(img), rgb);
/** The same colors in linear Rec.709, which the gamut diagram works in. */
const toRec709 = (img: DecodedImage, rgb: number[]) => times(img.displayMatrix, rgb);
/** The gamut colors must fit in, by name: "Rec.709" or "P3-D65". */
const screenName = (img: DecodedImage) => screenGamut(spaceOf(img)).label;
/** Whether screenLines tests the gamut (true), why it can't, or null to say nothing. Camera RGB goes to the screen as it is. */
const gamutOf = (img: DecodedImage) => (hasPrimaries(img) ? true : img.raw ? 'camera RGB, drawn unconverted' : null);
const COLORS = ['red', 'green', 'blue', 'green'];
const Colors = ['Red', 'Green', 'Blue', 'Green'];
/** A number with its channel's letter before it. */
const channel = (c: number, text: string, cls = '') => `<span class="k${'RGB'[c]}">${'RGB'[c]}</span> <span class="${cls}">${text}</span>`;

// What the explanations in the sidebar say (see tips.ts). They repeat the calculation with the pixel's numbers.

/** "0.2126 × R 3.21297 + 0.7152 × G 0.32109": a row of a matrix times a color. */
const sumText = (weights: number[], values: number[], fmt: (v: number) => string, names: ArrayLike<string> = 'RGB') =>
  weights.map((w, c) => ({ w, text: `${Math.abs(w).toFixed(4)}\u00a0×\u00a0${names[c]}\u00a0${fmt(values[c])}` })).filter(({ w }) => w !== 0)
    .map(({ w, text }, i) => (i ? (w < 0 ? ' − ' : ' + ') : w < 0 ? '−' : '') + text).join('');
/** The luminance of a pixel: where its weights come from. */
const lumaTip = (img: DecodedImage, rgb: number[], L: number, fmt: (v: number) => string) =>
  `Luminance: how bright the color is, whatever its hue.\n${sumText(img.lumaWeights, rgb, fmt)} = ${fmt(L)}\n` +
  (img.raw && isRec709(img.raw.mode) ? "The weights are fixed by the standard Rec. ITU-R BT.709: how much its red, green and blue each add to the brightness of white. Green adds most, because the eye is most sensitive to it. Y is an estimate, because a camera doesn't see colors exactly as the eye does."
    : `The weights: ${lumaSource(img)}.`);
/** One channel of the canvas's RGB. */
const screenTip = (img: DecodedImage, rgb: number[], v: number, c: number, fmt: (v: number) => string) =>
  `The same color, as an amount of ${screenName(img)}'s ${COLORS[c]}.\n${sumText(matrixOf(img)!.slice(c * 3, c * 3 + 3), rgb, fmt)} = ${fmt(v)}\n` +
  `The factors follow from the primaries of both color spaces.${v < 0 ? ` Below 0: ${screenName(img)} can't show this color.` : ''}`;
const screenNameTip = (img: DecodedImage) =>
  `${screenName(img)} is the screen gamut chosen in the toolbar. Its red, green and blue are other colors than those of ${img.raw ? 'Rec.709' : 'the file'}, so the same color has other numbers.`;
/** RAW: what 1 stands for. */
const oneTip = (raw: RawImage) => `1 is where ${raw.ref.name} photosites reach their white level, ${fmtDnLevel(raw.ref.white)} DN.`;
const oneRgbTip = (raw: RawImage) => `1, 1, 1 is the brightest neutral color that green can record. Other channels can go above 1.${raw.clipped ? '' : ` ${oneTip(raw)}`}`;
/** RAW: the camera matrix in use, from camera RGB × WB to Rec.709; null where the values are Rec.709 or camera RGB as they are. */
const cameraMatrix = (raw: RawImage) => {
  const m = !isRec709(raw.mode) ? null : raw.mode === 'fit' ? raw.fit!.matrix : raw.rgbCam;
  return m?.every((v, i) => v === (i % 4 ? 0 : 1)) ? null : m;
};
const matrixTip = (raw: RawImage) =>
  raw.mode === 'fit' ? `a matrix calculated from published sensor sensitivities for ${lightName(raw.fit!.light)}` : "LibRaw's matrix for this camera (rgb_cam)";

/** RAW: the pixel in the canvas's RGB, where that differs from the values read out. */
const rawScreenLine = (img: DecodedImage, rgb: number[]) =>
  matrixOf(img) ? [`${toScreenRgb(img, rgb).map((v, c) => tip(screenTip(img, rgb, v, c, fmtRaw), channel(c, fmtRaw(v), v < 0 ? 'out' : ''))).join('  ')}  ${tip(screenNameTip(img), `<span class="ev">${screenName(img)}</span>`)}`] : [];

const cameraTip = (raw: RawImage) =>
  `The camera's red, green and blue after white balance, before the camera matrix mixes them. A white or gray has three equal numbers here. ${oneTip(raw)}\nWhite balance: ${raw.wbSource}.`;
/** RAW: one channel of camera RGB × WB. */
function cameraValueTip(raw: RawImage, { n, own }: CameraValue, c: number): string {
  const from = raw.kind === 'linear' ? 'It is calculated from the raw number beside it' : own ? 'It is the photosite of this pixel' : `It is the mean of the ${n} nearest ${COLORS[c]} photosites`;
  const clip = raw.clip[c];
  return `The camera's own ${COLORS[c]}, × ${raw.wb[c].toFixed(4)} for white balance. ${from}.${clip ? `\nAt the white level in use, ${COLORS[c]} ends at ${fmtRaw(clip.value)}.` : ''}`;
}
const DEMOSAIC_TIP = 'Each photosite records one color. The two missing ones are the mean of the nearest photosites that have them.';
const clippedTip = (hit: string[]) =>
  `A photosite at the limit of the sensor is part of ${hit.length > 1 ? 'these channels' : 'this channel'}, so the light was stronger than the number says${hit.length === 3 ? '. With all three clipped, the color here comes from the white balance, not from the scene' : ''}.`;
interface CameraValue {
  value: number;
  /** How many photosites it is the mean of, and whether it is the pixel's own one. */
  n: number;
  own: boolean;
}
/** RAW: camera RGB × WB of a pixel, and for a mosaic how many photosites each number is the mean of. */
function cameraRgb(img: DecodedImage, raw: RawImage, x: number, y: number): CameraValue[] {
  const w = img.width, { cellW: cw, cellH: ch, cellBlack, cellScale } = raw;
  if (raw.kind === 'linear') return [0, 1, 2].map((c) => ({ value: (raw.dn[(y * w + x) * 3 + c] - cellBlack[c]) * cellScale[c], n: 1, own: true }));
  const site = raw.cellColor.map((c) => (c === 3 ? 1 : c)), cellAt = (xx: number, yy: number) => (yy % ch) * cw + (xx % cw);
  const offsets = demosaicOffsets(site, cw, ch), cell = cellAt(x, y);
  const at = (xx: number, yy: number) => (raw.dn[yy * w + xx] - cellBlack[cellAt(xx, yy)]) * cellScale[cellAt(xx, yy)];
  return [0, 1, 2].map((k) => ({ ...demosaicAt(at, w, img.height, site, cw, ch, offsets[cell * 3 + k], k, x, y), own: site[cell] === k }));
}
/** RAW: one channel of the values read out. `camera` has the pixel before the camera matrix, if there is one. */
function valueTip(raw: RawImage, camera: number[] | null, v: number, c: number): string {
  const matrix = cameraMatrix(raw);
  if (camera && matrix) {
    return `The amount of Rec.709's ${COLORS[c]}, mixed from all three camera channels by ${matrixTip(raw)}.\n${sumText(matrix.slice(c * 3, c * 3 + 3), camera, fmtRaw)} = ${fmtRaw(v)}\n${oneRgbTip(raw)}`;
  }
  return isRec709(raw.mode) ? `The amount of Rec.709's ${COLORS[c]}, as LibRaw calculated it.` : `The camera's own ${COLORS[c]}${raw.mode === 'cam' ? '' : `, × ${raw.wb[c].toFixed(4)} for white balance`}. ${oneTip(raw)}`;
}
const blackSource = (raw: RawImage) => levelSource(raw.blacks, raw.options.black);
const whiteSource = (raw: RawImage) => levelSource(raw.whites, raw.options.white);
function levelSource<T extends string>(list: LevelCandidate<T>[], used: T): string {
  const c = list.find((l) => l.id === used);
  return c ? `\nSource: ${c.label}. ${c.source.replace(/\.$/, '')}.` : '';
}
/** RAW: a raw number, for its explanation. `level` is the DN from which it counts as clipped. */
const dnTip = (raw: RawImage, what: string, dn: number, level = raw.clipped ? Infinity : NaN) =>
  `${what}: ${dn} DN, ${raw.fileIntegers ? 'the integer in the file' : "an integer from LibRaw, not the file's own"}.` +
  (dn >= level ? ` It is clipped: from ${level} DN up, the sensor can't tell how much stronger the light was.` : '');

/** What the probe says about a pixel, as lines of HTML, and its marks on the histogram. */
interface PixelReading {
  lines: string[];
  marks: Partial<Record<ChannelKey, number>> | null;
}
const FILE_TIP = "The values stored in the file, in the file's own RGB.";
/** EXR: what a channel's number is. */
function fileTip(img: DecodedImage, px: ReturnType<typeof pixelValues>, k: ChannelKey | 'A', label: string): string {
  if (k === 'A') return 'Alpha, as stored in the file: how much of the pixel is covered. 1 is opaque.';
  if (k === 'L' && !img.luminanceOnly) return lumaTip(img, [px.R, px.G, px.B], px.L, fmtComputed);
  const stored = img.parts[img.part]?.layers.some((l) => l.id === img.layer && Object.values(l.map).includes(k === 'L' ? 'Y' : k));
  const space = rgbSpace(img);
  return `${label}${stored ? ', as stored in the file' : ', calculated from the channels in the file'}.${space ? ` The values are ${space}. They are linear: twice the number is twice the light.` : ''}`;
}
function readPixel(img: DecodedImage, x: number, y: number): PixelReading {
  const px = pixelValues(img, x, y);
  const { R, G, B, L } = px;
  if (img.raw) return readRawPixel(img, img.raw, x, y, R, G, B, L);
  const { fmt, width } = storedFormat(img);
  // What the RGB view makes of the pixel: the canvas's linear RGB (where the file's RGB is something
  // else), then the code values on screen.
  const m = matrixOf(img);
  const onScreen = colorsShown();
  const disp = toScreenRgb(img, [R, G, B]);
  const lines = [coordLine(x, y)];
  if (onScreen && m) {
    const name = screenName(img);
    lines.push(`<span class="ev">  ${' '.repeat(width - 4)}${tip(FILE_TIP, 'file')}     ${' '.repeat(Math.max(0, 11 - name.length))}${tip(screenNameTip(img), name)}</span>`);
  }
  for (const { k, label } of shownChannels(img)) {
    const c = 'RGB'.indexOf(k);
    let line = tip(fileTip(img, px, k, label), `<span class="k${k}">${escapeHtml(label)}</span> ${fmt(px[k], k).padStart(width)}`);
    if (onScreen && m && c >= 0) line += `   ${tip(screenTip(img, [R, G, B], disp[c], c, fmtComputed), channel(c, fmtComputed(disp[c]).padStart(11), disp[c] < 0 ? 'out' : ''))}`;
    lines.push(line);
  }
  if (onScreen) lines.push(...screenLines(img, disp, L, gamutOf(img)));
  return { lines, marks: img.luminanceOnly ? { L } : dataRgb(img) ? { R, G, B } : { R, G, B, L } };
}

/** "3.2× 1.5× 0.41×": code values as light, in multiples of SDR white. */
const timesWhite = (code: number[]) => code.map((c) => `${lightOf(c) >= 1000 ? lightOf(c).toFixed(0) : lightOf(c).toPrecision(3)}×`);
/** "+1.68 stops": how far the brightest channel is above SDR white. */
const stopsOver = (code: number[]) => `+${Math.log2(lightOf(Math.max(...code))).toFixed(2)} stops`;

/** Whether the low end of the window shifts values by enough to mention. */
const hasLow = (p: DisplayParams) => p.blackPoint && Math.abs(p.lo) > p.hi * 1e-5;
const SDR_TIP = 'SDR white is the white of an ordinary page.';
/** How the display window and the curve turn values into what is drawn. */
function windowTip(img: DecodedImage, p: DisplayParams): string {
  const set = windowIs(autoRange(img)) ? ' (set by Auto, from the brightness of most of the image)' : windowIs(hist.fullRange()) ? ' (set by Full: the largest value in the image, in any channel)' : '';
  const range = `${fmtValue(p.lo)} to ${fmtValue(p.hi)}${set}`;
  if (p.mode === 'log') return `The window of values that is drawn from black to full brightness: ${range}. In the Log₂ mode, each doubling of the value is the same step in brightness.`;
  return (p.blackPoint ? `The window of values that is drawn from black to full brightness: ${range}.\n${hasLow(p) ? `(value − ${fmtValue(p.lo)}) ÷ (${fmtValue(p.hi)} − ${fmtValue(p.lo)})` : `value ÷ ${fmtValue(p.hi)}`}`
    : `Every value is divided by the high end of the window, ${fmtValue(p.hi)}${set}, which is therefore drawn at full brightness.`) +
    `\nThe Curve menu then sets how the result is encoded for the screen.`;
}
/** One channel of what is drawn: how its value (`v`, in the canvas's RGB) became its code value. */
function codeTip(v: number, code: number, c: number, space: string, p: DisplayParams, beyond: boolean): string {
  const result = beyond ? `${timesWhite([code])[0]} the light of SDR white` : `${to8bit([code])[0]} of 255`;
  if (p.mode === 'log') return `${Colors[c]} on the screen: ${result}. ${p.logOf === 'luminance' ? "The pixel's luminance sets how bright it is drawn, and its color is kept." : `From ${space} ${COLORS[c]} ${fmtComputed(v)}.`}`;
  const t = p.blackPoint ? (v - p.lo) / (p.hi - p.lo) : v / p.hi, value = image!.raw ? fmtRaw(v) : fmtComputed(v);
  const from = hasLow(p) ? `(${value} − ${fmtValue(p.lo)}) ÷ (${fmtValue(p.hi)} − ${fmtValue(p.lo)})` : `${value} ÷ ${fmtValue(p.hi)}`;
  const curve = TRANSFERS.find((x) => x.id === p.transfer)!.label;
  return `${Colors[c]} on the screen: ${result}.\n${from} = ${Number(t.toPrecision(3))} of the window${p.transfer === 'none' ? '' : `, then the ${curve} curve`}${t < 0 ? '. Below 0 is drawn as 0' : t > 1 && !p.hdr ? '. Above 1 is drawn as 1' : ''}.`;
}

/**
 * The probe's last lines in the RGB view: whether the color fits the canvas's gamut, and the color
 * drawn, as it is without marks. `disp` is what the screen gets, in linear RGB of `space`, and `Y`
 * the pixel's luminance. For `gamut`, see gamutOf.
 */
function screenLines(img: DecodedImage, disp: number[], Y: number, gamut: true | string | null, space = spaceOf(img)): string[] {
  const lines: string[] = [], name = screenGamut(space).label;
  if (gamut !== null) {
    const below = ['R', 'G', 'B'].filter((_, c) => disp[c] < 0).join(', ');
    const finite = disp.every(Number.isFinite);
    // Near black, sensor noise alone takes a channel below 0.
    const outside = `outside ${name}${img.raw ? ' (or noise)' : ''}: `;
    const [text, out] =
      gamut !== true ? [`none: ${gamut}`, false]
      : !finite ? ['–', false]
      : Y < 0 ? ['Y below 0', false]
      : below ? [`${outside}${below} < 0`, true]
      : [`inside ${name}`, false];
    const why = gamut !== true ? 'Camera RGB has no primaries, so it has no gamut to compare. It is drawn as it is.'
      : `Whether ${name}, the screen gamut, can show this color. It can if none of the three ${name} numbers is below 0. Numbers above 1 only mean that it is bright.`;
    lines.push(tip(why, `<span class="ev">gamut </span> <span class="${out ? 'out' : ''}">${escapeHtml(text.padEnd(outside.length + 8))}</span>`));
  }
  const p = { ...drawParams(img), space }, code = rgbToCode(disp, Y, p);
  const how = params.mode === 'log' ? 'log₂ window' : params.blackPoint ? 'window, ' : `÷ ${fmtValue(params.hi)}${rawReadout() ? ` (${img.raw!.ref.name} ${fmtLinear(params.hi)} DN)` : ''}, `;
  const encoding = params.mode === 'log' ? '' : TRANSFERS.find((t) => t.id === params.transfer)!.label.replace('None', 'no encoding');
  const inP3 = space === 'p3' ? ' P3' : '';
  const beyond = p.hdr && !!code?.some((c) => c > 1);
  const codeTips = code?.map((v, c) => codeTip(disp[c], v, c, name, p, beyond));
  const howTip = tip(windowTip(img, p), `${how}${encoding}`);
  const chip = code && `${tip('What is drawn on the screen, without clipping marks.', '<span class="ev">screen</span>')} <i class="chip" style="background: ${cssColor(to8bit(code), space)}"></i>`;
  const numbers = code && (beyond ? timesWhite(code) : to8bit(code).map((c) => String(c).padStart(3))).map((t, c) => tip(codeTips![c], t)).join(' ');
  lines.push(
    !code ? '<span class="ev">screen</span> NaN / Inf mark'
    : beyond ? `${chip} ${numbers}  <span class="ev">${tip(SDR_TIP, 'SDR white')}${inP3}, ${howTip}</span>`
    : `${chip} ${numbers}  <span class="ev">${p.hdr ? 'as ' : ''}${tip(`Red, green and blue from 0 to 255, as in an ordinary image file${space === 'p3' ? '. They are Display P3 numbers: in sRGB, the same color has others' : ''}.`, `8-bit${inP3}`)}, ${howTip}</span>`,
  );
  // Always there in HDR, so the probe keeps its height.
  const hdrLabel = tip(`Whether the color uses the extra brightness of an HDR screen: a channel is above the high end of the window, ${fmtValue(params.hi)}. ${SDR_TIP}`, '<span class="ev">HDR   </span>');
  if (p.hdr) lines.push(`${hdrLabel} ${beyond ? `${stopsOver(code!)} over SDR white  <span class="ev">swatch stops at SDR white</span>` : '<span class="ev">not above SDR white</span>'}`);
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
  return tip(coordTip(img), `x ${pad(x, x0, img.width)}  y ${pad(y, y0, img.height)}`);
}

const coordTip = (img: DecodedImage) =>
  img.raw ? 'Column and row, counted from 0 at the top left of the sensor area shown.'
  : "Column and row in the file's own coordinates, which start at the corner of its data window.";

function readRawPixel(img: DecodedImage, raw: RawImage, x: number, y: number, R: number, G: number, B: number, L: number): PixelReading {
  const names = ['R', 'G', 'B', 'G2'];
  const chOf = (c: number) => (c === 3 ? 1 : c);
  const { width: w, height: h } = img;
  const lines = [coordLine(x, y)];
  const val = (v: number) => fmtRaw(v).padStart(9);
  const onScreen = colorsShown();
  const gamut = gamutOf(img);

  if (raw.kind === 'linear') {
    // Three raw integers per pixel, nothing interpolated.
    const head = raw.fileIntegers ? '   raw DN' : '   LibRaw';
    const camera = cameraMatrix(raw) && cameraRgb(img, raw, x, y), hit = clippedAt(raw, w, h, x, y);
    const column = camera ? `  ${tip(cameraTip(raw), 'RGB × WB')}` : '';
    lines.push(`<span class="ev">${head}${column}     value${isRec709(raw.mode) ? ' (Rec.709)' : ''}</span>`);
    [R, G, B].forEach((v, c) => {
      const dn = raw.dn[(y * w + x) * 3 + c];
      const before = camera ? ` ${tip(cameraValueTip(raw, camera[c], c), val(camera[c].value))}` : '';
      const clipped = hit.includes(names[c]) ? ` <span class="ev">${tip(clippedTip([names[c]]), 'clipped')}</span>` : '';
      lines.push(`<span class="k${names[c]}">${names[c]}</span> ${tip(dnTip(raw, Colors[c], dn, raw.clipped?.cellLevel[c]), String(dn).padStart(7))}${before} ${tip(valueTip(raw, camera && camera.map((v) => v.value), v, c), val(v))}${clipped}`);
    });
    const drawn = drawnInstead(img, x, y), shown = drawn ?? [R, G, B];
    lines.push(tip(lumaTip(img, [R, G, B], L, fmtRaw), `<span class="kL">Y</span> ${''.padStart(camera ? 17 : 7)} ${val(L)} <span class="ev">est. luminance</span>`), ...drawnLine(img, drawn, hit));
    if (onScreen) lines.push(...rawScreenLine(img, shown), ...screenLines(img, toScreenRgb(img, shown), drawn ? lumaOf(img, drawn) : L, gamut));
    return { lines, marks: { R, G, B, L } };
  }

  // The 3×3 photosites around the cursor, as raw integers in their own colors.
  const cellAt = (xx: number, yy: number) => (yy % raw.cellH) * raw.cellW + (xx % raw.cellW);
  lines.push(`<span class="ev">${tip('The photosite of this pixel, in the middle, and its eight neighbors. Each one has a filter and records only red, green or blue. DN (digital number) is the integer in the file.', 'photosites (raw DN)')}</span>`);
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
      const what = `${Colors[c]} photosite${dx || dy ? '' : ' of this pixel'}${names.includes('G2') && c === 3 ? ' of the second kind, which shares its rows on the sensor with blue' : ''}`;
      row.push(tip(dnTip(raw, what, raw.dn[yy * w + xx], raw.clipped?.cellLevel[cellAt(xx, yy)]), `<span class="k${names[chOf(c)]}${dx || dy ? '' : ' here'}">${text}</span>`));
    }
    lines.push(row.join(' '));
  }
  const cell = cellAt(x, y), site = raw.cellColor[cell];
  const dn = raw.dn[y * w + x], black = raw.cellBlack[cell];
  const v = (dn - black) * raw.cellScale[cell];
  // Every photosite shares one divisor, the green range, so channel ratios stay as recorded.
  const formula = (c: number, bl: number) => {
    const wbNote = raw.mode === 'cam' ? '' : ` × WB ${raw.wb[chOf(c)].toFixed(3)}`;
    return `${`${names[c]}:`.padEnd(3)} (DN − ${fmtDnLevel(bl)}) ÷ ${fmtDnLevel(raw.ref.range)} ${raw.ref.name} range${wbNote}`;
  };
  // Padded to the longest of the photosites' formulas, so the probe keeps its width as the pointer moves.
  const formulaWidth = Math.max(...Array.from(raw.cellColor, (c, i) => formula(c, raw.cellBlack[i]).length));
  const color = COLORS[site], gain = raw.wb[chOf(site)];
  // The same text as formula(), with an explanation for each part.
  const parts = `${`${names[site]}:`.padEnd(3)} (${tip(`The raw number of this photosite: ${dn}.`, 'DN')} − ${tip(`Black level: what a ${color} photosite reads without light.${blackSource(raw)}`, fmtDnLevel(black))}) ÷ ` +
    tip(`White level minus black level of ${raw.ref.name}: ${fmtDnLevel(raw.ref.white)} − ${fmtDnLevel(raw.ref.black)}. Every photosite is divided by this same number, so 1 is where ${raw.ref.name} reaches its white level.${whiteSource(raw)}`, `${fmtDnLevel(raw.ref.range)} ${raw.ref.name} range`) +
    (raw.mode === 'cam' ? '' : ` × ${tip(`White balance: the gain of ${color}, relative to green. The gains make a neutral surface come out with equal red, green and blue.\nSource: ${raw.wbSource}.`, `WB ${gain.toFixed(3)}`)}`);
  lines.push(`<span class="ev">${parts}${' '.repeat(formulaWidth - formula(site, black).length)}</span>`);
  lines.push(`<span class="k${names[chOf(site)]}">${names[site].padEnd(2)}</span> ${tip(dnTip(raw, `${Colors[site]} photosite of this pixel`, dn, raw.clipped?.cellLevel[cell]), String(dn).padStart(6))} → ` +
    tip(`The result of the formula above: (${dn} − ${fmtDnLevel(black)}) ÷ ${fmtDnLevel(raw.ref.range)}${raw.mode === 'cam' ? '' : ` × ${gain.toFixed(4)}`} = ${v.toFixed(5)}\nThe camera's own ${color}, not that of Rec.709 or the screen. ${oneTip(raw)}`, v.toFixed(5)));

  if (mosaicShown()) {
    // Drawn in its own color only: one channel, whatever the others would be here.
    if (onScreen) lines.push(...screenLines(img, [0, 1, 2].map((c) => (c === chOf(site) ? v : 0)), v, 'one photosite, one channel', 'srgb'));
    // In the Rec.709 modes the histogram's R/G/B are Rec.709 channels: a camera photosite has no place there.
    return { lines, marks: isRec709(raw.mode) ? null : { [names[chOf(site)]]: v } };
  }
  const drawn = drawnInstead(img, x, y), hit = clippedAt(raw, w, h, x, y);
  // Demosaiced values: only the photosite's own channel is measured; the others are bilinear means.
  // In the Rec.709 modes, the camera's RGB comes first: the matrix then mixes its channels.
  const mixed = isRec709(raw.mode), camera = mixed ? cameraRgb(img, raw, x, y) : null;
  if (camera) {
    // Where unequal limits show: a clipped white is already pink here.
    const clipped = hit.length ? `  <span class="ev">${tip(clippedTip(hit), `${hit.join(' ')} clipped`)}</span>` : '';
    lines.push(`<span class="ev">${tip(DEMOSAIC_TIP, 'demosaiced (bilinear)')}, ${tip(cameraTip(raw), 'camera RGB × WB')}</span>`);
    lines.push(camera.map((v, c) => tip(cameraValueTip(raw, v, c), channel(c, fmtRaw(v.value)))).join('  ') + clipped);
  }
  lines.push(mixed
    ? `<span class="ev">${tip(`The camera's red, green and blue are not those of a standard color space. ${matrixTip(raw).replace(/^./, (c) => c.toUpperCase())} converts them to linear Rec.709, which has the primaries of sRGB.`, `× ${matrixName(raw)} → Rec.709`)}</span>`
    : `<span class="ev">${tip(DEMOSAIC_TIP, 'demosaiced (bilinear)')}, camera RGB</span>`);
  [R, G, B].forEach((value, c) => {
    const own = c === chOf(site), isClipped = !mixed && hit.includes(names[c]);
    const tag = mixed ? tip(`Each of these numbers contains all three camera channels${hit.length ? `, and ${hit.join(', ')} ${hit.length > 1 ? 'are' : 'is'} clipped` : ''}.`, 'mixed')
      : tip(own ? 'Measured here, by the photosite of this pixel.' : `The mean of the nearest ${COLORS[c]} photosites: this pixel's own one is ${color}.`, own ? 'photosite' : 'interpolated') + (isClipped ? `, ${tip(clippedTip([names[c]]), 'clipped')}` : '');
    lines.push(`<span class="k${names[c]}">${names[c]} </span>${tip(valueTip(raw, camera && camera.map((v) => v.value), value, c), val(value))} <span class="ev">${tag}</span>`);
  });
  lines.push(tip(lumaTip(img, [R, G, B], L, fmtRaw), `<span class="kL">Y </span>${val(L)} <span class="ev">est. luminance</span>`), ...drawnLine(img, drawn, hit));
  if (onScreen) {
    const shown = drawn ?? [R, G, B];
    lines.push(...rawScreenLine(img, shown), ...screenLines(img, toScreenRgb(img, shown), drawn ? lumaOf(img, drawn) : L, gamut));
  }
  // Where the histogram counts this pixel: as drawn, but photosites as recorded.
  const [r, g, b] = mixed && drawn ? drawn : [R, G, B];
  return { lines, marks: { R: r, G: g, B: b, L: drawn ? lumaOf(img, drawn) : L } };
}

const lumaOf = (img: DecodedImage, [r, g, b]: number[]) => img.lumaWeights[0] * r + img.lumaWeights[1] * g + img.lumaWeights[2] * b;
/** RAW: the RGB drawn in place of a pixel's recorded values, or null where those are drawn. */
function drawnInstead(img: DecodedImage, x: number, y: number): number[] | null {
  return drawnRgb(img.raw?.clipped, (img.height - 1 - y) * img.width + x);
}
/** RAW: the camera channels of a demosaiced pixel that a clipped photosite is part of. */
function clippedAt(raw: RawImage, w: number, h: number, x: number, y: number): string[] {
  const c = raw.clipped;
  if (!c) return [];
  if (raw.kind === 'linear') return ['R', 'G', 'B'].filter((_, k) => raw.dn[(y * w + x) * 3 + k] >= c.cellLevel[k]);
  const site = raw.cellColor.map((k) => (k === 3 ? 1 : k)), cell = (y % raw.cellH) * raw.cellW + (x % raw.cellW);
  const parts = demosaicOffsets(site, raw.cellW, raw.cellH);
  return ['R', 'G', 'B'].filter((_, k) => parts[cell * 3 + k].dx.some((dx, i) => {
    const xx = x + dx, yy = y + parts[cell * 3 + k].dy[i];
    return xx >= 0 && yy >= 0 && xx < w && yy < h && raw.dn[yy * w + xx] >= c.cellLevel[(yy % raw.cellH) * raw.cellW + (xx % raw.cellW)];
  }));
}
/**
 * The probe's line for what is drawn in place of clipped highlights. There in every pixel of a photo
 * that has some, so the probe keeps its height. "≈" goes before each estimated number.
 */
function drawnLine(img: DecodedImage, drawn: number[] | null, hit: string[]): string[] {
  const raw = img.raw!;
  if (!raw.clipped?.plane) return [];
  const white = raw.options.highlights === 'white';
  const label = tip(white ? 'Clipped highlights are drawn white: every channel is cut where the first one clips. These numbers are drawn instead of the recorded ones.'
    : 'What is drawn instead of the recorded numbers: clipped channels are estimated from the others and from the color around them. A dash means that the recorded ones are drawn.', `<span class="ev">${white ? 'cut to' : 'rebuilt'.padEnd(6)}</span>`);
  if (!drawn) return [`${label} <span class="ev">–</span>`];
  const all = isRec709(raw.mode);
  return [`${label} ${drawn.map((v, c) => {
    const k = 'RGB'[c];
    const estimate = !white && (all || hit.includes(k));
    return tip(`${Colors[c]} as drawn${estimate ? ': an estimate, not a measurement' : ''}.`, `<span class="k${k}">${k}</span> ${estimate ? '≈' : ''}${v.toFixed(2)}`);
  }).join('  ')}  <span class="ev">${white ? 'drawn' : 'estimate, drawn'}</span>`];
}

// ---------- color picker: areas and samples ----------

/** The current file's samples, in the order added. */
let samples: Sample[] = [];
/** The pixel clicked or area dragged last, or being dragged, and not added; like a sample, but not in the list. */
let draft: { rect: Rect; corner: Corner } | null = null;
/** The sample whose list entry is hovered. */
let listed: Sample | null = null;

const overlay = new SampleOverlay($('zoom-label'), {
  onAdd() {
    if (!draft) return;
    addSample(draft.rect, draft.corner);
    draft = null;
    updateProbe();
  },
  onDelete: deleteSample,
});

function samplesChanged() {
  files.saveSamples(source?.item, image!.name, samples).then((ok) => {
    if (!ok) showError("Samples couldn't be saved: the browser's storage is full or blocked. They stay until the page is closed.");
  });
  updateProbe();
}
function addSample(rect: Rect, corner: Corner) {
  if (samples.some((s) => sameRect(s.rect, rect))) return;
  samples.push({ name: nextName(samples, rect), rect, corner });
  samplesChanged();
}
function deleteSample(s: Sample) {
  samples = samples.filter((o) => o !== s);
  if (listed === s) listed = null;
  samplesChanged();
}

/** A click while picking: makes the draft that pixel, or drops it when the click is not on the image. */
function pickPixel(at: [number, number]) {
  draft = null;
  const [x, y] = at.map(Math.floor);
  if (!image || x < 0 || y < 0 || x >= image.width || y >= image.height) return;
  draft = { rect: shiftRect({ x0: x, y0: y, x1: x, y1: y }, ...sampleOrigin(image)), corner: [true, true] };
}

/** Makes the draft cover every pixel between two image points, as far as the image goes. */
function dragArea([ax, ay]: [number, number], [bx, by]: [number, number]) {
  if (!image) return;
  const x0 = Math.max(0, Math.floor(Math.min(ax, bx))), x1 = Math.min(image.width - 1, Math.floor(Math.max(ax, bx)));
  const y0 = Math.max(0, Math.floor(Math.min(ay, by))), y1 = Math.min(image.height - 1, Math.floor(Math.max(ay, by)));
  draft = x0 > x1 || y0 > y1 ? null : { rect: shiftRect({ x0, y0, x1, y1 }, ...sampleOrigin(image)), corner: [bx >= ax, by >= ay] };
}

/** A sample's place in the image shown, or null when that doesn't hold all of it. */
function placed(img: DecodedImage, rect: Rect): Rect | null {
  const [ox, oy] = sampleOrigin(img);
  const r = shiftRect(rect, -ox, -oy);
  return r.x0 >= 0 && r.y0 >= 0 && r.x1 < img.width && r.y1 < img.height ? r : null;
}

/** Statistics by area, for each decoded image. */
const statsCache = new WeakMap<DecodedImage, Map<string, AreaStats>>();
/** Measuring more pixels than this takes long enough to make dragging stutter. */
const SLOW_AREA = 1e6;
let measureTimer = 0;
/** The statistics of `r`; null while a large area is still being dragged, until the pointer rests. */
function measured(img: DecodedImage, r: Rect, dragging = false): AreaStats | null {
  let cache = statsCache.get(img);
  if (!cache) statsCache.set(img, (cache = new Map()));
  const space = spaceOf(img), key = `${space},${r.x0},${r.y0},${r.x1},${r.y1}`;
  const known = cache.get(key);
  if (known) return known;
  const measure = () => {
    // Dragging leaves many areas behind; start over now and then.
    if (cache.size > 500) cache.clear();
    const stats = areaStats(img, r, space === 'srgb' ? null : matrixOf(img));
    cache.set(key, stats);
    return stats;
  };
  clearTimeout(measureTimer);
  if (!dragging || pixelCount(r) <= SLOW_AREA) return measure();
  measureTimer = window.setTimeout(() => {
    measure();
    updateProbe();
  }, 120);
  return null;
}

/** The RGB and luminance a pixel is drawn with: RAW highlights can be rebuilt or white. */
function drawnPixel(img: DecodedImage, x: number, y: number): { rgb: number[]; L: number } {
  const drawn = drawnInstead(img, x, y);
  if (drawn) return { rgb: drawn, L: lumaOf(img, drawn) };
  const px = pixelValues(img, x, y);
  return { rgb: [px.R, px.G, px.B], L: px.L };
}
/** An area in the canvas's linear RGB; undefined where the image's values are that already. */
const converted = (img: DecodedImage, s: AreaStats) => (spaceOf(img) === 'srgb' ? s.rec709 : s.screen);
/**
 * An area's mean RGB as the RGB view gets it, the same color in linear Rec.709, and mean luminance.
 * For RAW camera RGB, from the photosites, unless highlights in the area aren't drawn as recorded.
 */
function meanColor(img: DecodedImage, s: AreaStats): { rgb: number[]; rec709: number[]; L: number } {
  const own = s.drawn?.slice(0, 3) ?? (img.raw && !isRec709(img.raw.mode) && s.sites ? s.sites : [s.R, s.G, s.B]);
  const means = (c: Summary[]) => c.map((v) => v.mean);
  return { rgb: means(converted(img, s) ?? own), rec709: means(s.rec709 ?? own), L: (s.drawn?.[3] ?? s.L).mean };
}

/** "x 12…50  y 30…61 · 39 × 32 px", in the coordinates the probe shows. */
function areaLine(img: DecodedImage, r: Rect) {
  const [x0, y0] = img.parts[img.part]?.dataWindow ?? [0, 0];
  if (isPixel(r)) return `x ${r.x0 + x0}  y ${r.y0 + y0}`;
  return `x ${r.x0 + x0}…${r.x1 + x0}  y ${r.y0 + y0}…${r.y1 + y0} · ${r.x1 - r.x0 + 1} × ${r.y1 - r.y0 + 1} px`;
}

/** EXR: the RGB the file's values are in, and whether that is assumed. Null for data and single channels. */
function rgbSpace(img: DecodedImage): string | null {
  if (img.luminanceOnly || img.dataKind) return null;
  const c = img.parts[img.part]?.chromaticities;
  if (!c) return 'Rec.709 (assumed: the file has no chromaticities)';
  if (!usableChromaticities(c)) return "Rec.709 (assumed: the file's chromaticities are unusable)";
  return isXyz(c) ? 'CIE XYZ' : img.displayMatrix ? "RGB in the file's primaries" : 'Rec.709';
}

/** Mean, min and max of an area per channel. RAW has the raw integers too, and says what each value comes from. */
function areaTable(img: DecodedImage, s: AreaStats): string {
  const raw = img.raw;
  let heading = '';
  const group = (text: string, title = '') => {
    heading = text;
    return `<tr class="source"><td colspan="5">${title ? tip(title, escapeHtml(text)) : escapeHtml(text)}</td></tr>`;
  };
  const row = (cls: string, label: string, v: Summary, mean: (x: number) => string, stored: (x: number) => string) => {
    const cell = (what: string, text: string) => `<td>${tip(`${what} of ${label} in the area.${heading ? `\n${heading}` : ''}`, text)}</td>`;
    return `<tr><td class="k${cls}">${escapeHtml(label)}</td>${v.n ? cell('The average', mean(v.mean)) + cell('The lowest value', stored(v.min)) + cell('The highest value', stored(v.max)) : '<td>–</td><td>–</td><td>–</td>'}${raw ? cell('How many values there are', String(v.n)) : ''}</tr>`;
  };
  const rows: string[] = [];
  const onScreenRows = (from: string, fmt: (v: number) => string) => {
    const conv = converted(img, s);
    if (!conv) return;
    rows.push(group(`Linear ${screenName(img)}, converted from ${from}`, 'Each pixel is converted, as for the screen, then the mean, min and max are taken'));
    const signed = (v: number) => (v < 0 ? `<span class="out">${fmt(v)}</span>` : fmt(v));
    conv.forEach((v, c) => rows.push(row('RGB'[c], 'RGB'[c], v, signed, signed)));
  };
  if (!raw) {
    const { fmt } = storedFormat(img);
    const space = rgbSpace(img);
    if (space) rows.push(group(`Values, ${space}`));
    for (const { k, label } of shownChannels(img)) rows.push(row(k, label, s[k], fmtComputed, (v) => fmt(v, k)));
    onScreenRows(img.displayMatrix ? "the file's primaries" : 'Rec.709', fmtComputed);
  } else {
    const rgb = ['R', 'G', 'B'], cfa = raw.kind === 'cfa';
    rows.push(group(!raw.fileIntegers ? 'LibRaw integers' : cfa ? 'Photosites, raw DN' : 'Raw DN', `${raw.fileIntegers ? 'The integers in the file' : "Integers from LibRaw, not the file's own"}. DN is short for digital number.${raw.cellColor.includes(3) ? ' G2 is the second kind of green photosite, which shares its rows on the sensor with blue.' : ''}`));
    for (const c of raw.cellColor.includes(3) ? [0, 1, 3, 2] : [0, 1, 2]) rows.push(row(['R', 'G', 'B', 'G'][c], ['R', 'G', 'B', 'G2'][c], s.dn![c], (v) => v.toFixed(2), String));
    const formula = `Value = (DN − black)${raw.mode === 'cam' ? '' : ' × WB'} ÷ ${raw.ref.name} range ${fmtDnLevel(raw.ref.range)} DN`;
    const mixed = isRec709(raw.mode);
    const space = mixed ? `Rec.709 (WB + ${matrixName(raw)})` : raw.mode === 'wb' ? 'camera RGB × WB' : 'camera RGB';
    rows.push(group(`Values, ${space}${!cfa ? '' : mixed ? ', demosaiced' : ', from the photosites'}`, mixed ? `${formula}, then ${raw.mode === 'fit' ? `a matrix calculated from sensor sensitivities for ${lightName(raw.fit!.light)}` : "LibRaw's camera matrix"}` : formula));
    [s.R, s.G, s.B].forEach((v, c) => rows.push(row(rgb[c], rgb[c], !mixed && s.sites ? s.sites[c] : v, fmtRaw, fmtRaw)));
    const luminance = () => rows.push(group(`Estimated luminance${cfa ? ', demosaiced' : ''}`, `${img.lumaWeights.map((w, c) => `${w.toFixed(4)} × ${'RGB'[c]}`).join(' + ').replaceAll('+ -', '− ')}\n${lumaSource(img)}.`), row('L', 'Y', s.L, fmtRaw, fmtRaw));
    if (s.drawn) {
      // The recorded values first, then what is drawn and its conversion.
      luminance();
      const white = raw.options.highlights === 'white';
      rows.push(group(`Drawn, with ${white ? 'white' : 'rebuilt'} highlights`, white ? 'Every channel is cut where the first one clips' : 'Estimates, not measurements: clipped channels are calculated from the others and the color around them'));
      s.drawn.forEach((v, c) => rows.push(row('RGBL'[c], 'RGBY'[c], v, fmtRaw, fmtRaw)));
      onScreenRows('the colors drawn', fmtRaw);
    } else {
      onScreenRows('Rec.709', fmtRaw);
      luminance();
    }
  }
  const bad = s.bad ? `<p class="note">${s.bad.toLocaleString()} ${s.bad === 1 ? 'pixel has' : 'pixels have'} NaN or Inf values, which are left out.</p>` : '';
  const drawn = s.replaced ? `<p class="note">${s.replaced.toLocaleString()} of these pixels have highlights drawn ${raw!.options.highlights === 'white' ? 'white' : 'rebuilt'}. The mean color and the gamut diagram use what is drawn. The table has both: the recorded values first, then the ones drawn.</p>` : '';
  return `<table><tr><th></th><th>mean</th><th>min</th><th>max</th>${raw ? '<th>count</th>' : ''}</tr>${rows.join('')}</table>${bad}${drawn}`;
}

/** What the mean of an area looks like in the RGB view. */
function meanLines(img: DecodedImage, s: AreaStats): string[] {
  if (!colorsShown()) return [];
  const { rgb, L } = meanColor(img, s);
  if (!rgb.every(Number.isFinite)) return [];
  return ['<span class="ev">mean color</span>', ...screenLines(img, rgb, L, gamutOf(img))];
}

/** A sampled pixel's values in one or two lines, for the list. */
function pixelSummary(img: DecodedImage, x: number, y: number): string {
  const px = pixelValues(img, x, y), raw = img.raw;
  const fmt = raw ? fmtRaw : storedFormat(img).fmt;
  const drawn = raw ? drawnInstead(img, x, y) : null;
  const conv = () => [...(drawn ? drawnLine(img, drawn, clippedAt(raw!, img.width, img.height, x, y)) : []), ...rawScreenLine(img, drawn ?? [px.R, px.G, px.B])].map((l) => `\n${l}`).join('');
  const rgb = [px.R, px.G, px.B];
  const camera = raw && cameraMatrix(raw) ? cameraRgb(img, raw, x, y).map((v) => v.value) : null;
  const why = (k: ChannelKey | 'A', label: string) => (!raw ? fileTip(img, px, k, label) : k === 'L' ? lumaTip(img, rgb, px.L, fmtRaw) : valueTip(raw, camera, px[k], 'RGB'.indexOf(k)));
  const all = shownChannels(img).map(({ k, label }) => tip(why(k, label), `<span class="k${k}">${escapeHtml(label)}</span> ${fmt(px[k], k)}`)).join('  ');
  if (!raw) {
    if (!matrixOf(img)) return all;
    return `${all}  <span class="ev">${tip(FILE_TIP, 'file')}</span>\n${toScreenRgb(img, rgb).map((v, c) => tip(screenTip(img, rgb, v, c, fmtComputed), channel(c, fmtComputed(v), v < 0 ? 'out' : ''))).join('  ')}  <span class="ev">${tip(screenNameTip(img), screenName(img))}</span>`;
  }
  if (raw.kind === 'linear') {
    const dn = [0, 1, 2].map((c) => raw.dn[(y * img.width + x) * 3 + c]);
    return `<span class="ev">${raw.fileIntegers ? 'raw DN' : 'LibRaw'}</span> ${dn.map((v, c) => tip(dnTip(raw, Colors[c], v, raw.clipped?.cellLevel[c]), channel(c, String(v)))).join('  ')}\n${all}${conv()}`;
  }
  const cell = (y % raw.cellH) * raw.cellW + (x % raw.cellW), c = raw.cellColor[cell], dn = raw.dn[y * img.width + x];
  const site = tip(dnTip(raw, `${Colors[c]} photosite of this pixel`, dn, raw.clipped?.cellLevel[cell]), `<span class="k${['R', 'G', 'B', 'G'][c]}">${['R', 'G', 'B', 'G2'][c]}</span> ${dn} DN`);
  const value = tip(`The photosite's value: black level subtracted, divided by the range of ${raw.ref.name}${raw.mode === 'cam' ? '' : ', times white balance'}. Still the camera's own ${COLORS[c]}. ${oneTip(raw)}`, fmtRaw((dn - raw.cellBlack[cell]) * raw.cellScale[cell]));
  return `${site} → ${value}  <span class="ev">photosite</span>\n${all}  <span class="ev">${tip(DEMOSAIC_TIP, 'demosaiced')}</span>${conv()}`;
}

// ---------- color picker: gamut diagram ----------

/** The diagram all of them show. */
let diagram: Diagram = pick('gamutDiagram', oneOf(DIAGRAMS.map((d) => d.id)), 'uv');
const newDiagram = () =>
  new GamutDiagram({
    toggle() {
      saveSettings();
      updateProbe();
    },
    diagram(d) {
      diagram = d;
      saveSettings();
      updateProbe();
    },
  });
/** For the pixel under the pointer or the area just dragged. Each sample has its own (see makeEntry). */
const gamutNow = newDiagram();
gamutNow.el.open = pick('gamut', isBool, false);
$('gamut').append(gamutNow.el);
const diagrams = new WeakMap<Sample, GamutDiagram>();

const cloudCache = new WeakMap<DecodedImage, Map<string, Cloud>>();
function cloudOf(img: DecodedImage, r: Rect, meanY: number): Cloud {
  let cache = cloudCache.get(img);
  if (!cache) cloudCache.set(img, (cache = new Map()));
  const key = `${diagram},${r.x0},${r.y0},${r.x1},${r.y1}`;
  let cloud = cache.get(key);
  if (!cloud) {
    // Dragging leaves many areas behind; start over now and then.
    if (cache.size > 40) cache.clear();
    cache.set(key, (cloud = areaCloud(img, r, diagram, meanY)));
  }
  return cloud;
}

const fileGamuts = new WeakMap<number[], Gamut | null>();
function fileGamutOf(img: DecodedImage): Gamut | null {
  const c = img.parts[img.part]?.chromaticities, m = img.displayMatrix;
  // CIE XYZ "primaries" aren't a gamut, and an assumed Rec.709 isn't the file's.
  if (img.raw || !c || isXyz(c) || !usableChromaticities(c)) return null;
  if (!m) return GAMUTS[0];
  if (!fileGamuts.has(m)) fileGamuts.set(m, fileGamut(m));
  return fileGamuts.get(m)!;
}

/** How the image's values became the colors on the diagram. */
function gamutSource(img: DecodedImage): string {
  const c = img.parts[img.part]?.chromaticities;
  const raw = img.raw;
  const matrix = raw?.mode === 'fit'
    ? `a camera matrix calculated from sensor sensitivities for ${lightName(raw.fit!.light)}`
    : "LibRaw's camera matrix (rgb_cam)";
  const how =
    raw ? `${raw.kind === 'cfa' ? 'Demosaiced values. ' : ''}White balance is ${escapeHtml(raw.wbSource)}. Converted to linear Rec.709 with ${matrix}. The matrix is approximate, so colors can land outside the locus.${raw.clipped?.plane ? ` Clipped pixels are placed as drawn, with ${raw.options.highlights === 'white' ? 'white' : 'rebuilt'} highlights.` : ''}`
    : !c ? 'The file has no chromaticities: Rec.709 assumed.'
    : !usableChromaticities(c) ? "The file's chromaticities are unusable: Rec.709 assumed."
    : isXyz(c) ? 'CIE XYZ from the file, not adapted.'
    : !img.displayMatrix ? "The file's RGB is Rec.709."
    : isD65White(c) ? "File RGB, by the file's chromaticities."
    : `File RGB, by the file's chromaticities, then Bradford-adapted from its white (${fmtComputed(c[6])}, ${fmtComputed(c[7])}) to D65, as for the screen. The file's triangle is adapted too, so it's off its published coordinates.`;
  return `${how} Brightness isn't shown, and the diagram's colors are approximate.`;
}

/** Where a color (linear Rec.709) is, in words: which gamut it needs, its coordinates, and how far outside the screen's it is. */
function colorLines(img: DecodedImage, rgb: number[], Y: number): string[] {
  if (!rgb.every(Number.isFinite)) return ['NaN / Inf: no color'];
  if (!(Y > 0)) return [Y < 0 ? 'Y below 0: no color to place' : 'black: no color to place'];
  const p = chromaticity(rgb, diagram), uv = chromaticity(rgb, 'uv');
  const inside = GAMUTS.find((g) => holds(g, rgb)), noise = img.raw ? ' (or noise)' : '';
  const screen = screenGamut(spaceOf(img)), fitsScreen = holds(screen, rgb);
  const fits =
    fitsScreen ? `inside ${screen.label}${screen === GAMUTS[0] ? '' : `\n${inside === GAMUTS[0] ? 'inside Rec.709 too' : `outside Rec.709${noise}`}`}`
    : `<span class="out">outside ${screen.label}${noise}</span>\n${inside ? `inside ${inside.label}` : uv && insideLocus(uv) ? 'outside Rec.2020' : 'outside the locus: not a real color'}`;
  const lines = [tip('A color is inside a gamut if its amounts of that red, green and blue are all 0 or more. Rec.709 is the smallest of the three here, then P3, then Rec.2020.', fits)];
  const { axes, label } = DIAGRAMS.find((d) => d.id === diagram)!;
  if (p) {
    lines.push(tip(`Where the color is on the diagram above, whatever its brightness: its coordinates in ${diagram === 'uv' ? 'CIE 1976 u′v′' : 'CIE 1931 xy'}.`, `<span class="ev">${axes[0]}</span> ${p[0].toFixed(4)}  <span class="ev">${axes[1]}</span> ${p[1].toFixed(4)}`));
  } else lines.push(`<span class="ev">so far out that ${label} has no place for it</span>`);
  if (uv && !fitsScreen) lines.push(tip(`Distance to the nearest color of ${screen.label}, in CIE 1976 u′v′.`, `<span class="ev">Δu′v′</span> ${nearestIn(screen, uv).distance.toFixed(4)} <span class="ev">from ${screen.label}</span>`));
  return lines;
}

/** What to pick in the Values menu for values that have primaries. */
const rec709Choices = (raw: RawImage) => (raw.fit ? 'Linear Rec.709, or Rec.709 from sensor sensitivities,' : 'Linear Rec.709');

/** What a diagram shows for a pixel or an area (`r`, in image coordinates), or for nothing. */
function gamutContent(img: DecodedImage, r: Rect | null, dragging = false): GamutContent {
  const none =
    img.raw && !isRec709(img.raw.mode) ? `Camera RGB has no place on this diagram until it is converted: pick ${rec709Choices(img.raw)} in the Values menu, which now says ${RAW_MODES.find((m) => m.id === img.raw!.mode)!.short}.`
    : img.dataKind ? `This layer holds ${escapeHtml(img.dataKind)}, not color.`
    : img.luminanceOnly ? 'One channel: no color to place.'
    : '';
  const base = { file: fileGamutOf(img), source: gamutSource(img), space: spaceOf(img) };
  if (none) return { ...base, none, text: '' };
  if (!r) return { ...base, text: '<span class="ev">No pixel under the pointer.</span>' };
  if (isPixel(r)) {
    const px = drawnPixel(img, r.x0, r.y0), rgb = toRec709(img, px.rgb);
    return { ...base, color: px.L > 0 ? rgb : null, text: colorLines(img, rgb, px.L).join('\n') };
  }
  const stats = measured(img, r, dragging);
  if (!stats) return { ...base, text: '<span class="ev">Measuring…</span>' };
  const { rec709: rgb, L } = meanColor(img, stats), cloud = cloudOf(img, r, L);
  const share = (n: number) => {
    const p = (100 * n) / cloud.colored;
    return !n ? '0%' : p < 0.01 ? '<0.01%' : p > 99.99 && n < cloud.colored ? '>99.99%' : `${p.toFixed(p < 10 ? 2 : 1)}%`;
  };
  const lines = ['<span class="ev">mean:</span> ' + colorLines(img, rgb, L).join('\n')];
  if (cloud.colored) {
    // Orange from the screen's gamut up: those colors can't be drawn.
    const first = GAMUTS.indexOf(screenGamut(spaceOf(img)));
    lines.push(`<span class="ev">pixels outside${img.raw ? ' (or noise)' : ''}</span>`);
    GAMUTS.forEach((g, i) => lines.push(tip(`${cloud.outside[i].toLocaleString()} of ${cloud.colored.toLocaleString()} pixels have a color outside ${g.label}.`, `<span class="ev">${g.label.padEnd(8)}</span> <span class="${i >= first && cloud.outside[i] ? 'out' : ''}">${escapeHtml(share(cloud.outside[i]))}</span>`)));
  }
  const left = cloud.total - cloud.colored;
  if (left) lines.push(`<span class="ev">${left.toLocaleString()} without a color (Y ≤ 0, NaN or Inf)</span>`);
  if (cloud.off) lines.push(`<span class="ev">${cloud.off.toLocaleString()} beyond the diagram</span>`);
  return {
    ...base,
    color: L > 0 ? rgb : null,
    cloud,
    text: lines.join('\n'),
    source: `Dot: the mean of the linear values. Cloud: the pixels, denser where there are more, fainter where they are over 4 stops darker than the mean. ${base.source}`,
  };
}

/** Sets HTML only when it changed, to keep text selections and avoid layout work. */
const written = new WeakMap<HTMLElement, string>();
function setHtml(el: HTMLElement, html: string) {
  if (written.get(el) === html) return;
  written.set(el, html);
  el.innerHTML = html;
}

/** Redraws the picker panel and the samples on the image. `pixel` is the one under the pointer, with the probe's text. */
function updatePicker(pixel: { lines: string[]; rect: Rect } | null) {
  const img = image!;
  const r = viewport.getBoundingClientRect();
  const area = draft && placed(img, draft.rect);
  const dragging = !!press?.dragging;
  overlay.draw({
    samples: samples.map((sample) => ({ sample, rect: placed(img, sample.rect) })).filter((s): s is PlacedSample => !!s.rect),
    draft: area && { rect: area, corner: draft!.corner },
    view: displayedView(),
    pointer: pointer && { x: pointer.clientX - r.left, y: pointer.clientY - r.top },
    busy: !!pan || dragging,
    listed,
  });

  // The draft while the pointer is not on the image, or on its add button; an area also while the
  // pointer is on or near it. Else the pixel under the pointer, so those beside a clicked one can be read.
  const reading = $('reading');
  const showDraft = area && (!pixel || overlay.onAddButton || (!isPixel(area) && (dragging || overlay.nearDraft)));
  const showArea = showDraft && !isPixel(area);
  if (showDraft && !showArea) pixel = { lines: readPixel(img, area.x0, area.y0).lines, rect: area };
  $('reading-title').textContent = showArea ? 'Area' : 'Pixel';
  if (showArea) {
    const stats = measured(img, area, dragging);
    setHtml(reading, `<pre>${areaLine(img, area)}</pre>${stats ? `${areaTable(img, stats)}<pre>${meanLines(img, stats).join('\n')}</pre>` : '<pre class="ev">Measuring…</pre>'}`);
  } else setHtml(reading, pixel ? `<pre>${pixel.lines.join('\n')}</pre>` : '<p class="note">Move over the image to read a pixel. Click it to keep it here, then hover over a number to see what it means.</p>');
  // Keep the tallest height so far, so the list below doesn't jump while the pointer moves.
  const h = reading.offsetHeight;
  if (h > (parseFloat(reading.style.minHeight) || 0)) reading.style.minHeight = `${h}px`;
  if (gamutNow.el.open) gamutNow.update(diagram, gamutContent(img, showArea ? area : (pixel?.rect ?? null), dragging));

  syncSamples(img);
  syncTips();
}
/** Explains the numbers in the picker panel. */
const syncTips = showTips($('color-picker'));

const samplesEl = $('samples');
/** Each sample's list entry. They are kept, so a name being typed survives redraws. */
const entries = new WeakMap<Sample, HTMLElement>();
function makeEntry(s: Sample): HTMLElement {
  const li = document.createElement('li');
  li.innerHTML = `<div class="head"><i class="chip"></i><input type="text" aria-label="Sample name" title="Rename" spellcheck="false" autocomplete="off" /><button type="button">${iconSvg('trash')}</button></div><div class="where"></div><div class="values"></div><details class="all-values"><summary>All values</summary><pre></pre></details>`;
  const gamut = newDiagram();
  diagrams.set(s, gamut);
  li.append(gamut.el);
  const input = li.querySelector('input')!;
  input.value = s.name;
  input.addEventListener('change', () => {
    s.name = input.value.trim() || s.name;
    input.value = s.name;
    samplesChanged();
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') input.value = s.name;
    if (e.key === 'Escape' || e.key === 'Enter') input.blur();
  });
  li.querySelector('button')!.addEventListener('click', () => deleteSample(s));
  li.querySelector('.all-values')!.addEventListener('toggle', updateProbe);
  li.addEventListener('pointerenter', () => {
    listed = s;
    updateProbe();
  });
  li.addEventListener('pointerleave', () => {
    if (listed === s) listed = null;
    updateProbe();
  });
  return li;
}

function syncSamples(img: DecodedImage) {
  const els = samples.map((s) => {
    let li = entries.get(s);
    if (!li) entries.set(s, (li = makeEntry(s)));
    li.classList.toggle('on', s === overlay.active || s === listed);
    const button = li.querySelector('button')!;
    button.title = `Delete ${s.name}`;
    button.setAttribute('aria-label', button.title);
    const r = placed(img, s.rect);
    const stats = r && !isPixel(r) ? measured(img, r) : null;
    li.querySelector('.where')!.textContent = r ? areaLine(img, r) : 'Not inside the image area shown';
    // A pixel has a few values at first, and on request all that the probe says about it. An area's table has everything.
    const values = li.querySelector<HTMLElement>('.values')!, all = li.querySelector<HTMLDetailsElement>('.all-values')!;
    all.hidden = !r || !!stats;
    values.hidden = !all.hidden && all.open;
    if (!values.hidden) setHtml(values, !r ? '' : stats ? areaTable(img, stats) : `<pre>${pixelSummary(img, r.x0, r.y0)}</pre>`);
    else setHtml(all.querySelector('pre')!, readPixel(img, r!.x0, r!.y0).lines.slice(1).join('\n'));
    const gamut = diagrams.get(s)!;
    gamut.el.hidden = !r;
    if (r && gamut.el.open) gamut.update(diagram, gamutContent(img, r));
    // The chip is the color drawn, so only the RGB view has one.
    let code: number[] | null = null, beyond = false;
    if (r && colorsShown()) {
      const px = drawnPixel(img, r.x0, r.y0);
      const { rgb, L } = stats ? meanColor(img, stats) : { rgb: toScreenRgb(img, px.rgb), L: px.L };
      code = rgbToCode(rgb, L, { ...drawParams(img), space: spaceOf(img) });
      beyond = !!code?.some((c) => c > 1);
    }
    const chip = li.querySelector<HTMLElement>('.chip')!;
    chip.classList.toggle('none', !code);
    chip.classList.toggle('beyond', beyond);
    if (code) {
      const inP3 = spaceOf(img) === 'p3' ? ' P3' : '', codes = to8bit(code);
      chip.style.background = cssColor(codes, spaceOf(img));
      chip.title =
        `${stats ? 'Mean color' : 'Color'} on screen: ` +
        (beyond ? `${timesWhite(code).join(' ')} SDR white${inP3}, ${stopsOver(code)}. The swatch stops at SDR white` : `${codes.join(' ')} (8-bit${inP3})`);
    }
    return li;
  });
  if (els.length !== samplesEl.children.length || els.some((el, i) => el !== samplesEl.children[i])) samplesEl.replaceChildren(...els);
}

/** A black or white level: integers as is, measured means with two decimals. */
const fmtDnLevel = (v: number) => (Number.isInteger(v) ? String(v) : v.toFixed(2));

/** CFA colors in the order they are listed: R, G, G2 (when the sensor has one), B. */
const levelOrder = (raw: RawImage) => (raw.cellColor.includes(3) ? [0, 1, 3, 2] : [0, 1, 2]);
const LEVEL_NAMES = ['R', 'G', 'B', 'G2'];
const levelCell = (v: number | null) => (v === null ? '·' : fmtDnLevel(Math.round(v * 100) / 100));

/** A candidate's level on one line: a single number when every channel has the same. */
function levelText(raw: RawImage, c: LevelCandidate<string>) {
  const order = levelOrder(raw).filter((k) => c.values[k] !== null);
  const text = order.map((k) => levelCell(c.values[k]));
  return text.every((t) => t === text[0]) ? `${text[0]} DN` : `${order.map((k, i) => `${LEVEL_NAMES[k]} ${text[i]}`).join(' · ')} DN`;
}

/**
 * The toolbar menu for the sensor area, black level and white level. They set every number shown,
 * so the button names whichever is not at its default.
 */
function showRawLevels(raw: RawImage | undefined) {
  levelsPick.hidden = !raw;
  if (!raw) return;
  const { options } = raw;
  const area = raw.areas.find((a) => a.id === options.crop);
  const def = raw.areas[0];
  const sameRect = !!area && !!def && area.x === def.x && area.y === def.y && area.w === def.w && area.h === def.h;
  const item = (c: { id: string; label: string; source: string }, value: string, defaultId: string | undefined): PickItem => ({
    id: c.id,
    label: c.label,
    note: `${c.id === defaultId ? 'default · ' : ''}${value}`,
    title: c.source,
  });
  levelsPick.setGroups([
    { key: 'crop', label: 'Sensor area, shown and measured', value: options.crop, items: raw.areas.map((a) => item(a, `${a.w} × ${a.h} at ${a.x}, ${a.y}`, def?.id)) },
    { key: 'black', label: 'Black level', value: options.black, items: raw.blacks.map((c) => item(c, levelText(raw, c), raw.defaultBlack)) },
    { key: 'white', label: 'White level', value: options.white, items: raw.whites.map((c) => item(c, levelText(raw, c), 'libraw')) },
  ]);
  const parts: [string, string, boolean][] = [
    ['area', area?.label ?? options.crop, !sameRect],
    ['black', usedLabel(raw.blacks, options.black), options.black !== raw.defaultBlack],
    ['white', usedLabel(raw.whites, options.white), options.white !== 'libraw'],
  ];
  // Short on purpose, so a pick rarely costs the toolbar other labels: one change is named with
  // its value, several by name only. The tooltip has all three values.
  const changed = parts.filter((p) => p[2]);
  const all = parts.map(([k, v]) => `${k}: ${v}`);
  levelsPick.setButton(
    changed.length === 1 ? `${changed[0][0]} <b class="changed">${escapeHtml(changed[0][1])}</b>`
      : changed.length ? `<b class="changed">${changed.map(([k]) => k).join(' · ')}</b>`
      : 'Levels',
    `RAW levels and area${changed.length ? '' : ' (all at their defaults)'}\n${all.join('\n')}\n\n` +
      'Values, histograms and most statistics depend on them (the masked-border noise does not).',
    `RAW levels and area, ${all.join(', ')}`,
  );
}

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
  // the Rec.709 modes the plotted G is a mix of all three camera channels.
  const g = isRec709(raw.mode) ? ' (camera G)' : wbApplied ? ' (G)' : '';
  // With Data max as the white level, the per-channel levels are the highest DN present, not
  // where the sensor clips.
  const isMax = raw.options.white === 'data';
  const m: HistMarker[] = [];
  if (isRec709(raw.mode)) {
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

const screenTarget = (img: DecodedImage) => (spaceOf(img) === 'p3' ? 'linear P3-D65 (Display P3 primaries)' : 'linear Rec.709 (sRGB primaries)');
/** Why the canvas has the space it has. */
const screenWhy = () =>
  !renderer.canP3 ? "this browser can't draw P3"
  : screenChoice !== 'auto' ? 'picked in the Screen menu'
  : p3Screen.matches ? 'this screen reports P3' : 'this screen does not report P3';

/** For the info panel while HDR is on: what the screen gets above the window. */
const hdrInfo = () =>
  !hdrOn || !hdrReady() ? ''
  : '<p class="note">HDR is on. In Linear, the window high is drawn as SDR white and values above it brighter, with no tone curve. ' +
    'Brightness is only known relative to SDR white: the real level depends on the screen and its brightness setting. ' +
    "Highlights beyond the screen's current headroom may be clipped or compressed by the browser or the system.</p>";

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
    const m = matrixOf(img), to = screenTarget(img);
    const disp: [string, string][] = [];
    if (m) {
      const xy = c ? `${c[6].toFixed(4)}, ${c[7].toFixed(4)}` : '';
      disp.push([
        'Display',
        !img.displayMatrix
          ? `${!c ? 'No chromaticities, so Rec.709 primaries assumed, as OpenEXR specifies' : usableChromaticities(c) ? 'File RGB, which is Rec.709' : 'The chromaticities are unusable (degenerate primaries), so Rec.709 assumed'} → ${to}; both whites are D65`
          : !c
          ? ''
          : isXyz(c)
            ? `CIE XYZ → ${to}, no adaptation`
            : isD65White(c)
              ? `File RGB → XYZ from the file's chromaticities → ${to}; both whites are D65`
              : `File RGB → XYZ from the file's chromaticities → Bradford adaptation from its white (${xy}) to D65 → ${to}`,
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
              ? `File primaries are ${screenName(img)} with a D65 white: shown as is`
              : 'The chromaticities are unusable (degenerate primaries): Rec.709 assumed',
      ]);
    }
    rows.push('<h2>Color</h2>', dl(disp));
    if (!img.dataKind) {
      rows.push(
        `<p class="note">${m ? 'Only the RGB view is converted, and its over / under marks test the converted values. ' : ''}` +
          `Values, histograms and single channels stay in the file's own RGB; the probe shows ${m ? `both that and ${screenName(img)}` : 'that and the color on screen'}. ` +
          `The image is drawn as ${spaceOf(img) === 'p3' ? 'Display P3' : 'sRGB'} (${screenWhy()}). A color outside ${screenName(img)} has a channel below 0 there: it is marked out of gamut, and drawn with that channel at 0, so less saturated than it was.</p>`,
        hdrInfo(),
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
    else drPairs.push(['Max', `${fmtValue(L.maxPos)} × ${raw.ref.name} white${img.recorded?.L ? ` as drawn, ${fmtValue(img.recorded.L.stats.maxPos)} recorded` : ''}`]);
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
      img.recorded ? `These are the values drawn, with ${raw!.options.highlights === 'white' ? 'highlights cut to white' : 'estimates for clipped highlights'}.` : '',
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
    if (isRec709(raw.mode)) return `Rec.709 Y of the ${matrixName(raw)} result. ${est}`;
    const on = raw.mode === 'cam' ? 'camera RGB without white balance' : 'white-balanced camera RGB';
    return `Rec.709 Y after WB and LibRaw rgb_cam, folded into weights for ${on} (negative weights and a sum ≠ 1 are expected there). ${est}`;
  }
  const c = img.parts[img.part]?.chromaticities;
  if (!c) return 'Rec.709 Y (the file has no chromaticities)';
  return usableChromaticities(c) ? 'Y row of RGB → XYZ from the file\'s chromaticities' : 'Rec.709 Y (the file\'s chromaticities are unusable)';
}

const matrixRows = (m: number[]) => [0, 1, 2].map((i) => m.slice(i * 3, i * 3 + 3).map((v) => v.toFixed(4)).join(' ')).join('  |  ');

/** The info panel's rows on the matrix calculated from sensitivities: what it is, for which light, from what, and how good. */
function fitInfo(raw: RawImage, fit: RawFit): [string, string][] {
  const light = LIGHTS.find((l) => l.id === fit.light)!.label, { auto } = fit;
  const stops = (v: number) => `${Math.abs(v).toFixed(2)} stop`;
  const gains = ([r, b]: number[]) => `R ${r.toFixed(4)} · G 1 · B ${b.toFixed(4)}`;
  const wb = fit.wb ? ` The sensitivities predict a white balance of ${gains(fit.wb)} for it.` : '';
  const noWb = 'its sensitivity file has each channel scaled to a peak of 1, so it predicts no white balance';
  const how =
    raw.options.light !== 'auto' ? 'picked in the Light menu. ' +
      (fit.balance === 'light' ? `It sets the white balance too. ${fit.asShot ? `As shot, that was ${gains(fit.asShot)}` : 'The file has none of its own'}`
        : !fit.wb ? `It can't set the white balance of this camera: ${noWb}`
        : `The as-shot white balance is kept.${wb}`)
    : auto.why === 'no as-shot balance' ? `the default, because the file has no as-shot white balance to guess from.${wb}`
    : auto.why === 'unusual balance' ? `the default, because the as-shot white balance is unusual for this camera, so the light can't be guessed from it.${wb}`
    : auto.why === 'lost ratios' ? "the default. The light can't be guessed for this camera: " + noWb
    : `a guess: of the lights in the menu, its predicted white balance is nearest the as-shot one.${wb} That is ${stops(auto.stops![0])} off in R and ${stops(auto.stops![1])} in B. ` +
      "The as-shot balance may have been set by hand, and it can't identify LED or fluorescent light";
  return [
    ['Fitted matrix', `${matrixRows(fit.matrix)} — white-balanced camera RGB → linear Rec.709 (D65 white), calculated for this light from published sensor sensitivities. LibRaw's rgb_cam isn't used`],
    ['Light', `${light}, ${how.replace(/\.$/, '')}`],
    ['Sensitivities', `${fit.camera}, from rawtoaces-data. Creator: ${fit.creator}; laboratory: ${fit.laboratory ?? 'not stated'}; dated ${fit.date}. ` +
      `${fit.alias ? `This file's camera is listed there as an alias of it: ${fit.alias}. ` : ''}` +
      "They weren't measured on the camera that took this photo, and the file doesn't say whether a lens was included"],
    ['Fit', `The matrix with the least squared L*a*b* differences from the CIE 1931 observer over ${fit.patches} reflectances, Bradford-adapted from the light's white to D65. Each row adds up to 1, so a balanced gray stays gray`],
    ['Expected error', `CIEDE2000 mean ${fit.mean.toFixed(2)}, 95th percentile ${fit.p95.toFixed(2)}, on reflectances left out of the fit (10-fold). Predicted from published data for exactly this light and a white balance that suits it, not measured on a chart`],
  ];
}

/** What is clipped, how that was found, and what is drawn there. */
function highlightText(raw: RawImage, c: RawClipped) {
  const count = (n: number) => n.toLocaleString();
  const share = (100 * c.photosites) / c.of;
  const levels = (pile: boolean) => c.levels.map((l, k) => (l && l.pile === pile ? `${'RGB'[k]} ${l.dn}` : '')).filter(Boolean).join(' · ');
  const found = [
    levels(true) && `${levels(true)} DN and up, from the pile of ${raw.kind === 'cfa' ? 'photosites' : 'values'} at the end of this photo's counts`,
    levels(false) && `${levels(false)} DN and up, 0.5% below the white level in use`,
  ].filter(Boolean).join('; ');
  const what = `${count(c.photosites)} ${raw.kind === 'cfa' ? 'photosites' : 'values'} (${share < 0.01 ? 'under 0.01' : share.toFixed(2)}%) are clipped: ${found}. `;
  if (!c.plane) return `${what}Drawn as recorded`;
  if (!c.pixels) return `${what}Drawn with every channel cut at ${fmtValue(c.limit)}, where the first one clips`;
  const [one, two, three] = c.pixels;
  const some = [one && `${count(one)} pixels with one clipped channel`, two && `${count(two)} with two`].filter(Boolean).join(' and ');
  return `${what}Drawn rebuilt. ` +
    (some && `In ${some}, the other channels give the brightness, and the color of the bright surroundings gives the ratio. `) +
    (three ? `In ${count(three)} pixels all three are clipped, so only a lower limit is known, drawn with half of the color around it, or all of it in colored lamps. ` : '') +
    'These are estimates, not measurements';
}

/** The RAW sections of the info panel: sensor areas, levels with their sources, and processing. */
function rawInfo(raw: RawImage): string[] {
  const out: string[] = [];
  const esc = escapeHtml;

  // Metadata.
  const meta: [string, string][] = raw.attributes.map((a) => [a.name, a.display]);
  meta.push(['Sensor', `${raw.pattern}${raw.kind === 'cfa' ? ` (${raw.cellW}×${raw.cellH} cell)` : ''}`]);
  // Only while that balance is applied.
  const applied = raw.mode === 'fit' ? raw.fit?.balance === 'file' : raw.mode !== 'cam' && raw.options.wb === 'shot';
  const odd = applied && oddBalance(raw);
  if (odd) out.push(`<p class="note warn">${esc(odd)}</p>`);
  out.push('<h2>RAW</h2>', dlHtml(meta.map(([k, v]) => [esc(k), esc(v)])));

  // Sensor areas.
  out.push('<h2>Sensor area</h2>', `<table class="src"><tr><th></th><th>size</th><th>origin</th></tr>${raw.areas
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

  // Levels: every candidate, per CFA color, with the one in use highlighted.
  const order = levelOrder(raw);
  const cls = ['kR', 'kG', 'kB', 'kG'];
  const candRows = <T extends string>(list: LevelCandidate<T>[], used: T) =>
    list.map((c) => `<tr class="${c.id === used ? 'used' : ''}" title="${esc(c.source)}"><td>${esc(c.label)}</td>${order.map((k) => `<td>${levelCell(c.values[k])}</td>`).join('')}</tr>` +
      (c.detail ? `<tr class="detail"><td></td>${order.map((k) => `<td>${esc(c.detail![k] ?? '')}</td>`).join('')}</tr>` : '')).join('');
  out.push('<h2>Levels (DN)</h2>',
    `<table class="src"><tr><th></th>${order.map((k) => `<th class="${cls[k]}">${LEVEL_NAMES[k]}</th>`).join('')}</tr>` +
      `<tr class="group"><td colspan="${order.length + 1}">Black</td></tr>${candRows(raw.blacks, raw.options.black)}` +
      `<tr class="group"><td colspan="${order.length + 1}">White</td></tr>${candRows(raw.whites, raw.options.white)}</table>`);
  out.push('<p class="note">Highlighted rows are applied. Hover a row for where the numbers come from. Change the area and levels in the toolbar.</p>');

  // Processing.
  const proc: [string, string][] = [];
  const steps = [`value = (DN − black) ÷ ${fmtDnLevel(raw.ref.range)} (${raw.ref.name} white − ${raw.ref.name} black, shared by all photosites)`];
  if (raw.mode !== 'cam') steps.push('× WB');
  if (isRec709(raw.mode)) steps.push(`${raw.kind === 'cfa' ? 'demosaic, then ' : ''}× ${matrixName(raw)}`);
  // Said here too, since the values themselves stay Rec.709.
  const drawnAs = isRec709(raw.mode) ? `linear Rec.709${spaceOf(image!) === 'p3' ? ' → linear P3-D65, for the RGB view only: the values stay Rec.709' : ', drawn as sRGB'} (${screenWhy()})` : 'camera RGB, drawn as sRGB without conversion: it has no primaries';
  proc.push(['Readout', steps.join(', ')]);
  const clipText = raw.clip
    .map((c, k) => (c ? `${'RGB'[k]} ${fmtValue(c.value)}` : ''))
    .filter(Boolean)
    .join(' · ');
  const isMax = raw.options.white === 'data';
  proc.push([
    isMax ? 'Data max' : 'Clip points',
    `${clipText}: each channel's ${isMax ? 'highest DN in the area' : 'white'} − black${raw.mode !== 'cam' ? ', × WB' : ''}, on the shared scale${isRec709(raw.mode) ? ` (camera channels, before ${raw.mode === 'fit' ? 'the ' : ''}${matrixName(raw)})` : ''}${isMax ? '. Not where the sensor clips' : ''}`,
  ]);
  if (raw.clipped) proc.push(['Highlights', highlightText(raw, raw.clipped)]);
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
  if (raw.mode === 'fit') proc.push(...fitInfo(raw, raw.fit!));
  else proc.push([
    'rgb_cam',
    matrixRows(raw.rgbCam) +
      " — LibRaw's white-balanced camera RGB → linear Rec.709 (D65 white) matrix. One matrix for every illuminant: for most cameras " +
      "Adobe's D65 ColorMatrix from LibRaw's table, for DNG a ColorMatrix from the file; no interpolation between calibration " +
      'illuminants. White balance stands in for chromatic adaptation, as gains on camera RGB rather than in a cone space such as ' +
      "Bradford's. So colors are closest to right for scenes lit near D65.",
  ]);
  proc.push(['Display', drawnAs]);
  proc.push(['Demosaic', raw.kind === 'cfa' ? 'bilinear (mean of same-color neighbors)' : 'none']);
  out.push('<h2>Processing</h2>', dl2(proc), hdrInfo());
  for (const note of raw.notes) out.push(`<p class="note">${esc(note)}</p>`);
  if (raw.clipped?.plane) out.push('<p class="note">' + `The histogram${isRec709(raw.mode) ? '' : ' of Y'} and the range of Y include the ${raw.options.highlights === 'white' ? 'white' : 'rebuilt'} highlights, as drawn. Photosite statistics use the recorded values.</p>`);
  if (raw.kind === 'cfa' && !isRec709(raw.mode)) out.push('<p class="note">Histogram R/G/B: exact photosite counts, one value per raw integer. Y: luminance of the demosaiced image, in bins one half-float code wide (1024 per stop).</p>');
  return out;
}

const dlHtml = (pairs: [string, string][]) => `<dl>${pairs.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl>`;
const dl2 = (pairs: [string, string][]) => dlHtml(pairs.map(([k, v]) => [escapeHtml(k), escapeHtml(v)]));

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
const modePick = viewPicker('mode', (v) => (params.mode = v as DisplayMode));
modePick.setItems(
  [
    { id: 'log', icon: 'log', label: 'Log₂', note: 'Every stop gets the same share (key 1)', title: 'log2 of the value, spread linearly across the window: every stop gets the same width. Not a camera log curve or a view transform' },
    { id: 'linear', icon: 'linear', label: 'Linear', note: 'In proportion to light, as in a photo (key 2)', title: 'Exposure: the window high becomes white, then the curve picked in the Screen menu. No tone curve or view transform: each channel clips on its own above the window, unless HDR is on' },
    { id: 'false', icon: 'false', label: 'False color', note: 'Luminance shown as a color (key 3)', title: 'log2 of the value through a colormap' },
  ],
  params.mode,
);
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
const channelPick = viewPicker('channel', (v) => (params.channel = v as ViewChannel));
/**
 * @param gray how the luminance, or the only channel of a layer, is called
 * @param more what to add about R, G or B
 */
function channelItems(gray = { text: 'Y', label: 'Luminance (Y)' }, more: (c: 'R' | 'G' | 'B') => Partial<PickItem> = () => ({})): PickItem[] {
  return [
    { id: 'rgb', label: 'RGB', note: 'All channels together', icon: 'rgb' },
    { id: 'l', label: gray.label, glyph: { text: gray.text, class: 'kL' } },
    { id: 'r', label: 'Red', glyph: { text: 'R', class: 'kR' }, ...more('R') },
    { id: 'g', label: 'Green', glyph: { text: 'G', class: 'kG' }, ...more('G') },
    { id: 'b', label: 'Blue', glyph: { text: 'B', class: 'kB' }, ...more('B') },
    { id: 'a', label: 'Alpha', glyph: { text: 'A', class: 'kA' } },
  ];
}
channelPick.setItems(channelItems(), params.channel);
const sensorPick = viewPicker('sensor', (v) => (sensorView = v as SensorView));
sensorPick.setItems(
  [
    { id: 'auto', icon: 'auto', label: 'Mosaic when zoomed in', short: 'Auto', note: `Photosites once each is ${MOSAIC_ZOOM} px wide, else demosaiced` },
    { id: 'mosaic', icon: 'mosaic', label: 'Mosaic', note: 'Photosites at every zoom, no interpolation' },
    { id: 'demosaic', icon: 'demosaic', label: 'Demosaiced', note: 'Interpolated image at every zoom' },
  ],
  sensorView,
);
/** How the picture is drawn: these never change a value. Curve and black point exist in Linear only. */
const screenPick = new GroupPicker<'gamut' | 'curve'>($('screen'), (key, id) => {
  if (key === 'gamut') {
    screenChoice = id as ScreenChoice;
    screenChanged();
    return;
  }
  params.transfer = id as Transfer;
  syncControls();
  requestRender();
}, (on) => {
  params.blackPoint = on;
  syncControls();
  requestRender();
});
/** After another choice, or when the window moved to a screen with another gamut. */
function screenChanged() {
  syncControls();
  if (image) renderInfo();
  requestRender();
}
p3Screen.addEventListener('change', () => {
  if (screenChoice === 'auto') screenChanged();
  else syncControls();
});
/** The choices of the curve. With HDR they say where values above the window end up. */
const curveItems = (hdr: boolean): PickItem[] =>
  TRANSFERS.map((t) => {
    if (!hdr) return t;
    const x = lightAt(2, t.id).toFixed(2);
    return {
      ...t,
      note: `${t.note}. HDR: 2× the high is ${x}× SDR white`,
      title: `${t.title}\n\nHDR: the same formula goes on above the window high, and the browser decodes it with the sRGB curve, continued too. Without a black point, 2× the window high becomes ${x}× SDR white${t.id === 'srgb' ? ', exactly in proportion' : ', so highlights are not in proportion'}`,
    };
  });
let screenKey = '';
function syncScreen() {
  // Without P3 canvases there is no gamut to pick.
  const linear = params.mode === 'linear', gamut = renderer.canP3, hdr = hdrShown();
  screenPick.hidden = !gamut && !linear;
  const idle = !!image && !hasPrimaries(image), p3 = p3Screen.matches;
  const key = [screenChoice, idle, p3, !!image?.raw, !!image?.raw?.fit, linear, hdr, params.transfer, params.blackPoint].join();
  if (key === screenKey) return;
  screenKey = key;
  $('screen').classList.toggle('idle', idle && !linear);
  const why = idle
    ? `No effect now: ${image!.raw ? `camera RGB has no primaries to convert from, so it is drawn as sRGB. Pick ${rec709Choices(image!.raw)} in the Values menu` : 'this layer has no color to convert'}.`
    : '';
  const title =
    'The color space the RGB view is drawn in, and the gamut that the out-of-gamut marks, probe and picker test. Values and histograms never change with it.' +
    (why && `\n\n${why}`);
  const gamuts: PickItem[] = [
    { id: 'auto', label: 'Auto', note: `Follows the screen the window is on, now ${p3 ? 'P3' : 'sRGB'}`, title },
    { id: 'srgb', label: 'sRGB', note: 'Rec.709 primaries, the same on every screen', title },
    { id: 'p3', label: 'Display P3', note: p3 ? 'P3 primaries, with the sRGB curve' : "P3 primaries, reduced by the browser: this screen doesn't report P3", title },
  ];
  const curves = curveItems(hdr), curve = curves.find((t) => t.id === params.transfer)!;
  screenPick.setGroups(
    [
      ...(gamut ? [{ key: 'gamut' as const, label: `Gamut${idle ? ' · no effect now' : ''}`, items: gamuts, value: screenChoice }] : []),
      ...(linear ? [{ key: 'curve' as const, label: 'Curve', items: curves, value: params.transfer }] : []),
    ],
    linear ? {
      label: 'Black point',
      note: 'Makes the window low black',
      on: params.blackPoint,
      title: 'Makes the window low black by subtracting it from every channel. Stretches contrast, and makes dark colors more saturated. Off: exposure only, the window low just marks values as under',
    } : undefined,
  );
  const shownGamut = screenChoice === 'srgb' || (screenChoice === 'auto' && !p3) ? 'sRGB' : 'P3', auto = screenChoice === 'auto' ? ' (auto)' : '';
  const all = [
    ...(gamut ? [`Gamut: ${shownGamut}${auto}`] : []),
    ...(linear ? [`Curve: ${curve.label}`, `Black point: ${params.blackPoint ? 'on' : 'off'}`] : []),
  ];
  // Next to a curve the gamut is named alone, to keep it short, and only where it has an effect.
  // sRGB names both.
  const text = !linear ? [`${shownGamut}${auto}`] : [...new Set([...(gamut && !idle ? [shownGamut] : []), curve.short ?? curve.label]), ...(params.blackPoint ? ['black point'] : [])];
  screenPick.setButton(
    escapeHtml(text.join(' · ')),
    `How the picture is drawn on the screen\n${all.join('\n')}\n\nValues and statistics never change with it.${why && `\n\nGamut: ${why}`}`,
    `Screen, ${all.join(', ')}`,
  );
}

$('hdr').addEventListener('click', () => {
  hdrOn = !hdrOn;
  screenChanged();
});
let hdrOpening = false;
/** Opens the HDR output once there is a screen for it. */
async function openHdr() {
  if (hdrOpening || hdrOutput || hdrMissing || !hdrScreen.matches) return;
  hdrOpening = true;
  if (!renderer.canFloat) hdrMissing = "this browser's WebGL can't draw to floating-point pixels";
  else {
    try {
      hdrOutput = await HdrOutput.open(hdrCanvas, (why) => {
        // Back to the SDR canvas for good: a GPU that refused a frame would refuse the next one too.
        console.warn('HDR output stopped:', why);
        hdrOutput = null;
        hdrMissing = 'the graphics processor stopped it. Reload the page to try again';
        screenChanged();
      });
    } catch (e) {
      hdrMissing = e instanceof Error ? e.message : String(e);
    }
  }
  hdrOpening = false;
  screenChanged();
}
hdrScreen.addEventListener('change', () => {
  screenChanged();
  openHdr();
});
let hdrKey = '', hdrWas = false;
function syncHdr() {
  const button = $<HTMLButtonElement>('hdr'), ready = hdrReady(), idle = params.mode !== 'linear', shown = hdrShown();
  // An automatic window follows HDR. One that was moved by hand stays.
  if (shown !== hdrWas) {
    const auto = image && windowIs(autoRange(image, hdrWas));
    hdrWas = shown;
    autoTitle();
    if (auto) autoWindow();
  }
  const key = [hdrOn, ready, hdrMissing, hdrScreen.matches, idle].join();
  if (key === hdrKey) return;
  hdrKey = key;
  button.disabled = !ready;
  button.setAttribute('aria-pressed', String(hdrOn));
  button.classList.toggle('idle', ready && idle);
  const why = hdrMissing ?? (!hdrScreen.matches ? 'the browser reports no HDR screen here (dynamic-range: high)' : 'still checking the browser');
  button.title =
    (ready ? '' : `HDR isn't available: ${why}.${hdrOn ? ' It is on, and starts when it becomes available.' : ''}\n\n`) +
    (ready && idle ? `No effect now: ${params.mode === 'log' ? 'Log₂' : 'False color'} spreads the window over SDR brightness by design. Use Linear.\n\n` : '') +
    'HDR: in Linear, values above the window high are shown brighter than SDR white, in proportion and without a tone curve, instead of clipping. ' +
    'The window high is SDR white, and twice that is one stop brighter.\n\n' +
    "A page only knows brightness relative to SDR white. The real level depends on the screen and its brightness setting, and highlights beyond the screen's current headroom may be clipped or compressed by the browser or the system.";
  $('isolate').title = `Isolate: dim everything outside the window (I)${shown ? '. With HDR, values above the window are shown and not dimmed' : ''}`;
}
// The Values menu updates immediately. A second edit before decoding finishes must keep that
// selection. Otherwise preserve the preferred mode even if this camera had to fall back to 709.
function reloadRaw() {
  if (image?.raw) reload?.(image.part, layerPick.value !== image.layer ? layerPick.value : rawMode);
}

// The sensor area and levels re-develop the RAW file.
const levelsPick = new GroupPicker<'crop' | 'black' | 'white'>($('raw-levels'), (key, id) => {
  if (!image?.raw) return;
  rawOptions = { ...rawOptions, [key]: id };
  reloadRaw();
});
const partPick = new Picker($('part'), (v) => reload?.(parseInt(v, 10)));
const layerPick = new Picker($('layer'), (v) => reload?.(image?.part ?? 0, v));
const wbPick = new Picker($('wb'), (v) => {
  if (!image?.raw) return;
  rawOptions = { ...rawOptions, wb: v as WbId };
  reloadRaw();
});
const highlightPick = new Picker($('highlights'), (v) => {
  if (!image?.raw) return;
  highlights = v as HighlightId;
  reloadRaw();
});
/** The Highlights menu: where the photo has clipped highlights that can be drawn in more than one way. */
function setHighlights(raw: RawImage | undefined) {
  highlightPick.hidden = !raw?.clipped;
  if (!raw?.clipped) return;
  const title = 'How to draw the places where the light went past what the sensor can record. The histogram follows the picture, and a thin line in it shows the recorded values. Photosite counts and the recorded values in the probe and the samples stay the same.\n\n' +
    'The clipped channel, mostly green, stops while the others go on. White balance then turns a clipped white pink.';
  highlightPick.setItems([
    { id: 'rebuilt', label: 'Rebuilt', short: 'Highlights', note: 'Clipped channels are estimated from the others and the color around them', title },
    { id: 'white', label: 'White', note: 'All channels end where the first one clips, as in many RAW converters', title },
    { id: 'recorded', label: 'As recorded', note: 'The values of the file, with the pink that clipping can give. Red marks cover them', title },
  ], raw.options.highlights);
}
const usedBalance = (raw: RawImage) => raw.wbs.find((c) => c.id === raw.options.wb) ?? raw.wbs[0];
const shortGains = ([r, , b]: number[]) => `R ${r.toFixed(2)} · G 1 · B ${b.toFixed(2)}`;
/**
 * The warning about an unusual as-shot white balance, and what to do about it. '' if the balance is
 * usual. It has to be true of any file, so it gives no cause and no numbers; the menu lists the gains.
 */
function oddBalance(raw: RawImage) {
  if (raw.wbOdd === null) return '';
  return 'The white balance saved in this file looks unusual for this camera, so the picture may have a color cast. ' +
    (raw.mode !== 'fit' ? 'You can choose another one in the WB menu.'
      : raw.fit?.wb ? 'Auto keeps it. Pick a light to replace it.'
      : 'You can replace it in the modes with a WB menu.');
}
/** The WB menu: in the modes that apply the white balance and have no Light menu, if there is a choice. */
function setBalances(raw: RawImage | undefined) {
  wbPick.hidden = !raw || (raw.mode !== 'wb' && raw.mode !== '709') || raw.wbs.length < 2;
  if (!raw) return;
  const odd = oddBalance(raw);
  const title = 'The gains for red and blue that make gray look gray. They change the values, not only how they are drawn.\n\n' +
    "As shot is what the camera saved as this photo's balance. The others are the camera's own estimate and presets, where the file has them, and daylight gains that LibRaw calculates from its color matrix.";
  wbPick.setItems(raw.wbs.map((c) => ({
    id: c.id,
    label: c.label,
    note: `${shortGains(c.gains)}${c.id === 'shot' && odd ? ' · unusual for this camera' : ''}`,
    title: c.id === 'shot' && odd ? odd : `White balance: ${c.source}.\n\n${title}`,
    ...(c.id === 'shot' && odd ? { short: 'As shot (unusual)', warn: true } : c.id === 'shot' ? { short: 'WB' } : {}),
  })), usedBalance(raw).id);
}
const lightPick = new Picker($('light'), (v) => {
  if (!image?.raw) return;
  rawOptions = { ...rawOptions, light: v as LightChoice };
  reloadRaw();
}, (keepWb) => {
  if (!image?.raw) return;
  rawOptions = { ...rawOptions, keepWb };
  reloadRaw();
});
/** The Light menu: only there while the values depend on it. */
function setLights(raw: RawImage | undefined) {
  const fit = raw?.mode === 'fit' ? raw.fit : null;
  lightPick.hidden = !fit;
  if (!raw || !fit) return;
  const odd = oddBalance(raw);
  const title = raw.wbFallback
    ? `The file has no as-shot white balance. Auto uses the D65 matrix and ${raw.wbFallback}.` +
      (fit.wb ? ' A light you pick sets both the matrix and the white balance.' : ' A light you pick changes only the matrix.')
    : 'The light the photo was taken under. It changes the values, not only how they are drawn: the camera matrix is calculated for it, ' +
    'and a light you pick sets the white balance too, unless the switch in the menu keeps the as-shot one.\n\n' +
    'Auto keeps the as-shot white balance and picks the light whose predicted balance is nearest. That is a guess: ' +
    "the balance may have been set by hand, and it can't identify LED or fluorescent light. Pick the light yourself if you know it.";
  const guessed = lightName(fit.auto.light);
  lightPick.setItems(
    [
      { id: 'auto', label: 'Auto', short: odd ? 'Auto (unusual WB)' : `${guessed} (auto)`, title: odd || title, warn: !!odd,
        note: odd ? `Keeps the saved white balance. Color matrix for ${guessed}`
          : fit.auto.why ? `Can't guess the light of this file, so ${guessed}` : `A guess from the as-shot white balance, now ${guessed}` },
      ...LIGHTS.map((l) => ({ ...l, title })),
    ],
    raw.options.light,
    {
      label: 'Keep as-shot white balance',
      title: "On: the picked light only selects the camera matrix. Off: it also sets the white balance, to the one the sensor sensitivities predict for it.\n\nTurn it on if you trust the file's balance, for example one set from a gray card.",
      ...(!fit.asShot ? { on: false, fixed: true, note: 'The file has none' }
        : !fit.wb ? { on: true, fixed: true, note: "This camera's data can't predict another one" }
        : raw.options.light === 'auto' ? { on: true, fixed: true, note: 'Auto always keeps it' }
        : { on: raw.options.keepWb, note: 'The light then selects only the matrix' }),
    },
  );
}
// Either one opens the sidebar. With the sidebar closed neither is lit, since neither is shown.
const syncPanel = bindSeg('panel', () => ($('sidebar').hidden ? '' : panel), (v) => {
  panel = v as Panel;
  $('sidebar').hidden = false;
});
const TOGGLES = ['bands', 'clip', 'isolate'] as const;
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
  !!image && params.channel === 'rgb' && hasPrimaries(image) && !mosaicShown();

const legend = $('legend');
legend.innerHTML = (['under', 'over', 'nan', 'negative', 'gamut'] as const)
  .map((k) => {
    const tag = k === 'over' ? 'button' : 'span';
    return `<${tag} data-k="${k}"><i style="background-color: rgb(${CLIP_COLORS[k].map((c) => Math.round(c * 255)).join(' ')})"></i><b></b></${tag}>`;
  })
  .join('');
const overButton = legend.querySelector('button')!;
overButton.type = 'button';
overButton.addEventListener('click', () => {
  markOver = !markOver;
  requestRender();
});
// Two quick clicks aren't the viewport's double-click, which fits the image.
overButton.addEventListener('dblclick', (e) => e.stopPropagation());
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
  const y = ch === 'l' || (ch === 'rgb' && isRec709(raw.mode));
  if (isRec709(raw.mode)) {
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
  const gamutName = image ? screenName(image) : '';
  const hdr = hdrShown();
  const optional = overOptional(), unmarked = optional && !markOver, white = image?.raw?.options.highlights === 'white';
  const key = [byY, perChannel, gamut, gamutName, data, lowNeg, hdr, optional, unmarked, white, ...neg].join('|');
  if (key === legendKey) return;
  legendKey = key;
  const what = byY ? (data ? "The components' mix (by the Y coefficients)" : 'Y') : perChannel ? '' : mosaicShown() ? 'The photosite' : '';
  const unmarkedLabel = hdr ? 'over: shown in HDR' : `over: ${white ? 'white' : 'rebuilt'}`;
  const text: Record<string, [string, string]> = {
    under: ['under', perChannel ? 'Every channel below the window low' : `${what || 'Value'} below the window low`],
    over: unmarked && hdr
      ? [unmarkedLabel, `Click to mark it red. ${perChannel ? 'Any channel' : what || 'Value'} above the window high. Not marked on the image or dimmed by Isolate, but drawn brighter than SDR white. Beyond the screen's current headroom it may be clipped or compressed by the browser or the system. The bar over the histogram is SDR and still marks it red`]
      : unmarked
      ? [unmarkedLabel, `Click to mark it red. Clipped highlights are drawn ${white ? 'white' : 'rebuilt'} (Highlights menu), so values above the window high aren't marked on the image. The marks return by themselves when the high is below where the sensor clips`]
      : optional
      ? ['over: marked red', `${perChannel ? 'Any channel' : what || 'Value'} above the window high. Click to remove the red and see ${hdr ? 'these values in HDR' : `the ${white ? 'white' : 'rebuilt'} highlights`}`]
      : ['over', perChannel ? 'Any channel above the window high, as shown on screen' : `${what || 'Value'} above the window high`],
    nan: ['NaN/Inf', 'Not a number, or infinite'],
    negative: [neg[0], neg[1] + onlyBelow],
    gamut: [
      'out of gamut',
      image?.raw
        ? `A ${gamutName} channel below 0 while Y ≥ 0: a color outside ${gamutName}, or noise near black. Clipped to 0 on screen${onlyBelow}`
        : `A channel below 0 on screen while Y ≥ 0: a color outside ${gamutName}, the primaries it is drawn with. Clipped to 0 on screen${onlyBelow}`,
    ],
  };
  legend.querySelectorAll<HTMLElement>('[data-k]').forEach((s) => {
    const [label, title] = text[s.dataset.k!];
    s.querySelector('b')!.textContent = label;
    s.title = title;
    if (s.dataset.k === 'gamut') s.hidden = !gamut;
  });
  overButton.classList.toggle('shown', unmarked);
  overButton.disabled = !optional;
  // No narrower when marked than before, so the button stays under the pointer.
  overButton.querySelector('b')!.dataset.widest = optional ? unmarkedLabel : '';
  if (optional) overButton.setAttribute('aria-pressed', String(!unmarked));
  else overButton.removeAttribute('aria-pressed');
}

function syncControls() {
  modePick.value = params.mode;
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
  // Log of Y only differs from log of each channel in the RGB view.
  logOfPick.hidden = params.mode !== 'log' || params.channel !== 'rgb' || (!!image && dataRgb(image));
  logOfPick.value = params.logOf;
  syncScreen();
  syncHdr();
  for (const id of TOGGLES) $(id).setAttribute('aria-pressed', String(params[id]));
  $('toggle-sidebar').setAttribute('aria-pressed', String(!$('sidebar').hidden));
  $('toggle-hist').setAttribute('aria-pressed', String(!$('hist-panel').classList.contains('collapsed')));
  syncPanel();
  $('info').hidden = panel !== 'info';
  $('color-picker').hidden = panel !== 'picker';
  channelPick.value = params.channel;
  sensorPick.value = sensorView;
  if (document.activeElement !== winLo) winLo.value = valueToInput(params.lo);
  if (document.activeElement !== winHi) winHi.value = valueToInput(params.hi);
  syncLegend();
}

$('toggle-sidebar').addEventListener('click', () => {
  $('sidebar').hidden = !$('sidebar').hidden;
  syncControls();
  requestRender();
});

// The help menu: links, which open in new tabs.
const helpMenu = $('help-menu');
const helpLinks = [...helpMenu.querySelectorAll('a')];
helpMenu.addEventListener('beforetoggle', (e) => {
  if ((e as ToggleEvent).newState === 'open') placeMenu($('help'), helpMenu, 230);
});
helpMenu.addEventListener('toggle', (e) => {
  if ((e as ToggleEvent).newState === 'open') helpLinks[0].focus();
});
helpMenu.addEventListener('click', () => helpMenu.hidePopover());
helpMenu.addEventListener('keydown', (e) => {
  if (e.key === '?') return; // on to the shortcut
  e.stopPropagation();
  if (e.metaKey || e.ctrlKey || e.altKey || moveInMenu(e, helpLinks)) return;
  if (e.key === 'Tab') helpMenu.hidePopover();
  else if (e.key === ' ') {
    e.preventDefault();
    (document.activeElement as HTMLElement).click();
  }
});
$('help').addEventListener('keydown', (e) => {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  e.preventDefault();
  helpMenu.showPopover();
});
window.addEventListener('resize', () => helpMenu.hidePopover());

$('toggle-hist').addEventListener('click', () => {
  $('hist-panel').classList.toggle('collapsed');
  syncControls();
  requestRender();
});

// File opening.
const fileInput = $<HTMLInputElement>('file');
/** The file chosen in the browser's own window, or null when it was closed. */
const chosen = <T,>(picking: Promise<T>) => picking.catch((e) => {
  if (e instanceof DOMException && e.name === 'AbortError') return null;
  throw e;
});
async function openPicker() {
  // An <input> gives files that can't be opened again after a refresh.
  if (!window.showOpenFilePicker) return fileInput.click();
  const handles = await chosen(window.showOpenFilePicker({ id: 'files', multiple: true, types: PICKER_TYPES }));
  if (handles) await addFiles(handles.map(fromHandle));
}
$('add-folder').addEventListener('click', async () => {
  const handle = await chosen(window.showDirectoryPicker!({ id: 'folder', mode: 'read' }));
  if (handle) await addFiles([fromHandle(handle)]);
});
$('clear-files').addEventListener('click', files.clear);
$('toggle-files').addEventListener('click', () => showFiles(!filesShown));
$('open').addEventListener('click', openPicker);
$('empty-open').addEventListener('click', openPicker);
fileInput.addEventListener('change', () => {
  const chosen = [...(fileInput.files ?? [])];
  if (chosen.length) void addFiles(chosen.map(fromFile));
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
  if (e.dataTransfer) void fromDrop(e.dataTransfer).then((nodes) => (nodes.length ? addFiles(nodes) : undefined));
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
bindResize('files-resize', () => {
  const w = $('files').getBoundingClientRect().width;
  return (dx) => {
    document.body.style.setProperty('--files-w', `${Math.max(MIN_FILES_W, w + dx)}px`);
    document.body.style.setProperty('--files-w', `${Math.max(MIN_FILES_W, $('files').getBoundingClientRect().width)}px`);
  };
});
$('files-resize').addEventListener('dblclick', () => {
  document.body.style.removeProperty('--files-w');
  saveSettings();
});
bindResize('info-resize', () => {
  const w = $('sidebar').getBoundingClientRect().width;
  // The stylesheet caps the width; stop at the same place, so dragging back responds at once.
  return (dx) => {
    document.body.style.setProperty('--info-w', `${Math.max(MIN_INFO_W, w - dx)}px`);
    document.body.style.setProperty('--info-w', `${Math.max(MIN_INFO_W, $('sidebar').getBoundingClientRect().width)}px`);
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
    '?': () => $('help-keys').click(),
    // Drops the pixel or area not added yet, or being dragged.
    Escape: () => {
      draft = press = null;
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
syncFiles();
fitToolbar(document.querySelector<HTMLElement>('.toolbar')!);
openHdr();

// ?url=<exr url> on startup.
const q = new URLSearchParams(location.search);
if (q.get('url')) loadUrl(q.get('url')!);
else {
  // The file shown before a refresh. Chrome wants a click first, unless it may always read it.
  void files.previous().then((last) => {
    if (!last || loads) return;
    if (last.allowed) return void files.open(last.item);
    const button = $('reopen');
    button.textContent = `Reopen ${last.item.node.name}`;
    button.hidden = false;
    button.addEventListener('click', () => void files.open(last.item));
  });
}
