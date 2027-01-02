import type { HighlightId } from './highlights';

/** Channels we build histograms for. L is luminance computed from RGB. */
export type ChannelKey = 'R' | 'G' | 'B' | 'L';
export const CHANNEL_KEYS: ChannelKey[] = ['L', 'R', 'G', 'B'];

export interface ChannelStats {
  /** Exactly zero (+0 or -0). */
  zero: number;
  /** Finite negative values. */
  neg: number;
  nan: number;
  inf: number;
  /** Finite positive values (these are the ones that land in log2 bins). */
  pos: number;
  /** Smallest finite positive value, or 0 if none. */
  minPos: number;
  /** Largest finite positive value, or 0 if none. */
  maxPos: number;
  /** Most negative finite value, or 0 if none. */
  minNeg: number;
  /** The negative value closest to 0, or 0 if none. */
  maxNeg: number;
}

export interface ChannelHistogram {
  /** Counts of positive finite values in log2 bins (see histogram.ts for layout). */
  bins: Uint32Array;
  /** Counts of negative finite values by magnitude, in the same bins; absent when there are none (and for exact data). */
  negBins?: Uint32Array;
  stats: ChannelStats;
  /**
   * Exact distribution, for data that only takes a few distinct values (RAW photosites). When
   * present, counts come from here, not from the log2 bins.
   */
  exact?: ExactDistribution;
}

/** Every distinct finite value (zero and negatives included) of a channel, in ascending order. */
export interface ExactDistribution {
  values: Float64Array;
  /** Cumulative counts, length n + 1: values[i] occurs cum[i + 1] − cum[i] times. */
  cum: Float64Array;
  /** Each value's bar, [lo, hi): one raw integer step around it, never overlapping a neighbor. */
  lo: Float64Array;
  hi: Float64Array;
  /**
   * The raw integers each value comes from: usually one, more where photosites of the same color
   * have different black levels (G and G2 on many Canons).
   */
  sources?: DnSource[][];
}

/** A raw integer and the CFA color it was read from (R, G, B or G2). */
export interface DnSource {
  cell: string;
  dn: number;
}

export interface ExrChannel {
  name: string;
  /** 0 = uint, 1 = half, 2 = float */
  pixelType: number;
  xSampling: number;
  ySampling: number;
}

export interface ExrAttribute {
  name: string;
  type: string;
  /** Human readable value. */
  display: string;
}

/** A set of channels viewed together, e.g. "diffuse.R/G/B" or a single "depth.Z". */
export interface ExrLayer {
  id: string;
  label: string;
  /** Source channel name → name the decoder understands (R, G, B, A, Y, RY, BY). */
  map: Record<string, string>;
  /** A single channel, shown as gray. */
  single?: boolean;
  /** What the channels hold when it isn't light, guessed from their names ("depth", "normals"…). */
  data?: string;
}

export interface ExrPart {
  index: number;
  name?: string;
  type?: string;
  compression: string;
  channels: ExrChannel[];
  dataWindow: [number, number, number, number];
  displayWindow: [number, number, number, number];
  tiled: boolean;
  /** Tile size and level mode (0 one level, 1 mipmap, 2 ripmap) for tiled parts. */
  tiles?: { x: number; y: number; mode: number };
  deep: boolean;
  /** [rx, ry, gx, gy, bx, by, wx, wy] */
  chromaticities?: number[];
  /** Width ÷ height of a pixel, when it isn't 1. */
  pixelAspect?: number;
  attributes: ExrAttribute[];
  layers: ExrLayer[];
}

export interface DecodedImage {
  name: string;
  byteSize: number;
  width: number;
  height: number;
  /** RGBA float32, rows stored bottom-up (row 0 is the bottom of the image). */
  data: Float32Array;
  hasAlpha: boolean;
  /** True when the source only had a Y channel (R=G=B=Y). */
  luminanceOnly: boolean;
  /** EXR: the source channel's name when the layer is a single channel (shown as gray). */
  single: string | null;
  /** EXR: what the layer holds when it isn't light (depth, normals…), from its channel names. */
  dataKind: string | null;
  part: number;
  /** Id of the decoded layer within the part. */
  layer: string;
  parts: ExrPart[];
  /** Weights for computing luminance from RGB, derived from chromaticities. */
  lumaWeights: [number, number, number];
  /**
   * EXR: file RGB → linear Rec.709 (row-major 3×3), from which the screen's RGB follows; from the file's
   * chromaticities; null when the file is already Rec.709 or has none, and for RAW files.
   */
  displayMatrix: number[] | null;
  /** Of the values drawn. With rebuilt or white highlights that includes them, except in RAW photosite counts. */
  histograms: Record<ChannelKey, ChannelHistogram>;
  /** RAW: the same of the recorded values, for the channels where rebuilt or white highlights make a difference. */
  recorded?: Partial<Record<ChannelKey, ChannelHistogram>>;
  /** EXR: blocks that couldn't be read (cut off or damaged file); their pixels are NaN in `data`. */
  missing?: { blocks: number; of: number; pixels: number } | null;
  /** EXR: how many UINT values were rounded, being too large for float32 to hold exactly. */
  rounded?: number;
  timings: { decodeMs: number; histMs: number };
  /** Present for camera RAW files. `data` then holds the demosaiced, normalized image. */
  raw?: RawImage;
}

/** How a RAW file's sensor values are turned into RGB. */
export type RawModeId = 'cam' | 'wb' | '709' | 'fit';
export const RAW_MODES: { id: RawModeId; label: string; short: string; note: string }[] = [
  { id: 'cam', label: 'Camera RGB (no WB)', short: 'Camera', note: 'As recorded: no white balance, no matrix' },
  { id: 'wb', label: 'Camera RGB × as-shot WB', short: 'Camera × WB', note: 'White balance as gains, no matrix' },
  { id: '709', label: 'Linear Rec.709 primaries (WB + rgb_cam)', short: 'Rec.709', note: "White balance, then LibRaw's camera matrix" },
  { id: 'fit', label: 'Rec.709 from sensor sensitivities', short: 'Rec.709 (fitted)', note: 'White balance, then a matrix calculated for this camera and the light' },
];
/** Whether a mode's values are linear Rec.709, each a mix of all three camera channels. */
export const isRec709 = (mode: RawModeId | undefined) => mode === '709' || mode === 'fit';

/** The lights that mode 'fit' has matrices for (the keys in camera-fits.json). */
export type LightId = 'D50' | 'D55' | 'D65' | 'D75' | 'A' | 'ISO7589';
export type LightChoice = 'auto' | LightId;
export const LIGHTS: { id: LightId; label: string; short: string; note: string }[] = [
  { id: 'D50', label: 'D50', short: 'D50', note: 'CIE daylight, 5000 K: warm' },
  { id: 'D55', label: 'D55', short: 'D55', note: 'CIE daylight, 5500 K: sun and sky' },
  { id: 'D65', label: 'D65', short: 'D65', note: 'CIE daylight, 6500 K: average daylight' },
  { id: 'D75', label: 'D75', short: 'D75', note: 'CIE daylight, 7500 K: bluish, as in the shade' },
  { id: 'A', label: '2856 K (illuminant A)', short: '2856 K', note: 'CIE standard illuminant for household tungsten bulbs' },
  { id: 'ISO7589', label: 'ISO 7589 studio tungsten', short: 'ISO 7589', note: 'Tungsten studio lamps, less orange than illuminant A' },
];

/**
 * Where the white balance of the modes 'wb' and '709' comes from: the file's own, the camera's auto
 * estimate or one of its presets, all stored in the file, or LibRaw's gains. 'unity' is 1, 1, 1, for
 * files that LibRaw has no gains for.
 */
export type WbId = 'shot' | 'auto' | 'daylight' | 'cloudy' | 'shade' | 'tungsten' | 'fluorescent' | 'flash' | 'libraw' | 'unity';
export interface WbCandidate {
  id: WbId;
  label: string;
  /** Where the gains come from, as in "White balance is …". */
  source: string;
  /** R, G, B, normalized to G. */
  gains: [number, number, number];
}

/** Where the black level used for normalization comes from. */
export type BlackSource = 'libraw' | 'maker' | 'masked';
/** Where the white level used for normalization comes from. */
export type WhiteSource = 'libraw' | 'linear' | 'normal' | 'data';
/** Which area of the sensor readout is shown. */
export type CropId = 'maker' | 'active' | 'libraw' | 'full';

export interface RawOptions {
  black: BlackSource;
  white: WhiteSource;
  crop: CropId;
  /** The white balance of the modes 'wb' and '709'. Mode 'fit' has `light` for that. */
  wb: WbId;
  /** How clipped highlights are drawn. Only in the modes with white balance: see RawImage.clipped. */
  highlights: HighlightId;
  /** The light that mode 'fit' takes its matrix for and, when it is picked, its white balance. */
  light: LightChoice;
  /** Mode 'fit': use the as-shot white balance with a picked light too, as Auto always does. */
  keepWb: boolean;
}

/** What mode 'fit' uses: a matrix calculated from published sensitivities of the camera model. */
export interface RawFit {
  /** The light in use: the picked one, or the one Auto came to. */
  light: LightId;
  /**
   * Auto's guess: the light whose predicted white balance is nearest the as-shot one, and how far
   * off it is, in stops of R and B. Without a guess it is D65, and `why` says what is missing.
   */
  auto: { light: LightId; stops: [number, number] | null; why: null | 'no as-shot balance' | 'unusual balance' | 'lost ratios' };
  /** White-balanced camera RGB → linear Rec.709, row-major 3×3. */
  matrix: number[];
  /** R and B gains the sensitivities predict for the light, relative to G; null when they can't tell. */
  wb: [number, number] | null;
  /** The file's own R and B gains, relative to G, or null when it has none. */
  asShot: [number, number] | null;
  /** Which white balance the matrix is applied to: the light's (`wb`), or the one the other modes use. */
  balance: 'light' | 'file';
  /** Predicted CIEDE2000 on held-out patches, and how many patches there are. */
  mean: number;
  p95: number;
  patches: number;
  /** The camera whose sensitivities these are, and, if the file names another, how the two relate. */
  camera: string;
  alias: string | null;
  /** From the header of the sensitivity file. */
  creator: string;
  laboratory: string | null;
  date: string;
}

/** A rectangle on the full sensor readout, in unrotated raw coordinates. */
export interface RawArea {
  id: CropId;
  label: string;
  /** Where the numbers come from, e.g. "Canon makernote". */
  source: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** One candidate level (black or white), per CFA color R, G, B, G2 (null when it doesn't apply). */
export interface LevelCandidate<Id extends string> {
  id: Id;
  label: string;
  /** Where the numbers come from, shown on hover. */
  source: string;
  values: (number | null)[];
  /** Extra per-color text, e.g. how many photosites sit at the data maximum. */
  detail?: string[];
}

export interface RawClipped {
  /** The DN from which photosites count as clipped, per CFA cell (or channel), as in `cellColor`. */
  cellLevel: number[];
  /** The same per R, G, B (the lower of two greens), null for a color with none, and how it was found. */
  levels: ({ dn: number; pile: boolean } | null)[];
  /** How many photosites are clipped, of `of`. */
  photosites: number;
  of: number;
  /**
   * What to draw instead of the recorded values: packed camera RGB × WB (see highlights.ts) in the order
   * of `data`, 0 where nothing changes. `matrix` then takes it to Rec.709 in the modes that have one.
   * Null for 'recorded'.
   */
  plane: Uint32Array<ArrayBuffer> | null;
  matrix: number[] | null;
  /** For 'rebuilt': pixels with one, two and three clipped channels. */
  pixels: [number, number, number] | null;
  /** Where the first channel clips, in displayed units: white, for 'white'. */
  limit: number;
  /** The largest value drawn from `plane`, in any channel. */
  max: number;
  /** The highlights are still to be rebuilt: another image follows, and until then they are as recorded. */
  pending: boolean;
}

/**
 * What the large arrays of a developed RAW image were made from. Equal keys mean equal arrays, so what
 * the page already has isn't made, sent or uploaded again.
 */
export interface RawKeys {
  /** DecodedImage.data. */
  data: string;
  /** RawImage.dn. */
  dn: string;
  /** RawClipped.plane, null when there is none. */
  plane: string | null;
}

export interface RawImage {
  mode: RawModeId;
  /** The modes this file can be shown in. */
  modes: RawModeId[];
  /**
   * 'cfa': mosaic sensor data, one value per photosite.
   * 'linear': already demosaiced in the file (linear DNG, sRAW) or by LibRaw (unusual layouts).
   */
  kind: 'cfa' | 'linear';
  /** Raw integer values of the shown area (see options.crop), rows top-down; 1 value per pixel for 'cfa', 3 for 'linear'. */
  dn: Uint16Array;
  channels: 1 | 3;
  /**
   * The CFA pattern as a repeating cell of `cellW` × `cellH` photosites, anchored at the top-left
   * pixel of the shown area. Per cell: color (0 R, 1 G, 2 B, 3 second G), black level, and the factor that
   * turns (DN − black) into the displayed value (normalization and, in WB modes, white balance).
   * For 'linear' there is one cell per channel.
   */
  cellW: number;
  cellH: number;
  cellColor: number[];
  cellBlack: number[];
  cellScale: number[];
  /** White level per cell, in DN (the level in use). */
  cellWhite: number[];
  /**
   * The one scale all photosites share: value = (DN − cell black) × WB ÷ range, where range is
   * white − black of the green photosite (`name`: G or G2) with the smallest one, so 1.0 is where
   * green clips.
   */
  ref: { black: number; white: number; range: number; name: string };
  /**
   * Where each channel R, G, B clips, in displayed units (before the camera matrix): the lowest
   * (white − black) × scale among its photosites, with that photosite's levels in DN.
   */
  clip: ({ value: number; white: number; black: number } | null)[];
  /**
   * The photosites at the sensor's limit, and what is drawn in their place. Null when there are none,
   * in mode 'cam', where a clipped white looks white as it is, and for LibRaw's own output.
   */
  clipped: RawClipped | null;
  /** The levels and area actually used. */
  options: RawOptions;
  /** The black used when none is picked: the masked-border mean when within 1 DN of LibRaw's, else LibRaw's. */
  defaultBlack: BlackSource;
  /** All black and white levels the file, LibRaw and the masked border offer, per CFA color. */
  blacks: LevelCandidate<BlackSource>[];
  whites: LevelCandidate<WhiteSource>[];
  /** Sensor areas that can be shown, and the full readout size. */
  areas: RawArea[];
  rawSize: [number, number];
  /** Top-left of the shown area on the full readout, both upright: the same photosite in every area. */
  origin: [number, number];
  /** Raw integer statistics of the shown area per CFA color R, G (both), B. */
  dnStats: { max: number; atMax: number; min: number; atOrBelowBlack: number; count: number }[];
  /** False when `dn` holds LibRaw's output integers (sRAW, LibRaw-demosaiced layouts), not the file's. */
  fileIntegers: boolean;
  /** Short pattern name, e.g. "RGGB", "X-Trans". */
  pattern: string;
  make: string;
  model: string;
  /** EXIF-like metadata for the info panel. */
  attributes: ExrAttribute[];
  notes: string[];
  /**
   * Noise of the sensor's masked (optical black) border, when the file includes one, in DN:
   * σ after 5σ clipping (read noise plus quantization, pattern noise and dark current), and row
   * and column offset noise (null when the border is too small to tell).
   */
  noise: { sigma: number; used: number; pixels: number; region: string; rowSigma: number | null; colSigma: number | null } | null;
  /** White balance multipliers R, G, B (normalized to G) and their source. */
  wb: [number, number, number];
  wbSource: string;
  /** The white balances to choose from, the default first. Only one where no other can be applied. */
  wbs: WbCandidate[];
  /**
   * Set when the as-shot gains suit no common light: how far R and B are from LibRaw's daylight
   * gains, in stops and on average. Below 0 the picture turns green, above 0 magenta.
   */
  wbOdd: number | null;
  /** Source used in place of missing as-shot gains, even when a picked light overrides it. */
  wbFallback: string | null;
  /** Camera → Rec.709 matrix from LibRaw. */
  rgbCam: number[];
  /** For mode 'fit'; null when the camera isn't covered or the file has no mosaic, so the mode isn't offered. */
  fit: RawFit | null;
  keys: RawKeys;
  /** LibRaw unpack (0 when reused from the previous decode) and our own processing. */
  timings: { unpackMs: number; developMs: number };
}

export type WorkerRequest = {
  type: 'decode';
  id: number;
  /** First request for this file. Only re-developing the same file reuses its ID. */
  fileId: number;
  maxTextureSize: number;
  /** The file. Null to develop a RAW file again: the worker asks for it if it no longer has it unpacked. */
  buffer: ArrayBuffer | null;
  name: string;
  part: number;
  layer?: string;
  rawOptions?: Partial<RawOptions>;
  /** RAW: the arrays of this file that the page has. Those come back empty (length 0) if they stay the same. */
  have?: RawKeys;
  /** RAW: if highlights have to be rebuilt, send the image without them first. */
  preview?: boolean;
};

/** Sent once an image that isn't RAW is on screen: the unpacked sensor data won't be asked for again. */
export type ReleaseRaw = { type: 'releaseRaw' };

export type WorkerResponse =
  | { type: 'result'; id: number; image: DecodedImage }
  | { type: 'needFile'; id: number }
  | { type: 'error'; id: number; message: string };
