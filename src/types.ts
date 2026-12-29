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
  histograms: Record<ChannelKey, ChannelHistogram>;
  /** EXR: blocks that couldn't be read (cut off or damaged file); their pixels are NaN in `data`. */
  missing?: { blocks: number; of: number; pixels: number } | null;
  /** EXR: how many UINT values were rounded, being too large for float32 to hold exactly. */
  rounded?: number;
  timings: { decodeMs: number; histMs: number };
  /** Present for camera RAW files. `data` then holds the demosaiced, normalized image. */
  raw?: RawImage;
}

/** How a RAW file's sensor values are turned into RGB. */
export type RawModeId = 'cam' | 'wb' | '709';
export const RAW_MODES: { id: RawModeId; label: string; short: string; note: string }[] = [
  { id: 'cam', label: 'Camera RGB (no WB)', short: 'Camera', note: 'As recorded: no white balance, no matrix' },
  { id: 'wb', label: 'Camera RGB × as-shot WB', short: 'Camera × WB', note: 'White balance as gains, no matrix' },
  { id: '709', label: 'Linear Rec.709 primaries (WB + rgb_cam)', short: 'Rec.709', note: "White balance, then LibRaw's camera matrix" },
];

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

export interface RawImage {
  mode: RawModeId;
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
   * Where each channel R, G, B clips, in displayed units (before rgb_cam): the lowest
   * (white − black) × scale among its photosites, with that photosite's levels in DN.
   */
  clip: ({ value: number; white: number; black: number } | null)[];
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
  /** White balance multipliers R, G, B (normalized to G) and the camera → Rec.709 matrix, from LibRaw. */
  wb: [number, number, number];
  wbSource: string;
  rgbCam: number[];
  /** LibRaw unpack (0 when reused from the previous decode) and our own processing. */
  timings: { unpackMs: number; developMs: number };
}

export type WorkerRequest = {
  type: 'decode';
  id: number;
  /** First request for this file. Only re-developing the same file reuses its ID. */
  fileId: number;
  maxTextureSize: number;
  buffer: ArrayBuffer;
  name: string;
  part: number;
  layer?: string;
  rawOptions?: Partial<RawOptions>;
};

/** Sent once an image that isn't RAW is on screen: the unpacked sensor data won't be asked for again. */
export type ReleaseRaw = { type: 'releaseRaw' };

export type WorkerResponse =
  | { type: 'result'; id: number; image: DecodedImage }
  | { type: 'error'; id: number; message: string };
