/** Compact display of a linear float value. */
export function fmtValue(v: number): string {
  if (Number.isNaN(v)) return 'NaN';
  if (!Number.isFinite(v)) return v > 0 ? '+Inf' : '-Inf';
  if (v === 0) return '0';
  const a = Math.abs(v);
  if (a >= 1e-3 && a < 1e5) return Number(v.toPrecision(4)).toString();
  return v.toExponential(2).replace('e+', 'e');
}

/**
 * Readout toggle. Internally everything is plain log2(value) either way.
 *  - true:  levels are shown as stops relative to 0.18 middle grey (0 is 0.18, +1 is 0.36).
 *  - false: levels are shown as linear values; stops only appear as the width of a span.
 */
export const SHOW_STOPS = false;

/** Scene-linear middle grey. */
export const MID_GREY = 0.18;
export const GREY_LOG2 = Math.log2(MID_GREY);
/**
 * RAW readout: while a camera RAW file is shown in a camera-RGB mode, linear values are read out
 * as the green raw integer they stand for, DN = black + value × range (value 1.0 is the green
 * white level). In Rec.709 mode the values mix all three channels, so no DN is shown.
 */
let rawScale: { black: number; range: number } | null = null;

/**
 * log2 where the whole-power-of-two grid starts: axis ticks, false-color bands and window
 * snapping. Middle grey with stops shown, 1.0 without (so ticks read 0.5, 1, 2, …), and for RAW
 * files 1 DN above black (so ticks read black + 1, 2, 4, … DN).
 */
let gridOriginLog2 = SHOW_STOPS ? GREY_LOG2 : 0;
export const gridOrigin = () => gridOriginLog2;

/** While a camera RAW file is shown: the reference green (G or G2) its scale is based on. */
let rawRef: string | null = null;

/**
 * Switches readouts for a RAW file: as green DN when `dn` is true (the values are camera green
 * photosites, or levels on their scale), else as plain values on the green-white scale. Null
 * switches back to plain values for other files.
 */
export function setRawReadout(scale: { black: number; range: number; name: string } | null, dn = true) {
  rawRef = scale ? scale.name : null;
  rawScale = scale && dn ? scale : null;
  gridOriginLog2 = SHOW_STOPS ? GREY_LOG2 : rawScale ? -Math.log2(rawScale.range) : 0;
}
/** The green DN scale while levels read out as DN, else null. */
export const rawReadout = () => rawScale;
/** The reference green's name while a RAW file is shown, else null. */
export const rawRefName = () => rawRef;

/** Rounds a log2 level down/up to the grid, in steps of 1/perStop. */
export const gridFloor = (log2v: number, perStop = 1) => gridOriginLog2 + Math.floor((log2v - gridOriginLog2) * perStop) / perStop;
export const gridCeil = (log2v: number, perStop = 1) => gridOriginLog2 + Math.ceil((log2v - gridOriginLog2) * perStop) / perStop;

/** A raw integer; values that fall between integers (interpolated, white balanced) keep a decimal. */
export function fmtDn(dn: number): string {
  if (!Number.isFinite(dn)) return fmtValue(dn);
  const r = Math.round(dn);
  if (Math.abs(dn - r) < 0.05) return String(r);
  return Math.abs(dn) >= 10 ? dn.toFixed(1) : Number(dn.toPrecision(3)).toString();
}

/** A linear value as the user sees it: the value itself, or its raw integer for RAW files. */
export function fmtLinear(v: number): string {
  return rawScale && Number.isFinite(v) ? fmtDn(rawScale.black + v * rawScale.range) : fmtValue(v);
}
/** log2(value) → stops relative to middle grey. */
export const toStops = (log2v: number) => log2v - GREY_LOG2;
/** Stops relative to middle grey → log2(value). */
export const fromStops = (stops: number) => stops + GREY_LOG2;

/** Signed number with a fixed number of decimals, using a real minus sign. */
function fmtSigned(x: number, decimals: number): string {
  const s = Math.abs(x) < 0.5 * 10 ** -decimals ? (0).toFixed(decimals) : x.toFixed(decimals);
  if (s.startsWith('-')) return '−' + s.slice(1);
  return (x > 0 && parseFloat(s) !== 0 ? '+' : '') + s;
}

/** Formats log2(value) as signed stops relative to middle grey. */
export function fmtStops(log2v: number, decimals = 2): string {
  return fmtSigned(toStops(log2v), decimals);
}

/** A level given as log2(value), shown per SHOW_STOPS: "+1.25 stops" or "0.428". */
export function fmtLevel(log2v: number, decimals = 2): string {
  return SHOW_STOPS ? `${fmtStops(log2v, decimals)} stops` : fmtLinear(2 ** log2v);
}

/**
 * A log2 range per SHOW_STOPS: "−4.00 … +4.00 (8.00 stops)" or "0.0113 … 2.88". loValue: a low
 * at or below 0 (linear mode), which has no log2 and is shown as a value.
 */
export function fmtRange(lo: number, hi: number, loValue: number | null = null): string {
  if (loValue !== null) return `${fmtLinear(loValue)} … ${SHOW_STOPS ? fmtStops(hi) : fmtLinear(2 ** hi)}`;
  return SHOW_STOPS
    ? `${fmtStops(lo)} … ${fmtStops(hi)}  (${(hi - lo).toFixed(2)} stops)`
    : `${fmtLinear(2 ** lo)} … ${fmtLinear(2 ** hi)}`;
}

/** Window input text for a log2 level, and back (NaN when the text is not usable). */
export const levelToInput = (log2v: number) =>
  SHOW_STOPS ? toStops(log2v).toFixed(2) : rawScale ? fmtDn(rawScale.black + 2 ** log2v * rawScale.range) : String(Number((2 ** log2v).toPrecision(4)));
export function inputToLevel(x: number): number {
  if (SHOW_STOPS) return fromStops(x);
  const v = rawScale ? (x - rawScale.black) / rawScale.range : x;
  return v > 0 ? Math.log2(v) : NaN;
}
/** Window input text for a value that may be 0 or negative (stops can't show those), and back. */
export const valueToInput = (v: number) =>
  v > 0 ? levelToInput(Math.log2(v)) : SHOW_STOPS ? '-Infinity' : rawScale ? fmtDn(rawScale.black + v * rawScale.range) : String(Number(v.toPrecision(4)));
export const inputToValue = (x: number) => (SHOW_STOPS ? 2 ** fromStops(x) : rawScale ? (x - rawScale.black) / rawScale.range : x);

export function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}
