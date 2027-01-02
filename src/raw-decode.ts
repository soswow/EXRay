/**
 * Camera RAW decoding via LibRaw (WebAssembly).
 *
 * LibRaw only unpacks the file. Black subtraction, normalization, white balance, demosaicing and
 * applying the camera → Rec.709 matrix are done here, so every step is known and the original integer
 * sensor values stay available for the pixel probe and the mosaic view.
 *
 * Every level that could be used for normalization is collected with where it came from (the
 * camera's makernote, LibRaw, or measured here), so the info panel can show them side by side and
 * the user can pick which ones are applied.
 */
import wasmUrl from '@colorhythm/libraw-wasm/libraw.wasm?url';
import type { LibRaw as LibRawClass } from '@colorhythm/libraw-wasm';
import { matchCamera, resolveFit, type CameraMatch } from './camera-fits';
import { exactHistogram } from './histogram';
import { buildDrawnHistograms, buildHistograms } from './image-histograms';
import { clipLevel, clippedChannels, cutHighlights, rebuildHighlights } from './highlights';
import { demosaic, FLIP_NAMES, lcm, maskedNoise, maskedRegions, minimalPeriod, orientCell, orientPixels, patternName, shiftCell, uprightOrigin, type MaskedNoise } from './raw-process';
import { isRec709, LIGHTS } from './types';
import type {
  BlackSource,
  ChannelHistogram,
  ChannelKey,
  CropId,
  DnSource,
  ExrAttribute,
  LevelCandidate,
  RawArea,
  RawClipped,
  RawImage,
  RawKeys,
  RawModeId,
  RawOptions,
  WbCandidate,
  WbId,
  WhiteSource,
} from './types';

type LibRawModule = typeof import('@colorhythm/libraw-wasm');
let libPromise: Promise<LibRawModule> | null = null;
let libModule: LibRawModule | null = null;

/** Loads LibRaw on first use, so opening EXR files never downloads it. */
function loadLibRaw(): Promise<LibRawModule> {
  return (libPromise ??= import('@colorhythm/libraw-wasm').then(async (m) => {
    // The binding doesn't propagate errors from its async instantiation callback.
    // Check the download here so a failed request can be reported and retried.
    const res = await fetch(wasmUrl);
    if (!res.ok) throw new Error(`Couldn't load LibRaw (HTTP ${res.status})`);
    const wasm = await res.arrayBuffer();
    if (!WebAssembly.validate(wasm)) throw new Error('Invalid LibRaw WebAssembly module');
    await m.LibRaw.initialize(wasm);
    libModule = m;
    return m;
  }).catch((err) => {
    libPromise = null;
    throw err;
  }));
}

/** Everything read from the file, kept so switching modes, levels or crops doesn't unpack again. */
interface Unpacked {
  fileId: number;
  kind: 'cfa' | 'linear';
  channels: 1 | 3;
  /** 'cfa': the full sensor readout. 'linear': the visible image, 3 values per pixel. */
  src: Uint16Array;
  srcW: number;
  srcH: number;
  /** Areas of `src` that can be shown; the first one is the default. */
  areas: RawArea[];
  /** LibRaw orientation to apply after cropping (0 when the data is already upright). */
  flip: number;
  /** Repeating CFA cell anchored at src (0, 0): color 0 R, 1 G, 2 B, 3 second G. */
  cellW: number;
  cellH: number;
  cellColor: number[];
  /** Black level per cell (anchored like cellColor) for each available source. */
  cellBlacks: Partial<Record<BlackSource, number[]>>;
  /** White level per CFA color (R, G, B, G2) for each available source other than 'data'. */
  whiteByColor: Partial<Record<WhiteSource, number[]>>;
  blacks: LevelCandidate<BlackSource>[];
  whites: LevelCandidate<WhiteSource>[];
  /** White balance multipliers for R, G, B, normalized to G = 1. */
  wb: [number, number, number];
  wbSource: string;
  /** Whether that is the file's own white balance. */
  wbAsShot: boolean;
  /** What can be used instead of it, itself first, and whether it is unusual: see RawImage. */
  wbs: WbCandidate[];
  wbOdd: number | null;
  /** The integers already include the camera's white balance, so no gains are applied here. */
  wbApplied: boolean;
  /** The color modes that make sense for these values. */
  modes: RawModeId[];
  /** The camera's entry in the table of fitted matrices, if it has one. */
  camera: CameraMatch | null;
  /** Camera RGB (white balanced) → linear sRGB/Rec.709, row-major 3×3. */
  rgbCam: number[];
  pattern: string;
  make: string;
  model: string;
  attributes: ExrAttribute[];
  notes: string[];
  noise: MaskedNoise | null;
  /** False when the integers are LibRaw's output (sRAW, LibRaw-demosaiced layouts), not the file's. */
  fileIntegers: boolean;
}

/** Histograms of one developed image, and the largest value drawn in place of a clipped one. */
interface Measured {
  histograms: Record<ChannelKey, ChannelHistogram>;
  recorded?: Partial<Record<ChannelKey, ChannelHistogram>>;
  max: number;
}

/**
 * Results that many settings leave as they are, each with what it was made from. They are about 5 bytes
 * per pixel: the developed image itself (16) is made again when needed, which is quick in comparison.
 */
interface Results {
  counts: { key: string; counts: Uint32Array[] } | null;
  mask: { key: string; mask: Uint8Array } | null;
  rebuilt: { key: string; plane: Uint32Array<ArrayBuffer>; pixels: [number, number, number] } | null;
  /** The last few, oldest first. */
  measured: Map<string, Measured>;
}
const KEEP_MEASURED = 6;

let cache: { file: Unpacked; byteSize: number; results: Results } | null = null;
let releases = 0;

/** Frees the unpacked file, and keeps a file still being unpacked from taking its place. */
export function releaseRaw() {
  cache = null;
  releases++;
}

export interface RawDecoded {
  width: number;
  height: number;
  /** RGBA float32, rows bottom-up. Like `raw.dn` and the highlights, empty if the page has it: see RawKeys. */
  data: Float32Array;
  raw: RawImage;
  lumaWeights: [number, number, number];
  histograms: Record<ChannelKey, ChannelHistogram>;
  recorded?: Partial<Record<ChannelKey, ChannelHistogram>>;
  histMs: number;
  /** The arrays that aren't kept here, so they can be handed over instead of copied. */
  transfer: Transferable[];
}

const REC709: [number, number, number] = [0.2126, 0.7152, 0.0722];

/** True for files that start like an OpenEXR file. */
export function isExr(buffer: ArrayBuffer): boolean {
  if (buffer.byteLength < 4) return false;
  return new DataView(buffer).getUint32(0, true) === 20000630;
}

/**
 * Develops a RAW file, unpacking it first unless it is the one unpacked last. Null if it isn't and there is
 * no `buffer`. `have` is what the page has of this file, and with `preview` the image comes without
 * highlights if they would have to be rebuilt (see RawClipped.pending).
 */
export async function decodeRaw(
  buffer: ArrayBuffer | null, fileId: number, mode: RawModeId, options: Partial<RawOptions> = {}, have?: RawKeys, preview = false,
): Promise<(RawDecoded & { byteSize: number }) | null> {
  let unpackMs = 0;
  let current = cache;
  if (current?.file.fileId !== fileId) {
    if (!buffer) return null;
    current = cache = null; // free the previous file before unpacking the next
    const t0 = performance.now(), before = releases;
    const file = await unpack(buffer, fileId);
    current = { file, byteSize: buffer.byteLength, results: { counts: null, mask: null, rebuilt: null, measured: new Map() } };
    if (releases === before) cache = current;
    unpackMs = performance.now() - t0;
  }
  const t1 = performance.now();
  const r = develop(current.file, current.results, mode, options, have, preview);
  r.raw.timings = { unpackMs, developMs: performance.now() - t1 - r.histMs };
  return { ...r, byteSize: current.byteSize };
}

// ---------- unpacking ----------

async function unpack(buffer: ArrayBuffer, fileId: number): Promise<Unpacked> {
  const { LibRaw } = await loadLibRaw();
  const lr = new LibRaw();
  await lr.waitUntilReady();
  try {
    lr.open(buffer);
    lr.unpack();
    return read(lr, fileId);
  } finally {
    lr.dispose();
  }
}

/** Inclusive Canon rectangle {t, l, b, r} → area, if it lies on the sensor. */
type Rect = { x: number; y: number; w: number; h: number };

/**
 * Canon makernote values. Levels come from the binding; the sensor areas are read from LibRaw's
 * struct directly, because the binding (libraw-wasm 1.1.1) decodes fields after
 * `AverageBlackLevel` at the wrong offsets. The offsets below match LibRaw 0.22's
 * libraw_canon_makernotes_t and are only trusted when the sensor size stored next to them
 * equals the raw buffer size.
 */
function readCanon(lr: LibRawClass, rawW: number, rawH: number) {
  const mk = lr.getMakernotes().canon;
  const levels = {
    specular: mk.SpecularWhiteLevel,
    normal: mk.NormalWhiteLevel,
    /** LibRaw stores these in its color order R, G, B, G2. */
    channelBlack: [...mk.ChannelBlackLevel].slice(0, 4),
    averageBlack: mk.AverageBlackLevel,
  };
  const areas: { crop?: Rect; active?: Rect; leftOB?: Rect; topOB?: Rect } = {};
  try {
    const mod = (libModule!.LibRaw as unknown as { module: { HEAPU8: Uint8Array; _libraw_get_makernotes(h: number): number } }).module;
    const ptr = mod._libraw_get_makernotes((lr as unknown as { lr: number }).lr);
    const dv = new DataView(mod.HEAPU8.buffer, ptr, 172);
    if (dv.getUint16(80, true) === rawW && dv.getUint16(82, true) === rawH) {
      const rect = (o: number): Rect | undefined => {
        const t = dv.getInt16(o, true), l = dv.getInt16(o + 2, true), b = dv.getInt16(o + 4, true), r = dv.getInt16(o + 6, true);
        if (!(l >= 0 && t >= 0 && r > l && b > t && r < rawW && b < rawH)) return undefined;
        return { x: l, y: t, w: r - l + 1, h: b - t + 1 };
      };
      areas.crop = rect(124);
      areas.leftOB = rect(140);
      areas.topOB = rect(148);
      areas.active = rect(156);
    }
  } catch {
    /* areas are optional */
  }
  return { levels, areas };
}

/**
 * Facts in LibRaw's structs that the binding has no function for: the camera's own crop, whether
 * the white balance is already in the values, and the table of white balances in the file. The offsets are those of LibRaw 0.22.1 for
 * wasm32 (libraw_data_t: sizes at 8, color at 5548), and are only trusted when known values stored
 * around them agree with the binding's.
 */
function readHidden(lr: LibRawClass): { crop: Rect | null; wbApplied: boolean; presets: Map<number, number[]> } {
  const none = { crop: null, wbApplied: false, presets: new Map() };
  try {
    const { HEAPU8 } = (libModule!.LibRaw as unknown as { module: { HEAPU8: Uint8Array } }).module;
    const sizes = (lr as unknown as { lr: number }).lr + 8, color = sizes - 8 + 5548;
    const dv = new DataView(HEAPU8.buffer);
    const u16 = (o: number) => dv.getUint16(sizes + o, true);
    const known =
      u16(0) === lr.getRawHeight() && u16(2) === lr.getRawWidth() && u16(8) === lr.getTopMargin() && u16(10) === lr.getLeftMargin() &&
      dv.getUint32(color + 147496, true) === lr.getColorMaximum() && dv.getFloat32(color + 147652, true) === lr.getCamMul(0);
    if (!known) return none;
    // raw_inset_crops[0]: left, top, width, height on the full readout; 65535 when the file has none.
    const [x, y, w, h] = [166, 168, 170, 172].map(u16);
    const ok = w > 0 && h > 0 && x + w <= lr.getRawWidth() && y + h <= lr.getRawHeight();
    // WB_Coeffs[256][4]: R, G, B, G2 per LIBRAW_WBI_… (EXIF LightSource numbers, and some of LibRaw's own).
    const presets = new Map<number, number[]>();
    for (let i = 0; i < 256; i++) {
      const [r, g, b] = [0, 1, 2].map((c) => dv.getInt32(color + 181588 + i * 16 + c * 4, true));
      if (r > 0 && g > 0 && b > 0) presets.set(i, [r / g, 1, b / g]);
    }
    return { presets, crop: ok ? { x, y, w, h } : null, wbApplied: (dv.getInt32(color + 186964, true) & 1) === 1 };
  } catch {
    return none;
  }
}

/** How far R and B gains are from daylight's, in stops and on average. Any usual light is within about 0.4. */
const tint = (wb: number[], day: number[]) => Math.log2((wb[0] * wb[2]) / (day[0] * day[2])) / 2;
/** Lights trade red for blue, so this stays small for all of them. Files from about 80 cameras reach 0.25. */
const ODD_TINT = 0.5;

/** The camera's white balances that can be chosen, and their LIBRAW_WBI_… numbers, best first. */
const PRESETS: { id: WbId; label: string; source: string; from: number[] }[] = [
  { id: 'auto', label: 'Camera auto', source: "the camera's own estimate for this photo", from: [82] },
  { id: 'daylight', label: 'Daylight', source: "the camera's daylight preset", from: [1, 9] },
  { id: 'cloudy', label: 'Cloudy', source: "the camera's cloudy preset", from: [10] },
  { id: 'shade', label: 'Shade', source: "the camera's shade preset", from: [11] },
  { id: 'tungsten', label: 'Tungsten', source: "the camera's tungsten preset", from: [3] },
  { id: 'fluorescent', label: 'Fluorescent', source: "the camera's preset for white fluorescent light", from: [14, 2] },
  { id: 'flash', label: 'Flash', source: "the camera's flash preset", from: [4] },
];

/** The entries of PRESETS that the file has usable numbers for. `day` are LibRaw's daylight gains, if it has any. */
function cameraPresets(table: Map<number, number[]>, day: number[] | null): WbCandidate[] {
  const list = PRESETS.flatMap(({ from, source, ...p }) => {
    const gains = from.map((i) => table.get(i)).find(Boolean);
    return gains && (!day || Math.abs(tint(gains, day)) < ODD_TINT)
      ? [{ ...p, source: `${source}, stored in the file (LibRaw WB_Coeffs)`, gains: gains as [number, number, number] }]
      : [];
  });
  // Tungsten light is the warmest of them. In files where it isn't, the names don't fit the numbers
  // (Canon EOS D60), so none of the presets can be trusted.
  const warmth = (c: WbCandidate) => c.gains[2] / c.gains[0];
  const tungsten = list.find((c) => c.id === 'tungsten');
  return tungsten && list.some((c) => c.id !== 'auto' && warmth(c) > warmth(tungsten)) ? list.filter((c) => c.id === 'auto') : list;
}

function read(lr: LibRawClass, fileId: number): Unpacked {
  const ip = lr.getIParams();
  const other = lr.getImgOther();
  const rawW = lr.getRawWidth(), rawH = lr.getRawHeight();
  const width = lr.getIWidth(), height = lr.getIHeight();
  const left = lr.getLeftMargin(), top = lr.getTopMargin();
  const maximum = lr.getColorMaximum();
  const black = lr.getBlack();
  const cblack = Array.from({ length: 6 }, (_, i) => lr.getCblack(i));
  const notes: string[] = [];
  const make = ip.make.trim(), model = ip.model.trim();
  const canon = make === 'Canon' ? readCanon(lr, rawW, rawH) : null;

  const { crop, wbApplied, presets } = readHidden(lr);
  const mono = ip.colors === 1;
  const fourColor = ip.colors === 4 && ip.cdesc !== 'RGBG';

  // White balance: as-shot multipliers, else daylight; normalized to green.
  let mul = [0, 1, 2].map((i) => lr.getCamMul(i));
  let wbSource = 'as shot (LibRaw cam_mul)';
  const wbAsShot = mul[0] > 0 && mul[1] > 0 && mul[2] > 0;
  if (!wbAsShot) {
    mul = [0, 1, 2].map((i) => lr.getPreMul(i));
    wbSource = 'daylight (LibRaw pre_mul)';
  }
  // LibRaw leaves pre_mul at 1, 1, 1 when it has no color matrix to calculate daylight gains from.
  if (!wbAsShot && (!(mul[0] > 0 && mul[1] > 0 && mul[2] > 0) || (mul[0] === mul[1] && mul[1] === mul[2]))) {
    mul = [1, 1, 1];
    wbSource = 'unity (LibRaw has no gains for this file)';
  }
  if (mono) wbSource = 'none: a monochrome sensor has no colors to balance';
  else if (wbApplied) {
    wbSource = "already applied in the file (LibRaw as_shot_wb_applied), so EXRay doesn't apply it again";
    notes.push("The camera multiplied these values by its white balance before saving them (as in Nikon sRAW, Sony's reduced-size RAW and in-camera multiple exposures). EXRay applies no gains, so Camera RGB with and without white balance are the same.");
  }
  if (mono || wbApplied) mul = [1, 1, 1];
  const wb: [number, number, number] = [mul[0] / mul[1], 1, mul[2] / mul[1]];
  // LibRaw's daylight gains, unless it has none: then pre_mul is 1, 1, 1 or not positive.
  const pre = [0, 1, 2].map((i) => lr.getPreMul(i)), known = pre.every((v) => v > 0) && !(pre[0] === pre[1] && pre[1] === pre[2]);
  const day = known ? [pre[0] / pre[1], 1, pre[2] / pre[1]] as [number, number, number] : null;
  // The Nikon D1 balances the signal before it is digitized, so the values need no gains. LibRaw sets
  // cam_mul to 1, 1, 1 for it, and no other white balance fits.
  const analog = /^nikon/i.test(make) && /^(nikon )?d1$/i.test(model);
  const fixedWb = mono || wbApplied || fourColor || analog;
  const offWb = wbAsShot && day && !fixedWb ? tint(wb, day) : 0;
  const wbs: WbCandidate[] = [
    wbAsShot || fixedWb ? { id: 'shot', label: 'As shot', source: wbSource, gains: wb }
    : day ? { id: 'libraw', label: 'LibRaw daylight', source: wbSource, gains: wb }
    : { id: 'unity', label: 'Unity', source: wbSource, gains: wb },
  ];
  if (!fixedWb) {
    wbs.push(...cameraPresets(presets, day));
    if (wbAsShot && day) wbs.push({ id: 'libraw', label: 'LibRaw daylight', source: 'daylight (LibRaw pre_mul)', gains: day });
  }
  const rgbCam: number[] = [];
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) rgbCam.push(lr.getRgbCam(i, j));

  const linearMax = [0, 1, 2, 3].map((i) => lr.getLinearMax(i));
  const filters = ip.filters >>> 0;

  const attributes: ExrAttribute[] = [];
  const attr = (n: string, v: string | number) => attributes.push({ name: n, type: '', display: String(v) });
  attr('Camera', `${make} ${model}`.trim());
  if (other.iso_speed) attr('ISO', Math.round(other.iso_speed));
  if (other.shutter) attr('Shutter', other.shutter >= 1 ? `${other.shutter} s` : `1/${Math.round(1 / other.shutter)} s`);
  if (other.aperture) attr('Aperture', `f/${other.aperture.toFixed(1)}`);
  if (other.focal_len) attr('Focal length', `${Number(other.focal_len.toFixed(1))} mm`);
  try {
    const lens = lr.getLensInfo().Lens;
    if (lens) attr('Lens', lens);
  } catch { /* lens info is optional */ }
  if (other.timestamp) attr('Taken', new Date(Number(other.timestamp) * 1000).toISOString().replace('T', ' ').slice(0, 19));
  if (ip.dng_version) attr('DNG version', [24, 16, 8, 0].map((s) => (ip.dng_version >>> s) & 255).join('.'));
  if (ip.software) attr('Software', ip.software);
  attr('Unpacker', `LibRaw ${lr.unpackFunctionName()}`);
  const flip = lr.getFlip();
  if (flip) attr('Orientation', FLIP_NAMES[flip] ?? `flip ${flip}`);
  const aspect = lr.getPixelAspect();
  if (aspect > 0 && Math.abs(aspect - 1) > 0.005) {
    attr('Pixel aspect', `${Number(aspect.toFixed(3))} (width ÷ height)`);
    notes.push(`The photosites of this camera aren't square: they are ${Number(aspect.toFixed(3))} times as wide as high. EXRay draws every photosite as a square, so the picture looks ${aspect < 1 ? 'too wide' : 'too narrow'}.`);
  }

  // White candidates shared by both layouts. Values are per LibRaw color R, G, B, G2.
  const level4 = (v: number) => [v, v, v, v];
  const whites: LevelCandidate<WhiteSource>[] = [
    { id: 'libraw', label: 'LibRaw maximum', source: 'LibRaw color.maximum: its own per-camera value (camera table or bit depth), not a single file tag', values: level4(maximum) },
  ];
  const whiteByColor: Unpacked['whiteByColor'] = { libraw: level4(maximum) };
  if (linearMax.some((v) => v > 0)) {
    const isSpec = !!canon && canon.levels.specular > 0 && linearMax.every((v) => v === canon.levels.specular);
    whites.push({
      id: 'linear',
      label: isSpec ? 'Canon specular' : 'LibRaw linear_max',
      source: isSpec ? 'Canon makernote SpecularWhiteLevel (LibRaw copies it to linear_max)' : 'LibRaw color.linear_max, read from the file\'s maker data',
      values: linearMax.map((v) => v || null),
    });
    whiteByColor.linear = linearMax.map((v) => v || maximum);
  }
  if (canon && canon.levels.normal > 0) {
    whites.push({ id: 'normal', label: 'Canon normal', source: 'Canon makernote NormalWhiteLevel', values: level4(canon.levels.normal) });
    whiteByColor.normal = level4(canon.levels.normal);
  }

  const camera = matchCamera([[make, model], [ip.normalized_make, ip.normalized_model]]);
  const common = {
    fileId, wb, wbSource, wbAsShot: wbAsShot || wbApplied || mono, wbs, wbOdd: Math.abs(offWb) > ODD_TINT ? offWb : null, wbApplied, camera, rgbCam, make, model, attributes, notes, whites, whiteByColor,
    modes: (mono ? ['cam'] : ['cam', 'wb', '709', 'fit']) as RawModeId[],
  };
  const makerCrop = crop && {
    id: 'maker' as const,
    label: 'Camera crop',
    source: `The picture area stated in the file (${ip.dng_version ? 'DNG DefaultCropOrigin and DefaultCropSize' : "the maker's private metadata"}), read by LibRaw as raw_inset_crops`,
  };

  /** For values without a mosaic, `src` starts at LibRaw's margins, so its areas do too. */
  const linearAreas = (): RawArea[] => {
    const inside = crop && crop.x >= left && crop.y >= top && crop.x + crop.w <= left + width && crop.y + crop.h <= top + height;
    return [
      ...(inside && makerCrop ? [{ ...makerCrop, x: crop.x - left, y: crop.y - top, w: crop.w, h: crop.h }] : []),
      { id: 'libraw', label: 'LibRaw visible area', source: 'LibRaw raw size minus its margins', x: 0, y: 0, w: width, h: height },
    ];
  };

  const raw = filters && !ip.is_foveon ? lr.getRawImage() : null;
  const oddLayout = width > rawW - left || height > rawH - top || left < 0 || top < 0;

  if (raw && !oddLayout && !fourColor) {
    // The repeating cell must cover both the color pattern and any black-level pattern.
    // lr.color() and the black pattern are in visible-area coordinates.
    const [pw, ph] = filters === 9 ? [6, 6] : filters < 1000 ? [16, 16] : [2, 8];
    // LibRaw stores the black pattern as rows, then columns.
    const cw = lcm(pw, cblack[5] || 1), ch = lcm(ph, cblack[4] || 1);
    const blackAt = (x: number, y: number) => {
      const c = lr.color(y, x);
      const pat = cblack[4] && cblack[5] ? lr.getCblack(6 + (y % cblack[4]) * cblack[5] + (x % cblack[5])) : 0;
      return black + cblack[Math.min(c, 3)] + pat;
    };
    const { w: cellW, h: cellH } = minimalPeriod(cw, ch, (x, y) => `${lr.color(y, x)}:${blackAt(x, y)}`);
    const visColor: number[] = [], visBlack: number[] = [];
    for (let y = 0; y < cellH; y++) {
      for (let x = 0; x < cellW; x++) {
        visColor.push(lr.color(y, x));
        visBlack.push(blackAt(x, y));
      }
    }
    // Re-anchor the cell at the top-left of the full readout.
    const cellColor = shiftCell(visColor, cellW, cellH, -left, -top);
    const cellIndex = (x: number, y: number) => (y % cellH) * cellW + (x % cellW);
    const cellBlacks: Unpacked['cellBlacks'] = { libraw: shiftCell(visBlack, cellW, cellH, -left, -top) };

    // The full readout, kept so any area (including the masked border) can be shown.
    const src = raw.slice(0, rawW * rawH);

    // Sensor areas, in raw coordinates.
    const areas: RawArea[] = [];
    const a = canon?.areas;
    if (a?.crop) areas.push({ id: 'maker', label: 'Canon default crop', source: 'Canon makernote (SensorInfo crop, inclusive borders)', ...a.crop });
    else if (crop && makerCrop) areas.push({ ...makerCrop, ...crop });
    if (a?.active) areas.push({ id: 'active', label: 'Canon active area', source: 'Canon makernote ActiveArea', ...a.active });
    areas.push({ id: 'libraw', label: 'LibRaw visible area', source: 'LibRaw raw size minus its margins', x: left, y: top, w: width, h: height });
    areas.push({ id: 'full', label: 'Full readout', source: 'Everything in the file, including the masked border', x: 0, y: 0, w: rawW, h: rawH });

    // Noise and measured black from the masked border.
    const known = [
      a?.leftOB && { ...a.leftOB, name: `Canon left optical black ${a.leftOB.w} px` },
      a?.topOB && { ...a.topOB, name: `Canon top optical black ${a.topOB.h} px` },
    ].filter((r): r is Rect & { name: string } => !!r);
    let noise = maskedNoise(src, rawW, maskedRegions(rawW, rawH, left, top, known), cellIndex, cellW * cellH);
    // A border that isn't dark (lit or dummy photosites, as LibRaw's margin can be) would give
    // meaningless noise and black numbers: require its mean to sit near LibRaw's black.
    if (noise) {
      const lr = shiftCell(visBlack, cellW, cellH, -left, -top);
      const off = Math.max(...noise.cellMean.map((m, i) => (Number.isFinite(m) ? Math.abs(m - lr[i]) : 0)));
      // Compared with one σ and not several: light in the border raises its σ as much as its mean.
      if (off > Math.max(8, noise.sigma)) {
        notes.push(`The masked border (${noise.region}) averages ${off.toFixed(1)} DN away from LibRaw's black level, so it is probably not dark: no noise or measured black from it.`);
        noise = null;
      }
    }

    // Black candidates per color.
    const perColor = (cellValues: number[], weights?: number[]) =>
      [0, 1, 2, 3].map((c) => {
        let s = 0, n = 0;
        cellColor.forEach((k, i) => {
          if (k !== c || !Number.isFinite(cellValues[i])) return;
          const w = weights ? weights[i] : 1;
          s += cellValues[i] * w;
          n += w;
        });
        return n ? s / n : null;
      });
    const hasG2 = cellColor.includes(3);
    const blacks: LevelCandidate<BlackSource>[] = [];
    if (canon && canon.levels.channelBlack.some((v) => v > 0)) {
      const cb = canon.levels.channelBlack;
      blacks.push({ id: 'maker', label: 'Canon', source: 'Canon makernote ChannelBlackLevel (per channel)', values: [cb[0], cb[1], cb[2], hasG2 ? cb[3] : null] });
      cellBlacks.maker = cellColor.map((c) => cb[c]);
    }
    blacks.push({
      id: 'libraw',
      label: 'LibRaw',
      source:
        `LibRaw black + cblack[] = ${black} + ${cblack.slice(0, 4).join('/')}${cblack[4] && cblack[5] ? ` + ${cblack[4]}×${cblack[5]} pattern` : ''}. ` +
        'For some cameras (Canon among them) LibRaw computes this from the masked border: the mean per CFA color, truncated to an integer, so it can sit up to 1 DN below that mean.',
      values: perColor(cellBlacks.libraw!),
    });
    if (noise) {
      cellBlacks.masked = noise.cellMean.map((m, i) => (Number.isFinite(m) ? m : cellBlacks.libraw![i]));
      blacks.push({
        id: 'masked',
        label: 'Masked mean',
        source:
          `Measured here: mean DN of the masked border after 5σ clipping (${noise.region}, ${noise.used.toLocaleString()} of ${noise.pixels.toLocaleString()} px kept). ` +
          "Used by default when it is within 1 DN of LibRaw's black in every channel: LibRaw then has the same level as a whole number.",
        values: perColor(noise.cellMean, noise.cellCount),
      });
    }

    return {
      ...common,
      kind: 'cfa',
      channels: 1,
      src,
      srcW: rawW,
      srcH: rawH,
      areas,
      flip,
      cellW,
      cellH,
      cellColor,
      cellBlacks,
      blacks,
      pattern: patternName(visColor, cellW, cellH, filters === 9),
      noise,
      fileIntegers: true,
    };
  }

  // Monochrome sensor: one value per photosite and no color filters. The value is repeated in R, G and B.
  const gray = mono && !oddLayout ? lr.getRawImage() : null;
  if (gray) {
    const src = new Uint16Array(width * height * 3);
    for (let y = 0, d = 0; y < height; y++) {
      for (let x = 0, i = (y + top) * rawW + left; x < width; x++, i++, d += 3) src[d] = src[d + 1] = src[d + 2] = gray[i];
    }
    notes.push('Monochrome sensor: every photosite records the same light, so R, G and B are the same number and nothing is interpolated.');
    const bl = lr.getBlackLevel(0);
    return {
      ...common,
      camera: null,
      rgbCam: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      kind: 'linear',
      channels: 3,
      src,
      srcW: width,
      srcH: height,
      areas: linearAreas(),
      flip,
      cellW: 3,
      cellH: 1,
      cellColor: [0, 1, 2],
      cellBlacks: { libraw: [bl, bl, bl] },
      blacks: [{ id: 'libraw', label: 'LibRaw', source: 'LibRaw black level', values: [bl, bl, bl, null] }],
      pattern: 'monochrome',
      noise: null,
      fileIntegers: true,
    };
  }

  // Already demosaiced in the file (linear DNG, sRAW, Foveon).
  const c4 = lr.getColor4Image(), c3 = c4 ? null : lr.getColor3Image();
  if ((c4 || c3) && !oddLayout) {
    const s = (c4 ?? c3)!, n = c4 ? 4 : 3;
    const src = new Uint16Array(width * height * 3);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = ((y + top) * rawW + x + left) * n, d = (y * width + x) * 3;
        src[d] = s[i];
        src[d + 1] = s[i + 1];
        src[d + 2] = s[i + 2];
      }
    }
    // Canon sRAW stores subsampled YCbCr; LibRaw turns it into RGB and interpolates the chroma.
    const sraw = /sraw/i.test(lr.unpackFunctionName());
    notes.push(
      ip.is_foveon
        ? 'Foveon sensor: three values per pixel, no mosaic.'
        : sraw
          ? 'Canon sRAW: the file stores subsampled YCbCr, which LibRaw converts to RGB (interpolating the chroma). These integers are LibRaw\'s, not the file\'s, so no DN readout.'
          : 'This file stores already demosaiced (linear) RGB, so there is no mosaic to show.',
    );
    if (ip.is_foveon && !wbAsShot) {
      notes.push(
        'LibRaw gives no as-shot white balance for this file, so EXRay uses daylight gains. The Foveon matrix has large negative terms, so in Rec.709 even a small error in these gains becomes a clear color cast.',
      );
    }
    const bl = [0, 1, 2].map((c) => lr.getBlackLevel(c));
    return {
      ...common,
      kind: 'linear',
      channels: 3,
      src,
      srcW: width,
      srcH: height,
      areas: linearAreas(),
      flip,
      cellW: 3,
      cellH: 1,
      cellColor: [0, 1, 2],
      cellBlacks: { libraw: bl },
      blacks: [{ id: 'libraw', label: 'LibRaw', source: 'LibRaw black level per channel', values: [bl[0], bl[1], bl[2], null] }],
      pattern: ip.is_foveon ? 'Foveon' : sraw ? 'Canon sRAW (RGB from LibRaw)' : 'linear RGB',
      noise: null,
      fileIntegers: !sraw,
    };
  }

  // Unusual layouts (e.g. Fuji SuperCCD): let LibRaw develop to linear 16-bit camera RGB.
  // LibRaw also applies the orientation here. Four filter colors (RGB and emerald, or cyan, magenta,
  // yellow and green) don't fit into R, G and B, so there LibRaw also applies the white balance
  // and its matrix from four channels to linear Rec.709.
  const gains = [0, 1, 2, 3].map((i) => (wbAsShot ? lr.getCamMul(i) : lr.getPreMul(i)));
  // As LibRaw does: a missing gain is 1.
  const four = fourColor ? gains.map((g) => (g > 0 ? g : 1)) : null;
  for (let i = 0; i < 4; i++) lr.setUserMul(i, four ? four[i] : 1);
  lr.setOutputColor(four ? 1 : 0);
  // Bilinear, like EXRay's own. LibRaw's choice for four colors (VNG) takes seconds here.
  if (four) lr.setDemosaic(0);
  lr.setOutputBps(16);
  lr.setGamma(0, 1);
  lr.setGamma(1, 1);
  lr.setNoAutoBright(1);
  lr.setHighlight(1); // unclipped
  lr.dcrawProcess();
  const img = lr.dcrawMakeMemImage();
  if (img.colors < 3 || img.bits !== 16) throw new Error(`LibRaw produced an unexpected ${img.colors}-channel, ${img.bits}-bit image`);
  const px = new Uint16Array(img.data.buffer, img.data.byteOffset, img.data.byteLength / 2);
  const src = new Uint16Array(img.width * img.height * 3);
  for (let i = 0, j = 0; j < src.length; i += img.colors, j += 3) {
    src[j] = px[i];
    src[j + 1] = px[i + 1];
    src[j + 2] = px[i + 2];
  }
  // LibRaw scales the largest gain to 65535, so a neutral clips where the smallest gain ends.
  const white = four ? Math.round((65535 * Math.min(...four)) / Math.max(...four)) : 65535;
  if (four) {
    const names = ip.cdesc.slice(0, 4).split('');
    const g = four.map((v, i) => `${names[i]} ${Number((v / four[1]).toFixed(4))}`).join(', ');
    notes.push(
      `This sensor has four filter colors (${names.join(', ')}). LibRaw demosaics them and turns all four into linear Rec.709 with white balance (${g}) and a 3×4 matrix, so there is no camera RGB to show. ` +
        'Values are LibRaw output, and colors outside Rec.709 are cut off at 0 by it.',
    );
  } else notes.push('Unusual sensor layout: demosaiced by LibRaw, so values are LibRaw output (black subtracted, scaled to 16 bit), not the file\'s raw integers.');
  const fourWb = { gains: [1, 1, 1] as [number, number, number], source: `applied by LibRaw to four channels, ${wbAsShot ? 'as shot (cam_mul)' : 'daylight (pre_mul)'}` };
  return {
    ...common,
    ...(four && {
      wb: fourWb.gains,
      wbSource: fourWb.source,
      wbs: [{ id: 'shot' as const, label: 'As shot', ...fourWb }],
      wbAsShot: true,
      rgbCam: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      modes: ['709'] as RawModeId[],
    }),
    whites: [{
      id: 'libraw',
      label: 'LibRaw output',
      source: four ? 'LibRaw scales the channel with the largest gain to 16 bit. This is where the channel with the smallest gain clips' : 'LibRaw scales its output to 16 bit',
      values: level4(white),
    }],
    whiteByColor: { libraw: level4(white) },
    kind: 'linear',
    channels: 3,
    src,
    srcW: img.width,
    srcH: img.height,
    areas: [{ id: 'libraw', label: 'LibRaw output', source: 'Developed by LibRaw', x: 0, y: 0, w: img.width, h: img.height }],
    flip: 0,
    cellW: 3,
    cellH: 1,
    cellColor: [0, 1, 2],
    cellBlacks: { libraw: [0, 0, 0] },
    blacks: [{ id: 'libraw', label: 'LibRaw output', source: 'Black already subtracted by LibRaw', values: [0, 0, 0, null] }],
    pattern: four ? `${ip.cdesc.slice(0, 4)}, demosaiced by LibRaw` : 'demosaiced by LibRaw',
    noise: null,
    fileIntegers: false,
  };
}

// ---------- developing ----------

/** Exact DN counts per cell, before any processing. */
function countDn(dn: Uint16Array, W: number, H: number, cfa: boolean, cellW: number, cellH: number, cells: number): Uint32Array[] {
  const counts = Array.from({ length: cells }, () => new Uint32Array(65536));
  if (cfa) {
    for (let y = 0; y < H; y++) {
      const row = y * W, cy = (y % cellH) * cellW;
      for (let x = 0; x < W; x++) counts[cy + (x % cellW)][dn[row + x]]++;
    }
  } else {
    for (let i = 0; i < W * H * 3; i += 3) {
      counts[0][dn[i]]++;
      counts[1][dn[i + 1]]++;
      counts[2][dn[i + 2]]++;
    }
  }
  return counts;
}

/** Default area: the camera's own crop when known, else LibRaw's visible area. */
export const defaultCrop = (areas: RawArea[]): CropId => areas[0]?.id ?? 'libraw';

/**
 * Default black, for any camera: the masked-border mean measured here when it lies within 1 DN of
 * LibRaw's black in every cell. LibRaw then holds the same level as a whole number, and the mean
 * keeps the fraction. (For Canon, LibRaw truncates this kind of mean, so its black can sit up to
 * 1 DN low, and not equally per channel.) Further apart, LibRaw's black comes from somewhere else,
 * such as the file's metadata, and stays the default.
 */
export function defaultBlack(u: Pick<Unpacked, 'cellBlacks'>): BlackSource {
  const m = u.cellBlacks.masked, l = u.cellBlacks.libraw;
  return m && l && m.every((v, i) => Math.abs(v - l[i]) < 1) ? 'masked' : 'libraw';
}

function develop(u: Unpacked, results: Results, asked: RawModeId, opts: Partial<RawOptions>, have: RawKeys | undefined, preview: boolean): RawDecoded {
  // Options fall back to LibRaw's choices when a source isn't available for this file.
  const area = u.areas.find((a) => a.id === opts.crop) ?? u.areas.find((a) => a.id === defaultCrop(u.areas))!;
  const blackId: BlackSource = opts.black && u.cellBlacks[opts.black] ? opts.black : defaultBlack(u);
  const whiteId: WhiteSource = opts.white && (opts.white === 'data' || u.whiteByColor[opts.white]) ? opts.white : 'libraw';
  const n = u.channels;
  const cfa = u.kind === 'cfa';
  // Sensitivities describe what the sensor recorded. Without a mosaic, another program or LibRaw
  // has processed the values (linear DNG, sRAW), whatever camera the file names.
  const light = opts.light ?? 'auto', keepWb = opts.keepWb ?? false;
  const fit = cfa && u.camera && !u.wbApplied ? resolveFit(u.camera, light, u.wbAsShot ? u.wb : null, keepWb, u.wbOdd !== null) : null;
  const allowed = u.modes.includes(asked) ? asked : u.modes[0];
  const mode = allowed === 'fit' && !fit ? '709' : allowed;

  // Crop (unrotated); the cell is re-anchored at the area's top-left.
  let W = area.w, H = area.h;
  const dnKey = [area.x, area.y, W, H].join();
  const crop = () => {
    if (area.x === 0 && area.y === 0 && area.w === u.srcW && area.h === u.srcH) return u.src.slice();
    const out = new Uint16Array(area.w * area.h * n);
    for (let y = 0; y < area.h; y++) out.set(u.src.subarray(((y + area.y) * u.srcW + area.x) * n, ((y + area.y) * u.srcW + area.x + area.w) * n), y * area.w * n);
    return out;
  };
  const shift = <T>(cell: T[]) => (cfa ? shiftCell(cell, u.cellW, u.cellH, area.x, area.y) : cell);
  const cellColor = shift(u.cellColor);
  const cellBlack = shift(u.cellBlacks[blackId]!);
  const cells = cellColor.length;
  if (results.counts?.key !== dnKey) results.counts = { key: dnKey, counts: countDn(crop(), W, H, cfa, u.cellW, u.cellH, cells) };
  const { counts } = results.counts;

  // Data maximum per color (the 'data' white candidate) and per-channel integer stats.
  const dataMax = [0, 0, 0, 0], atMax = [0, 0, 0, 0];
  counts.forEach((h, i) => {
    const c = cellColor[i];
    let m = 65535;
    while (m > 0 && !h[m]) m--;
    if (m > dataMax[c]) [dataMax[c], atMax[c]] = [m, h[m]];
    else if (m === dataMax[c]) atMax[c] += h[m];
  });
  const present = [0, 1, 2, 3].map((c) => cellColor.includes(c));
  const whites: LevelCandidate<WhiteSource>[] = [
    ...u.whites,
    {
      id: 'data',
      label: 'Data max',
      source: `Measured here: the highest DN in the shown area (${area.label}), and how many photosites have it`,
      values: dataMax.map((v, c) => (present[c] ? v : null)),
      detail: atMax.map((k, c) => (present[c] ? `${k.toLocaleString()} at max` : '')),
    },
  ];
  const whiteByColor = whiteId === 'data' ? dataMax.map((v) => v || 1) : u.whiteByColor[whiteId]!;
  const cellWhite = cellColor.map((c) => whiteByColor[c]);

  // The chosen white balance. Mode 'fit' uses the file's, unless the light picked for its matrix sets one.
  const chosen = u.wbs.find((c) => c.id === opts.wb) ?? u.wbs[0], base = mode === 'fit' ? u.wbs[0] : chosen;
  const lightWb = mode === 'fit' && fit!.balance === 'light' ? fit!.wb! : null;
  const balance: [number, number, number] = lightWb ? [lightWb[0], 1, lightWb[1]] : base.gains;
  const wbSource = lightWb ? `predicted from the sensor sensitivities for ${LIGHTS.find((l) => l.id === fit!.light)!.label}` : base.source;
  const wb: [number, number, number] = mode === 'cam' ? [1, 1, 1] : balance;
  const chOf = (c: number) => (c === 3 ? 1 : c);
  // One scale for every photosite: 1.0 is the green white level. Each photosite keeps its own
  // black, but no channel is stretched to its own white, so channel ratios stay as recorded
  // (times WB). Where each channel clips is reported separately (`clip`).
  // The reference is the green photosite with the smallest white − black, so green's clip point
  // is exactly 1.0 even when G and G2 have different levels.
  let gi = -1;
  for (let i = 0; i < cells; i++) {
    if (chOf(cellColor[i]) !== 1) continue;
    if (gi < 0 || cellWhite[i] - cellBlack[i] < cellWhite[gi] - cellBlack[gi]) gi = i;
  }
  gi = Math.max(0, gi);
  const ref = {
    black: cellBlack[gi],
    white: cellWhite[gi],
    range: Math.max(1e-9, cellWhite[gi] - cellBlack[gi]),
    name: cellColor[gi] === 3 ? 'G2' : 'G',
  };
  const cellScale = cellColor.map((c) => wb[chOf(c)] / ref.range);
  // Per channel R, G, B: the lowest clip point among its photosites, in displayed units.
  const clip = [0, 1, 2].map((k) => {
    let best: RawImage['clip'][number] = null;
    for (let i = 0; i < cells; i++) {
      if (chOf(cellColor[i]) !== k) continue;
      const value = (cellWhite[i] - cellBlack[i]) * cellScale[i];
      if (!best || value < best.value) best = { value, white: cellWhite[i], black: cellBlack[i] };
    }
    return best;
  });

  const dnStats = [0, 1, 2].map((k) => {
    let max = -1, atMaxK = 0, min = 65536, low = 0, count = 0;
    counts.forEach((h, i) => {
      if (chOf(cellColor[i]) !== k) return;
      for (let v = 0; v < 65536; v++) {
        const m = h[v];
        if (!m) continue;
        count += m;
        if (v < min) min = v;
        if (v > max) [max, atMaxK] = [v, m];
        else if (v === max) atMaxK += m;
        if (v <= cellBlack[i]) low += m;
      }
    });
    return { max, atMax: atMaxK, min, atOrBelowBlack: low, count };
  });

  // Exact photosite histograms of the values shown (not in the Rec.709 modes, where R/G/B are mixed).
  const photositeHistograms = () => {
    if (isRec709(mode)) return undefined;
    const per = [0, 1, 2].map((k) => {
      const vals: number[] = [], cnt: number[] = [], steps: number[] = [], sources: DnSource[] = [];
      counts.forEach((h, i) => {
        if (chOf(cellColor[i]) !== k) return;
        for (let v = 0; v < 65536; v++) {
          if (!h[v]) continue;
          vals.push((v - cellBlack[i]) * cellScale[i]);
          cnt.push(h[v]);
          steps.push(cellScale[i]);
          sources.push({ cell: ['R', 'G', 'B', 'G2'][cellColor[i]], dn: v });
        }
      });
      const f = (a: number[]) => Float64Array.from(a);
      return exactHistogram(f(vals), f(cnt), f(steps), sources);
    });
    return { R: per[0], G: per[1], B: per[2] };
  };

  // Orientation.
  const rotated = (u.flip & 4) !== 0;
  let cellW = u.cellW, cellH = u.cellH;
  let oc: [number, number, number, number][] = cellColor.map((c, i) => [c, cellBlack[i], cellScale[i], cellWhite[i]]);
  if (cfa) ({ cell: oc, cw: cellW, ch: cellH } = orientCell(oc, cellW, cellH, W, H, u.flip));
  if (rotated) [W, H] = [H, W];
  const oColor = oc.map((c) => c[0]), oBlack = oc.map((c) => c[1]), oScale = oc.map((c) => c[2]), oWhite = oc.map((c) => c[3]);

  // Luminance weights: Y of the Rec.709 result, expressed on whatever RGB `data` holds. For camera
  // RGB that takes LibRaw's matrix, which every camera has.
  const yCam = [0, 1, 2].map((j) => REC709[0] * u.rgbCam[j] + REC709[1] * u.rgbCam[3 + j] + REC709[2] * u.rgbCam[6 + j]);
  const lumaWeights: [number, number, number] =
    isRec709(mode) ? REC709 : mode === 'wb' ? [yCam[0], yCam[1], yCam[2]] : [yCam[0] * balance[0], yCam[1] * balance[1], yCam[2] * balance[2]];

  const matrix = !isRec709(mode) ? null : mode === 'fit' ? fit!.matrix : u.rgbCam;
  const highlights = opts.highlights ?? 'rebuilt';
  // In camera RGB a clipped white is white as it is, and LibRaw's output no longer shows what clipped.
  const found = mode === 'cam' || !u.fileIntegers ? null
    : findClipped({ counts, cellColor, cellBlack, cellWhite, color: oColor, black: oBlack, scale: oScale, white: oWhite });
  // A gray under the light of the photo, whatever balance is applied: an unusual one in the file says nothing about it.
  const light0 = (u.wbOdd !== null && u.wbs.find((c) => c.id === 'libraw')?.gains) || u.wb;
  const neutral: [number, number] = [light0[0] / wb[0], light0[2] / wb[2]];

  // What each result is made from. The numbers count and not their source, as two sources often agree.
  const values = [dnKey, cellBlack, cellScale], dataKey = JSON.stringify([values, matrix]);
  let planeKey = !found || highlights === 'recorded' ? null
    : highlights === 'white' ? JSON.stringify(['white', values, found.limit])
    : JSON.stringify(['rebuilt', values, found.cellLevel, neutral, found.clipAt]);
  const pending = preview && highlights === 'rebuilt' && planeKey !== null && results.rebuilt?.key !== planeKey && have?.data !== dataKey;
  if (pending) planeKey = null;
  const measuredKey = (plane: string | null) => JSON.stringify([mode, lumaWeights, dataKey, plane]);
  let measured = results.measured.get(measuredKey(planeKey));
  const kept = planeKey !== null && results.rebuilt?.key === planeKey ? results.rebuilt : null;
  const draw = planeKey !== null && !kept && !(measured && have?.plane === planeKey);

  let dn = new Uint16Array(0), data = new Float32Array(0);
  let plane: Uint32Array<ArrayBuffer> | null = kept?.plane ?? null, pixels = kept?.pixels ?? null;
  const calculate = have?.data !== dataKey || draw || !measured;
  if (calculate || have?.dn !== dnKey) dn = orientPixels(crop(), area.w, area.h, n, u.flip);
  if (calculate) {
    data = new Float32Array(W * H * 4);
    if (cfa) {
      // Normalized photosites go into the alpha lane (rows top-down), so no extra plane is needed.
      for (let y = 0; y < H; y++) {
        const row = y * W, cy = (y % cellH) * cellW;
        for (let x = 0; x < W; x++) {
          const c = cy + (x % cellW);
          data[(row + x) * 4 + 3] = (dn[row + x] - oBlack[c]) * oScale[c];
        }
      }
      demosaic(data, 4, 3, W, H, oColor.map(chOf), cellW, cellH, data);
      for (let i = 3; i < data.length; i += 4) data[i] = 1;
    } else {
      for (let y = 0; y < H; y++) {
        const out = (H - 1 - y) * W * 4;
        for (let x = 0; x < W; x++) {
          const s = (y * W + x) * 3, o = out + x * 4;
          for (let c = 0; c < 3; c++) data[o + c] = (dn[s + c] - oBlack[c]) * oScale[c];
          data[o + 3] = 1;
        }
      }
    }
    if (draw && highlights === 'white') plane = cutHighlights(data, W, H, found!.limit);
    else if (draw) {
      const maskKey = JSON.stringify([dnKey, found!.cellLevel]);
      if (results.mask?.key !== maskKey) results.mask = { key: maskKey, mask: clippedMask(dn, W, H, cfa, oColor.map(chOf), cellW, cellH, found!.cellLevel) };
      results.rebuilt = null; // free the previous one first
      results.rebuilt = { key: planeKey!, ...rebuildHighlights(data, results.mask.mask, W, H, neutral, found!.clipAt) };
      ({ plane, pixels } = results.rebuilt);
    }
    if (matrix) {
      const m = matrix;
      for (let i = 0; i < data.length; i += 4) {
        const r = data[i], g = data[i + 1], b = data[i + 2];
        data[i] = m[0] * r + m[1] * g + m[2] * b;
        data[i + 1] = m[3] * r + m[4] * g + m[5] * b;
        data[i + 2] = m[6] * r + m[7] * g + m[8] * b;
      }
    }
  }

  let histMs = 0;
  if (!measured) {
    const t0 = performance.now(), rgb = photositeHistograms();
    if (plane) {
      measured = buildDrawnHistograms(data, W * H, lumaWeights, plane, matrix, rgb);
      if (highlights === 'white') measured.max = 0;
      // The recorded values were counted too.
      results.measured.set(measuredKey(null), { histograms: { ...measured.histograms, ...measured.recorded }, max: 0 });
    } else measured = { histograms: buildHistograms(data, W * H, lumaWeights, rgb), max: 0 };
    histMs = performance.now() - t0;
  }
  // Used just now, so the last to go.
  results.measured.delete(measuredKey(planeKey));
  results.measured.set(measuredKey(planeKey), measured);
  for (const key of results.measured.keys()) {
    if (results.measured.size <= KEEP_MEASURED) break;
    results.measured.delete(key);
  }

  if (have?.data === dataKey) data = new Float32Array(0);
  if (have?.dn === dnKey) dn = new Uint16Array(0);
  if (planeKey !== null && have?.plane === planeKey) plane = new Uint32Array(0);
  const clipped: RawClipped | null = found && {
    cellLevel: found.cellLevel,
    levels: found.levels,
    photosites: found.photosites,
    of: W * H * n,
    plane,
    matrix,
    pixels,
    limit: found.limit,
    max: measured.max,
    pending,
  };
  const transfer: Transferable[] = [data.buffer, dn.buffer];
  if (plane && plane !== results.rebuilt?.plane) transfer.push(plane.buffer);

  const notes = [...u.notes];
  if (asked === 'fit' && mode === '709' && u.modes.includes('fit')) {
    notes.push(
      `Rec.709 from sensor sensitivities isn't available for this file: ${u.camera ? (u.wbApplied ? 'the camera already applied its white balance to the values' : 'its values are no longer those of the sensor, because it has no mosaic') : 'rawtoaces-data has no sensitivities for this camera'}. ` +
        "LibRaw's Rec.709 is shown instead. Your choice is kept for other files.",
    );
  }
  if (isRec709(mode) && cfa) notes.push('The mosaic view shows white-balanced photosites; the camera matrix needs all three channels, so it only applies to the demosaiced view.');
  return {
    width: W,
    height: H,
    data,
    lumaWeights,
    histograms: measured.histograms,
    recorded: measured.recorded,
    histMs,
    transfer,
    raw: {
      mode,
      modes: u.modes.filter((m) => m !== 'fit' || fit),
      kind: u.kind,
      dn,
      channels: u.channels,
      cellW,
      cellH,
      cellColor: oColor,
      cellBlack: oBlack,
      cellScale: oScale,
      cellWhite: oWhite,
      ref,
      clip,
      clipped,
      options: { black: blackId, white: whiteId, crop: area.id, wb: chosen.id, light, keepWb, highlights },
      defaultBlack: defaultBlack(u),
      blacks: u.blacks,
      whites,
      areas: u.areas,
      rawSize: [u.srcW, u.srcH],
      origin: uprightOrigin(u.flip, u.srcW, u.srcH, area),
      dnStats,
      pattern: u.pattern,
      make: u.make,
      model: u.model,
      attributes: u.attributes,
      notes,
      fileIntegers: u.fileIntegers,
      noise: u.noise && {
        sigma: u.noise.sigma,
        used: u.noise.used,
        pixels: u.noise.pixels,
        region: u.noise.region,
        rowSigma: u.noise.rowSigma,
        colSigma: u.noise.colSigma,
      },
      wb: balance,
      wbSource,
      wbs: u.wbs,
      wbOdd: u.wbOdd,
      wbFallback: u.wbAsShot ? null : u.wbSource,
      rgbCam: u.rgbCam,
      fit,
      keys: { data: dataKey, dn: dnKey, plane: planeKey },
      timings: { unpackMs: 0, developMs: 0 },
    },
  };
}

/** The levels in use, per cell: `counts` and the `cell…` lists in sensor orientation, the rest upright. */
interface Levels {
  counts: Uint32Array[];
  cellColor: number[];
  cellBlack: number[];
  cellWhite: number[];
  color: number[];
  black: number[];
  scale: number[];
  white: number[];
}

/** Where the photosites clip, and how many do. Null when none does. */
function findClipped(d: Levels) {
  const chOf = (c: number) => (c === 3 ? 1 : c);
  // Per CFA color, so that the cells of a large pattern (X-Trans) share one level.
  const byColor = [0, 1, 2, 3].map((c) => {
    const cells = d.cellColor.flatMap((k, i) => (k === c ? [i] : []));
    if (!cells.length) return null;
    const all = new Uint32Array(65536);
    for (const i of cells) for (let v = 0; v < all.length; v++) all[v] += d.counts[i][v];
    const level = clipLevel(all, d.cellBlack[cells[0]], d.cellWhite[cells[0]]);
    let n = 0;
    if (level) for (let v = level.dn; v < all.length; v++) n += all[v];
    return level && { ...level, n };
  });
  const photosites = byColor.reduce((n, l) => n + (l?.n ?? 0), 0);
  if (!photosites) return null;
  // Where each channel clips, in displayed units; a channel that doesn't clip here, at its white level.
  const clipAt = [0, 1, 2].map((k) =>
    Math.min(...d.color.flatMap((c, i) => (chOf(c) === k ? [((byColor[c]?.dn ?? d.white[i]) - d.black[i]) * d.scale[i]] : []))));
  const lower = (a: typeof byColor[number], b: typeof byColor[number]) => (a && b ? (a.dn <= b.dn ? a : b) : a ?? b);
  return {
    cellLevel: d.color.map((c) => byColor[c]?.dn ?? 65536),
    levels: [byColor[0], lower(byColor[1], byColor[3]), byColor[2]].map((l) => l && { dn: l.dn, pile: l.pile }),
    photosites,
    clipAt,
    limit: Math.min(...clipAt),
  };
}

/** Which channels are clipped, per pixel, in the order of `data`. */
function clippedMask(dn: Uint16Array, W: number, H: number, cfa: boolean, site: number[], cellW: number, cellH: number, level: number[]): Uint8Array {
  if (cfa) return clippedChannels(dn, W, H, site, cellW, cellH, level)!;
  const mask = new Uint8Array(W * H);
  for (let y = 0, i = 0; y < H; y++) {
    for (let x = 0, p = (H - 1 - y) * W; x < W; x++, p++, i += 3) {
      mask[p] = (dn[i] >= level[0] ? 1 : 0) | (dn[i + 1] >= level[1] ? 2 : 0) | (dn[i + 2] >= level[2] ? 4 : 0);
    }
  }
  return mask;
}
