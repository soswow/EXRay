import { colormapLut } from './colormaps';
import { CLIP_COLORS, clampWindow, evToDisplay, MIN_WINDOW, valueToDisplay, windowLow, type DisplayParams } from './display';
import { barAfter, BINS_PER_STOP, cumAt, cumulative, EV_END, EV_ORIGIN, evToBin, exactBelow, percentileEv, spreadBelow } from './histogram';
import { escapeHtml, fmtDn, fmtLevel, fmtLinear, fmtRange, fmtStops, fmtValue, gridOrigin, rawReadout, rawRefName, SHOW_STOPS } from './format';
import type { ChannelHistogram, ChannelKey, ChannelStats, DecodedImage, ExactDistribution } from './types';

export type YScale = 'linear' | 'sqrt' | 'log';
/**
 * X axis: log2 of the value (equal width per stop), the value itself (equal width per DN for
 * RAW), or its signed square root (shot noise looks about equally wide everywhere).
 */
export type XScale = 'log' | 'linear' | 'sqrt';

interface Callbacks {
  /** The user changed the display window. loValue: a low at or below 0 (linear mode), else null. */
  onWindow(lo: number, hi: number, loValue: number | null): void;
  /**
   * Hovered EV range (for highlighting pixels), or null. `sites`: for exact (RAW photosite)
   * channels, the range per photosite color R, G, B, each its own channel's hovered step.
   */
  onHover(range: [number, number] | null, sites?: [number, number][]): void;
}

const LANE = 20; // window bar at the top of the main histogram, CSS px
const AXIS = 32; // tick labels at the bottom
const EDGE_GRAB = 6;
const MIN_SPAN = 1 / 8;
const MAX_SPAN = EV_END - EV_ORIGIN;

const CHANNEL_STYLE: Record<ChannelKey, { stroke: string; fill: string }> = {
  L: { stroke: 'rgba(235,235,235,0.9)', fill: 'rgba(235,235,235,0.22)' },
  R: { stroke: 'rgba(255,90,90,0.95)', fill: 'rgba(255,90,90,0.2)' },
  G: { stroke: 'rgba(90,230,110,0.95)', fill: 'rgba(90,230,110,0.2)' },
  B: { stroke: 'rgba(100,150,255,0.95)', fill: 'rgba(100,150,255,0.2)' },
};

/** A labeled vertical line on the histogram, e.g. a RAW white level or noise floor. */
export interface HistMarker {
  /** log2 of the value. */
  ev: number;
  label: string;
  color: string;
  /** Longer explanation for the tooltip. */
  title?: string;
}

/**
 * The hovered exact values (RAW photosites): per channel, the index of the value whose step is
 * under the cursor, and the union of those steps.
 */
interface HoverSteps {
  bars: Partial<Record<ChannelKey, number>>;
  lo: number;
  hi: number;
}

type Drag =
  | { kind: 'pan'; startX: number; v0: number; v1: number }
  | { kind: 'lo' | 'hi' }
  | { kind: 'move'; startU: number; loU: number; hiU: number }
  | { kind: 'select'; anchor: number; anchorU: number }
  | { kind: 'ov-pan'; startX: number; v0: number; v1: number }
  | { kind: 'ov-lo' | 'ov-hi' };

/**
 * The interactive histogram: an x-axis that pans and zooms like a timeline, an overview strip of
 * the whole data range, and a draggable display window.
 *
 * The view (v0, v1), extent and focus are in axis units u = toU(value), which depend on xScale.
 * The display window, markers and pixel hover stay in log2 of the value ("ev"), as the renderer
 * uses them; uOfEv / evOfU convert.
 */
export class HistogramView {
  private cum: Partial<Record<ChannelKey, Float64Array>> = {};
  /** Prefix sums of the negative bins (by magnitude), where a binned channel has negatives. */
  private negCum: Partial<Record<ChannelKey, Float64Array>> = {};
  /** Exact distributions (RAW photosites), used instead of the log2 bins when present. */
  private exact: Partial<Record<ChannelKey, ExactDistribution>> = {};
  /** Exact channels read from more than one photosite color (G and G2): the tooltip names it. */
  private mixedCells: Partial<Record<ChannelKey, boolean>> = {};
  private stats: Partial<Record<ChannelKey, ChannelStats>> = {};
  private total = 0;
  /** Values per channel; RAW photosite channels have fewer values than pixels. */
  private totals: Partial<Record<ChannelKey, number>> = {};
  markers: HistMarker[] = [];
  private extent: [number, number] = [-10, 10];

  /** Visible EV range of the main histogram. */
  v0 = -10;
  v1 = 10;
  yScale: YScale = 'sqrt';
  xScale: XScale = 'log';
  channels = new Set<ChannelKey>(['L']);
  /** Label for the count of values below 0 ("below black" for camera RGB). */
  negLabel = 'neg';
  /** Name of the L curve: Y, or a single channel's own name ("Z"). */
  lName = 'Y';
  /** Data layers with three channels have no luminance: the L curve is left out. */
  lHidden = false;

  /** The curves this image has. */
  availableKeys(): ChannelKey[] {
    return (['L', 'R', 'G', 'B'] as ChannelKey[]).filter((k) => !(k === 'L' && this.lHidden));
  }
  /** The curves to draw: the chosen ones the image has, or all it has when none of those. */
  shownKeys(): ChannelKey[] {
    const have = this.availableKeys();
    const keys = have.filter((k) => this.channels.has(k));
    return keys.length ? keys : have;
  }
  display!: DisplayParams;

  private probe: Partial<Record<ChannelKey, number>> | null = null;
  private hoverX: number | null = null;
  private steps: HoverSteps | null = null;
  private drag: Drag | null = null;
  private frame = 0;

  constructor(
    private main: HTMLCanvasElement,
    private overview: HTMLCanvasElement,
    private tooltip: HTMLElement,
    private cb: Callbacks,
  ) {
    this.bindMain();
    this.bindOverview();
    new ResizeObserver(() => this.redraw()).observe(main);
    new ResizeObserver(() => this.redraw()).observe(overview);
  }

  /**
   * `l` replaces the image's L histogram, which the focus, the overview strip and the special
   * counts follow: for data with three channels, the R, G and B values pooled.
   */
  setImage(img: DecodedImage, l?: ChannelHistogram) {
    this.tooltip.hidden = true; // its readout belonged to the previous image
    this.total = img.width * img.height;
    let lo = Infinity, hi = -Infinity;
    for (const k of ['L', 'R', 'G', 'B'] as ChannelKey[]) {
      const h = k === 'L' && l ? l : img.histograms[k];
      this.cum[k] = cumulative(h.bins);
      this.negCum[k] = h.negBins && cumulative(h.negBins);
      this.exact[k] = h.exact;
      this.mixedCells[k] = new Set(h.exact?.sources?.flat().map((d) => d.cell)).size > 1;
      this.stats[k] = h.stats;
      const t = h.stats.pos + h.stats.zero + h.stats.neg + h.stats.nan + h.stats.inf;
      this.totals[k] = t || this.total;
      if (h.stats.pos) {
        lo = Math.min(lo, Math.log2(h.stats.minPos));
        hi = Math.max(hi, Math.log2(h.stats.maxPos));
      }
    }
    this.range = Number.isFinite(lo) ? [lo, hi] : null;
    let floor = Infinity;
    for (const k of ['L', 'R', 'G', 'B'] as ChannelKey[]) {
      const st = this.stats[k], ex = this.exact[k];
      if (st?.neg) floor = Math.min(floor, st.minNeg);
      else if (st?.zero) floor = Math.min(floor, 0);
      if (ex?.values.length && ex.values[0] <= 0) floor = Math.min(floor, ex.values[0]);
    }
    this.floor = Number.isFinite(floor) ? floor : null;
    this.computeExtent();
    this.fitView();
  }

  /** Switches the x axis and shows the data's focus range in the new units. */
  setXScale(x: XScale) {
    if (x === this.xScale) return;
    this.xScale = x;
    if (!this.cum.L) return;
    this.computeExtent();
    this.tooltip.hidden = true;
  }

  /** Overview extent and default view, in axis units. */
  private computeExtent() {
    const statsL = this.stats.L!;
    const cumL = this.cum.L!;
    if (this.xScale === 'log') {
      let [lo, hi] = this.range ?? [-10, 10];
      // Pad and keep a minimum span so tiny ranges are still readable.
      lo = Math.floor(lo) - 1;
      hi = Math.ceil(hi) + 1;
      if (hi - lo < 8) {
        const c = (lo + hi) / 2;
        lo = c - 4;
        hi = c + 4;
      }
      this.extent = [Math.max(EV_ORIGIN, lo), Math.min(EV_END, hi)];
      // The default view focuses on where the data is (ignoring a few far outliers such as
      // denormals); the overview strip always shows the full extent.
      if (statsL.pos) {
        let f0 = Math.floor(percentileEv(cumL, 0.005)) - 3;
        let f1 = Math.ceil(percentileEv(cumL, 0.9995)) + 2;
        f0 = Math.min(f0, Math.log2(statsL.maxPos) - 8);
        f1 = Math.max(f1, Math.log2(statsL.maxPos) + 1);
        this.focus = [Math.max(this.extent[0], f0), Math.min(this.extent[1], f1)];
      } else {
        this.focus = this.extent;
      }
    } else {
      // From the lowest value in any channel (RAW: below black; Rec.709: channels outside its
      // gamut) or 0, to the largest. Binned data can't place its negatives on the curve, but the
      // window low can still be set among them.
      let lo = Math.min(0, this.floor ?? 0), hi = 0;
      for (const k of ['L', 'R', 'G', 'B'] as ChannelKey[]) hi = Math.max(hi, this.stats[k]!.maxPos);
      // Reference markers (e.g. the RAW white level) stay reachable even above the data.
      for (const m of this.markers) hi = Math.max(hi, 2 ** m.ev);
      if (!(hi > lo)) hi = lo + 1;
      const e0 = this.toU(lo), e1 = this.toU(hi), pad = (e1 - e0) * 0.02;
      this.extent = [e0 - pad, e1 + pad];
      // Focus: the bulk of the luminance, and every reference marker (e.g. RAW white levels).
      // Negatives only down to as far below 0 as that reaches above it, so far outliers don't
      // squeeze the view (the overview and Fit still show them).
      let f1 = statsL.pos ? 2 ** percentileEv(cumL, 0.9995) * 1.25 : hi;
      for (const m of this.markers) f1 = Math.max(f1, 2 ** m.ev * 1.03);
      const f0 = this.toU(Math.max(lo, -f1)) - pad;
      this.focus = [Math.max(this.extent[0], f0), Math.min(this.extent[1], this.toU(f1))];
    }
    [this.v0, this.v1] = this.focus;
    this.redraw();
  }

  // ---------- axis units ----------

  /** Value → axis units. */
  private toU(v: number) {
    switch (this.xScale) {
      case 'log': return v > 0 ? Math.log2(v) : -Infinity;
      case 'linear': return v;
      case 'sqrt': return Math.sign(v) * Math.sqrt(Math.abs(v));
    }
  }
  /** Axis units → value. */
  private fromU(u: number) {
    switch (this.xScale) {
      case 'log': return 2 ** u;
      case 'linear': return u;
      case 'sqrt': return Math.sign(u) * u * u;
    }
  }
  private uOfEv(ev: number) {
    return this.xScale === 'log' ? ev : this.toU(2 ** ev);
  }
  /** Axis units → log2 of the value; -Infinity where the value is 0 or negative. */
  private evOfU(u: number) {
    if (this.xScale === 'log') return u;
    const v = this.fromU(u);
    return v > 0 ? Math.log2(v) : -Infinity;
  }
  /** log2 of the value under x, kept finite (for window edits; the window is clamped to the data anyway). */
  private evAtX(x: number) {
    return this.evAtU(this.uAt(x));
  }
  private evAtU(u: number) {
    return Math.max(this.evOfU(u), (this.range?.[0] ?? EV_ORIGIN) - 1);
  }
  /**
   * Whether a window low at axis units u is a value at or below 0, kept as such: linear display
   * mode on a linear or sqrt axis, when the data goes that low (log2 has no such value).
   */
  private lowBelowZero(u: number) {
    return this.xScale !== 'log' && this.display?.mode === 'linear' && this.floor !== null && this.fromU(u) <= 0;
  }
  /** The window low in axis units: a value at or below 0 where one is set, else log2. */
  private loU(p: DisplayParams = this.display) {
    const v = windowLow(p);
    return this.xScale !== 'log' && v <= 0 ? this.toU(v) : this.uOfEv(p.lo);
  }
  /** The current window's low at or below 0, or null. */
  private get loValue() {
    return this.display.mode === 'linear' ? this.display.loValue : null;
  }
  /** Smallest/largest view span and how far the view may go, in axis units. */
  private limits() {
    if (this.xScale === 'log') return { min: MIN_SPAN, max: MAX_SPAN, lo: EV_ORIGIN, hi: EV_END };
    const e = this.extent[1] - this.extent[0];
    return { min: e * 1e-6, max: e * 3, lo: this.extent[0] - e, hi: this.extent[1] + e };
  }

  private focus: [number, number] = [-10, 10];
  /** log2 of the smallest and largest positive value in any channel; the window stays inside it. */
  private range: [number, number] | null = null;
  /** Lowest value at or below 0 in any channel, or null when all are positive. */
  private floor: number | null = null;

  dataRange() {
    return this.range;
  }
  /** How far below 0 a window low may go (linear mode), or null: not at all. */
  dataFloor() {
    return this.floor;
  }

  cumFor(k: ChannelKey) {
    return this.cum[k];
  }

  /** Zoom to the bulk of the data. Calling it again while already there shows everything. */
  fitView() {
    const atFocus = Math.abs(this.v0 - this.focus[0]) < 1e-6 && Math.abs(this.v1 - this.focus[1]) < 1e-6;
    [this.v0, this.v1] = atFocus ? this.extent : this.focus;
    this.redraw();
  }

  setProbe(p: Partial<Record<ChannelKey, number>> | null) {
    this.probe = p;
    this.redraw();
  }

  redraw() {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.drawMain();
      this.drawOverview();
    });
  }

  // ---------- geometry ----------

  private get width() {
    return this.main.clientWidth;
  }
  /** Axis units at canvas x. */
  private uAt(x: number) {
    return this.v0 + (x / this.width) * (this.v1 - this.v0);
  }
  /** Canvas x of axis units u. */
  private xAt(u: number) {
    return ((u - this.v0) / (this.v1 - this.v0)) * this.width;
  }

  private setView(v0: number, v1: number) {
    const lim = this.limits();
    const span = Math.min(lim.max, Math.max(lim.min, v1 - v0));
    const c = (v0 + v1) / 2;
    v0 = c - span / 2;
    v1 = c + span / 2;
    if (v0 < lim.lo) [v0, v1] = [lim.lo, lim.lo + span];
    if (v1 > lim.hi) [v0, v1] = [lim.hi - span, lim.hi];
    this.v0 = v0;
    this.v1 = v1;
    this.redraw();
    this.emitHover();
  }

  private setWindow(lo: number, hi: number, keepSpan = false, loValue: number | null = null) {
    if (hi < lo) [lo, hi] = [hi, lo];
    if (hi - lo < MIN_WINDOW) hi = lo + MIN_WINDOW;
    this.cb.onWindow(...clampWindow(lo, hi, this.range, keepSpan), loValue);
  }
  /** Window from axis units u0 < u1; the low stays a value where it is at or below 0. */
  private setWindowU(u0: number, u1: number) {
    if (this.lowBelowZero(u0)) this.setWindow(-Infinity, this.evAtU(u1), false, Math.max(this.fromU(u0), this.floor!));
    else this.setWindow(this.evAtU(u0), this.evAtU(u1));
  }

  /**
   * Shifts the window by du axis units, keeping its span in axis units: a fixed number of stops on a
   * log axis, a fixed value difference on a linear one. Stops at the ends of the data range.
   */
  private moveWindow(loU: number, hiU: number, du: number) {
    if (!this.range) return;
    const neg = this.lowBelowZero(this.toU(0));
    const a = neg ? this.toU(this.floor!) : this.uOfEv(this.range[0]), b = this.uOfEv(Math.max(this.range[1], this.range[0] + MIN_WINDOW));
    const span = Math.min(hiU - loU, b - a);
    const lo = Math.min(Math.max(loU + du, a), b - span);
    this.setWindowU(lo, lo + span);
  }

  // ---------- interaction: main ----------

  private bindMain() {
    const el = this.main;
    const local = (e: PointerEvent | WheelEvent) => {
      const r = el.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };

    const hitTest = (x: number, y: number, shift: boolean): Drag['kind'] => {
      const loX = this.xAt(this.loU()), hiX = this.xAt(this.uOfEv(this.display.hi));
      if (shift) return 'select';
      if (Math.abs(x - loX) <= EDGE_GRAB && Math.abs(x - loX) <= Math.abs(x - hiX)) return 'lo';
      if (Math.abs(x - hiX) <= EDGE_GRAB) return 'hi';
      if (y < LANE) return x > loX && x < hiX ? 'move' : 'select';
      return 'pan';
    };
    const cursorFor: Record<string, string> = {
      lo: 'ew-resize', hi: 'ew-resize', move: 'grab', select: 'crosshair', pan: 'grab',
    };

    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      const { x, y } = local(e);
      const kind = hitTest(x, y, e.shiftKey);
      const ev = this.evAtX(x);
      el.setPointerCapture(e.pointerId);
      switch (kind) {
        case 'pan': this.drag = { kind, startX: x, v0: this.v0, v1: this.v1 }; el.style.cursor = 'grabbing'; break;
        case 'move':
          this.drag = { kind, startU: this.uAt(x), loU: this.loU(), hiU: this.uOfEv(this.display.hi) };
          el.style.cursor = 'grabbing';
          break;
        case 'select': this.drag = { kind, anchor: ev, anchorU: this.uAt(x) }; break;
        default: this.drag = { kind: kind as 'lo' | 'hi' };
      }
    });

    el.addEventListener('pointermove', (e) => {
      const { x, y } = local(e);
      const d = this.drag;
      if (!d) {
        el.style.cursor = cursorFor[hitTest(x, y, e.shiftKey)];
      } else {
        const ev = this.evAtX(x);
        switch (d.kind) {
          case 'pan': {
            const dEv = ((x - d.startX) / this.width) * (d.v1 - d.v0);
            this.setView(d.v0 - dEv, d.v1 - dEv);
            break;
          }
          case 'lo':
            if (this.lowBelowZero(this.uAt(x))) this.setWindowU(this.uAt(x), this.uOfEv(this.display.hi));
            else this.setWindow(Math.min(ev, this.display.hi - MIN_WINDOW), this.display.hi);
            break;
          case 'hi': this.setWindow(this.display.lo, Math.max(ev, this.display.lo + MIN_WINDOW), false, this.loValue); break;
          case 'move': this.moveWindow(d.loU, d.hiU, this.uAt(x) - d.startU); break;
          case 'select': {
            const u = this.uAt(x);
            if (this.lowBelowZero(Math.min(u, d.anchorU))) this.setWindowU(Math.min(u, d.anchorU), Math.max(u, d.anchorU));
            else this.setWindow(d.anchor, ev);
            break;
          }
        }
      }
      this.hoverX = d && d.kind !== 'pan' ? null : x;
      this.emitHover();
      this.updateTooltip(x, y);
      this.redraw();
    });

    const end = (e: PointerEvent) => {
      if (!this.drag) return;
      this.drag = null;
      el.releasePointerCapture(e.pointerId);
      el.style.cursor = 'grab';
    };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);

    el.addEventListener('pointerleave', () => {
      if (this.drag) return;
      this.hoverX = null;
      this.tooltip.hidden = true;
      this.emitHover();
      this.redraw();
    });

    el.addEventListener('wheel', (e) => {
      e.preventDefault();
      const { x } = local(e);
      const span = this.v1 - this.v0;
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        const dEv = (e.deltaX / this.width) * span;
        this.setView(this.v0 + dEv, this.v1 + dEv);
      } else {
        const anchor = this.uAt(x);
        const k = Math.exp(e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0025));
        const lim = this.limits();
        const newSpan = Math.min(lim.max, Math.max(lim.min, span * k));
        const f = x / this.width;
        this.setView(anchor - f * newSpan, anchor + (1 - f) * newSpan);
      }
      this.updateTooltip(x, local(e).y);
    }, { passive: false });

    el.addEventListener('dblclick', () => this.fitView());
  }

  private emitHover() {
    this.steps = this.hoverX === null || !this.cum.L ? null : this.stepsAt(this.hoverX);
    if (this.hoverX === null || !this.cum.L) {
      this.cb.onHover(null);
      return;
    }
    if (this.steps) {
      // Exactly the hovered values. Those at or below zero have no log2: -1e9 means "all of them".
      const { lo, hi, bars } = this.steps;
      if (!(hi > 0)) return this.cb.onHover(null);
      const ev = (a: number, b: number): [number, number] => (b > 0 ? [a > 0 ? Math.log2(a) : -1e9, Math.log2(b)] : [-1e9, -1e9 + 1]);
      // Each photosite color gets its own channel's step, as the tooltip counts it; a channel
      // without one (not shown, or its steps too narrow) gets the union, as in the tooltip.
      const sites = (['R', 'G', 'B'] as const).map((k) => {
        const ex = this.exact[k], j = bars[k];
        return ex && j !== undefined ? ev(ex.lo[j], ex.hi[j]) : ev(lo, hi);
      });
      this.cb.onHover(ev(lo, hi), sites);
      return;
    }
    // Highlight what sits under the cursor: ±3 CSS px (log axis: at least one bin).
    const halfU = ((this.v1 - this.v0) / this.width) * 3;
    const u = this.uAt(this.hoverX);
    if (this.xScale === 'log') {
      const half = Math.max(1 / (2 * BINS_PER_STOP), halfU);
      this.cb.onHover([u - half, u + half]);
    } else {
      // Values at or below zero have no log2; the renderer treats -1e9 as "all of them".
      const a = this.evOfU(u - halfU), b = this.evOfU(u + halfU);
      this.cb.onHover(b === -Infinity ? null : [Math.max(-1e9, a), b]);
    }
  }

  /** Canvas x span of value j's step. */
  private barX(ex: ExactDistribution, j: number): [number, number] {
    const [a, b] = this.stepU(ex, j);
    return [this.xAt(a), this.xAt(b)];
  }

  /**
   * Exact channels: the value whose one-integer-wide step is under the cursor. Not where steps
   * are under a pixel wide (a pixel column then holds several values) or the cursor is between
   * values; null when no shown channel has one.
   */
  private stepsAt(x: number): HoverSteps | null {
    const c = this.fromU(this.uAt(x));
    const steps: HoverSteps = { bars: {}, lo: Infinity, hi: -Infinity };
    for (const k of this.shownKeys()) {
      const ex = this.exact[k];
      if (!ex) continue;
      const j = barAfter(ex, c);
      // Values at or below zero aren't on the log axis.
      if (j >= ex.values.length || ex.lo[j] > c || (this.xScale === 'log' && ex.values[j] <= 0)) continue;
      const [x0, x1] = this.barX(ex, j);
      if (x1 - x0 < 1) continue;
      steps.bars[k] = j;
      steps.lo = Math.min(steps.lo, ex.lo[j]);
      steps.hi = Math.max(steps.hi, ex.hi[j]);
    }
    return Object.keys(steps.bars).length ? steps : null;
  }

  // ---------- interaction: overview ----------

  private bindOverview() {
    const el = this.overview;
    const W = () => el.clientWidth;
    const uAt = (x: number) => this.extent[0] + (x / W()) * (this.extent[1] - this.extent[0]);
    const xAt = (u: number) => ((u - this.extent[0]) / (this.extent[1] - this.extent[0])) * W();
    const localX = (e: PointerEvent) => e.clientX - el.getBoundingClientRect().left;
    const hit = (x: number) => {
      const a = xAt(this.v0), b = xAt(this.v1);
      if (Math.abs(x - a) <= EDGE_GRAB) return 'ov-lo';
      if (Math.abs(x - b) <= EDGE_GRAB) return 'ov-hi';
      return 'ov-pan';
    };

    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      const x = localX(e);
      el.setPointerCapture(e.pointerId);
      const kind = hit(x);
      if (kind === 'ov-pan') {
        const a = xAt(this.v0), b = xAt(this.v1);
        if (x < a || x > b) {
          // Jump: center the view where the user clicked.
          const span = this.v1 - this.v0;
          const c = uAt(x);
          this.setView(c - span / 2, c + span / 2);
        }
        this.drag = { kind, startX: x, v0: this.v0, v1: this.v1 };
      } else {
        this.drag = { kind };
      }
    });
    el.addEventListener('pointermove', (e) => {
      const x = localX(e);
      const d = this.drag;
      if (!d) {
        el.style.cursor = hit(x) === 'ov-pan' ? 'grab' : 'ew-resize';
        return;
      }
      const u = uAt(x), minSpan = this.limits().min;
      if (d.kind === 'ov-pan') {
        const dEv = ((x - d.startX) / W()) * (this.extent[1] - this.extent[0]);
        this.setView(d.v0 + dEv, d.v1 + dEv);
      } else if (d.kind === 'ov-lo') {
        this.setView(Math.min(u, this.v1 - minSpan), this.v1);
      } else if (d.kind === 'ov-hi') {
        this.setView(this.v0, Math.max(u, this.v0 + minSpan));
      }
    });
    const end = (e: PointerEvent) => {
      this.drag = null;
      el.releasePointerCapture(e.pointerId);
    };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
    el.addEventListener('dblclick', () => this.fitView());
  }

  // ---------- density ----------

  /**
   * Finite values of channel k below the value v. Exact for RAW photosites (zero and negatives
   * included). Binned data interpolates inside a bin, negatives in their mirrored bins.
   */
  private below(k: ChannelKey, v: number) {
    const ex = this.exact[k];
    return ex ? exactBelow(ex, v) : this.binnedBelow(k, v, true);
  }

  /**
   * Binned values of channel k below v; zeros (a point mass at 0) only with `zeros`. Negatives
   * from before they were binned sit "at −∞": counted as below, never drawn.
   */
  private binnedBelow(k: ChannelKey, v: number, zeros: boolean) {
    const st = this.stats[k]!;
    if (v > 0) return st.neg + (zeros ? st.zero : 0) + cumAt(this.cum[k]!, evToBin(Math.log2(v)));
    const nc = this.negCum[k];
    if (v === 0 || !nc) return st.neg;
    // Negatives of magnitude below |v| lie above v.
    return st.neg - cumAt(nc, evToBin(Math.log2(-v)));
  }

  /**
   * Values of channel k per axis unit over [u0, u1) (per stop on the log axis). Exact values
   * count as spread over their steps, so zoomed in they make steps, not spikes between empty columns.
   */
  private density(k: ChannelKey, u0: number, u1: number) {
    const ex = this.exact[k];
    // Binned data leaves out exact zeros: a point mass with no width, so on the linear axis they'd
    // make one column as tall as their count ÷ the column width, and the curve scaled to that
    // spike would flatten (they're listed in the stats instead).
    const below = (v: number) => (ex ? spreadBelow(ex, v) : this.binnedBelow(k, v, false));
    return (below(this.fromU(u1)) - below(this.fromU(u0))) / Math.max(1e-300, u1 - u0);
  }

  /** Axis units an exact value's step spans; on the log axis a step reaching zero starts at half its value. */
  private stepU(ex: ExactDistribution, j: number): [number, number] {
    const lo = this.xScale === 'log' && ex.lo[j] <= 0 ? ex.values[j] / 2 : ex.lo[j];
    return [this.toU(lo), this.toU(ex.hi[j])];
  }

  /**
   * Density drawn in the pixel column [u0, u1). Where an exact value's step is at least a column
   * wide, the column takes that step's mean density (count ÷ its width on the axis), so each
   * step is flat and its edges vertical. Spread evenly in value, a step would slope on the log and
   * sqrt axes, and a column across an edge would average two steps into a notch.
   */
  private columnDensity(k: ChannelKey, u0: number, u1: number) {
    const ex = this.exact[k];
    if (!ex) return this.density(k, u0, u1);
    const n = ex.values.length, cu = u1 - u0;
    const wide = (j: number) => {
      const [a, b] = this.stepU(ex, j);
      return b - a >= cu;
    };
    const vm = this.fromU((u0 + u1) / 2);
    const j = barAfter(ex, vm);
    const onLog = (i: number) => this.xScale !== 'log' || ex.values[i] > 0;
    if (j < n && ex.lo[j] <= vm && onLog(j) && wide(j)) {
      const [a, b] = this.stepU(ex, j);
      return (ex.cum[j + 1] - ex.cum[j]) / (b - a);
    }
    if (j >= n || ex.lo[j] > vm) {
      // Between values: empty, unless a step too narrow to own a column reaches in.
      const v0 = this.fromU(u0), v1 = this.fromU(u1);
      const left = j > 0 && ex.hi[j - 1] > v0 && !wide(j - 1);
      const right = j < n && ex.lo[j] < v1 && !wide(j);
      if (!left && !right) return 0;
    }
    return this.density(k, u0, u1);
  }

  /**
   * Axis ticks as values. Log: a power-of-two grid from the grid origin (RAW: black + 1, 2, 4 …
   * DN) while ticks are a stop or more apart. Zoomed further, and on the linear and sqrt axes:
   * round numbers in what the label shows (RAW: green DN, which are whole numbers, else the value).
   */
  private ticks(w: number): { v: number; major: boolean; fine?: boolean }[] {
    if (this.xScale === 'log') {
      const pxPerStop = w / (this.v1 - this.v0);
      const step = [1, 2, 5, 10, 20, 50].find((s) => s * pxPerStop >= 64) ?? 50;
      if (pxPerStop < 128) {
        const origin = gridOrigin();
        const out = [];
        for (let i = Math.ceil((this.v0 - origin) / step); i * step <= this.v1 - origin; i++) {
          out.push({ v: 2 ** (i * step + origin), major: i === 0 });
        }
        return out;
      }
    }
    const raw = rawReadout();
    const toL = (v: number) => (raw ? raw.black + v * raw.range : v);
    const fromL = (l: number) => (raw ? (l - raw.black) / raw.range : l);
    const nice = (x: number) => {
      // RAW DN are integers: no tick between two of them.
      if (!(x > 0)) return 1;
      const p = 10 ** Math.floor(Math.log10(x));
      const m = [1, 2, 5, 10].map((m) => m * p).find((m) => m >= x)!;
      return raw ? Math.max(1, Math.round(m)) : m;
    };
    const lAtX = (x: number) => toL(this.fromU(this.uAt(x)));
    const GAP = 90;
    const ls: number[] = [];
    if (this.xScale === 'linear') {
      const step = nice(Math.abs(lAtX(GAP) - lAtX(0)));
      for (let i = Math.ceil(lAtX(0) / step); i * step <= lAtX(w); i++) ls.push(i * step);
    } else {
      // Log and square root: spacing varies, so round closely spaced positions to local round
      // numbers; the overlap pass below thins them out.
      for (let x = 0; x <= w; x += GAP / 3) {
        const step = nice(Math.abs(lAtX(x + GAP) - lAtX(x)) / 2);
        ls.push(Math.round(lAtX(x) / step) * step);
      }
    }
    if (this.xScale !== 'log') ls.push(toL(0)); // zero: black for RAW
    const ticks: { v: number; major: boolean; fine: boolean; x: number }[] = [];
    for (const l of [...new Set(ls)]) {
      const v = fromL(l), x = this.xAt(this.toU(v));
      if (x >= -1 && x <= w + 1) ticks.push({ v, major: Math.abs(v) < 1e-12, fine: true, x });
    }
    ticks.sort((a, b) => a.x - b.x);
    // Keep labels apart; zero (black) wins over its neighbors.
    const kept: typeof ticks = [];
    for (const t of ticks) {
      const prev = kept[kept.length - 1];
      if (prev && t.x - prev.x < 60) {
        if (t.major) kept[kept.length - 1] = t;
        continue;
      }
      kept.push(t);
    }
    return kept;
  }

  private yMap(d: number, max: number) {
    if (max <= 0) return 0;
    switch (this.yScale) {
      case 'linear': return d / max;
      case 'sqrt': return Math.sqrt(d / max);
      case 'log': return Math.log10(1 + d) / Math.log10(1 + max);
    }
  }

  // ---------- drawing ----------

  private prep(canvas: HTMLCanvasElement) {
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    const g = canvas.getContext('2d')!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    return { g, w, h, dpr };
  }

  private drawMain() {
    const { g, w, h, dpr } = this.prep(this.main);
    const p = this.display;
    const plotTop = LANE, plotBottom = h - AXIS, plotH = plotBottom - plotTop;
    g.fillStyle = '#16181c';
    g.fillRect(0, 0, w, h);
    if (!this.cum.L || !p) return;

    // Window lane: what each EV turns into on screen.
    this.drawLane(g, w, p);

    // Grid + ticks; the brighter line marks the origin (log: the grid origin, else zero / black).
    g.font = '11px ui-monospace, SFMono-Regular, Menlo, monospace';
    g.textAlign = 'center';
    g.textBaseline = 'top';
    for (const t of this.ticks(w)) {
      const x = Math.round(this.xAt(this.toU(t.v))) + 0.5;
      g.strokeStyle = t.major ? 'rgba(255,255,255,0.28)' : 'rgba(255,255,255,0.07)';
      g.beginPath();
      g.moveTo(x, plotTop);
      g.lineTo(x, plotBottom);
      g.stroke();
      g.fillStyle = 'rgba(220,220,220,0.85)';
      if (SHOW_STOPS && t.v > 0) {
        g.fillText(fmtStops(Math.log2(t.v), t.fine ? 3 : 0), x, plotBottom + 4);
        g.fillStyle = 'rgba(160,160,160,0.75)';
        g.fillText(fmtLinear(t.v), x, plotBottom + 17);
      } else if (rawReadout()) {
        // RAW: the raw integer (green), and below it the ratio to the white level.
        g.fillText(fmtLinear(t.v), x, plotBottom + 4);
        g.fillStyle = 'rgba(160,160,160,0.75)';
        g.fillText(fmtValue(t.v), x, plotBottom + 17);
      } else {
        g.fillText(fmtValue(t.v), x, plotBottom + 4);
      }
    }

    // Histogram curves: compute densities per device pixel column, from prefix sums, so a column
    // spanning many bins sums them all exactly, and one inside a bin takes its share of it.
    // A bin (one half-float code) or an exact value (RAW DN, spread over its one-integer-wide
    // bar) wider than a column reads as one flat step.
    const cols = Math.max(1, Math.round(w * dpr));
    const keys = this.shownKeys();
    const dens: Record<string, Float64Array> = {};
    let max = 0;
    for (const k of keys) {
      const arr = new Float64Array(cols);
      for (let c = 0; c < cols; c++) {
        const e0 = this.v0 + (c / cols) * (this.v1 - this.v0);
        const e1 = this.v0 + ((c + 1) / cols) * (this.v1 - this.v0);
        // Each channel as a share of its own values, so photosite channels compare fairly.
        arr[c] = this.columnDensity(k, e0, e1) * (this.total / this.totals[k]!);
        if (arr[c] > max) max = arr[c];
      }
      dens[k] = arr;
    }
    for (const k of keys) {
      const arr = dens[k];
      const style = CHANNEL_STYLE[k];
      g.beginPath();
      g.moveTo(0, plotBottom);
      for (let c = 0; c < cols; c++) {
        const y = plotBottom - this.yMap(arr[c], max) * (plotH - 4);
        g.lineTo(c / dpr, y);
        g.lineTo((c + 1) / dpr, y);
      }
      g.lineTo(w, plotBottom);
      g.closePath();
      g.fillStyle = keys.length === 1 || k === 'L' ? style.fill : 'transparent';
      g.fill();
      g.strokeStyle = style.stroke;
      g.lineWidth = 1;
      g.stroke();
    }

    // Shade outside the window.
    const loX = this.xAt(this.loU(p)), hiX = this.xAt(this.uOfEv(p.hi));
    g.fillStyle = 'rgba(0,0,0,0.45)';
    if (loX > 0) g.fillRect(0, plotTop, Math.min(w, loX), plotH);
    if (hiX < w) g.fillRect(Math.max(0, hiX), plotTop, w - Math.max(0, hiX), plotH);
    g.strokeStyle = '#ffb02e';
    g.lineWidth = 1.5;
    for (const x of [loX, hiX]) {
      if (x < -2 || x > w + 2) continue;
      g.beginPath();
      g.moveTo(x, 0);
      g.lineTo(x, plotBottom);
      g.stroke();
    }

    // Reference markers (RAW white level, noise floor, ...).
    g.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
    g.textBaseline = 'top';
    // Each label goes on the first row where it doesn't overlap the previous label there.
    const rowEnds: number[] = [];
    for (const m of [...this.markers].sort((a, b) => a.ev - b.ev)) {
      const x = Math.round(this.xAt(this.uOfEv(m.ev))) + 0.5;
      if (x < 0 || x > w) continue;
      g.strokeStyle = m.color;
      g.lineWidth = 1;
      g.setLineDash([2, 3]);
      g.beginPath();
      g.moveTo(x, plotTop);
      g.lineTo(x, plotBottom);
      g.stroke();
      g.setLineDash([]);
      g.fillStyle = m.color;
      const tw = g.measureText(m.label).width;
      const right = x + 3 + tw > w;
      const x0 = right ? x - 3 - tw : x + 3;
      let row = rowEnds.findIndex((end) => end < x0 - 4);
      if (row < 0) row = rowEnds.length;
      rowEnds[row] = x0 + tw;
      g.textAlign = 'left';
      g.fillText(m.label, x0, plotTop + 18 + 12 * row);
    }
    g.font = '11px ui-monospace, SFMono-Regular, Menlo, monospace';

    // Probe markers: where the hovered image pixel sits.
    if (this.probe) {
      for (const k of ['L', 'R', 'G', 'B'] as ChannelKey[]) {
        const v = this.probe[k];
        if (v === undefined || !Number.isFinite(v) || (this.xScale === 'log' && !(v > 0))) continue;
        const x = this.xAt(this.toU(v));
        if (x < 0 || x > w) continue;
        g.strokeStyle = CHANNEL_STYLE[k].stroke;
        g.lineWidth = k === 'L' ? 2 : 1.5;
        g.setLineDash(k === 'L' ? [] : [3, 3]);
        g.beginPath();
        g.moveTo(x, plotTop);
        g.lineTo(x, plotBottom);
        g.stroke();
        g.setLineDash([]);
      }
    }

    // Hover crosshair.
    if (this.hoverX !== null && !this.drag) {
      const cx = this.hoverX + 0.5;
      g.strokeStyle = 'rgba(255,240,0,0.8)';
      g.lineWidth = 1;
      g.beginPath();
      g.moveTo(cx, plotTop);
      g.lineTo(cx, plotBottom);
      g.stroke();
    }

    // Y-axis label and special-value counters.
    g.textAlign = 'left';
    g.textBaseline = 'top';
    g.fillStyle = 'rgba(200,200,200,0.7)';
    const peakPct = (max / this.total) * 100; // per stop on the log axis
    const peak = `peak ${peakPct < 0.01 ? peakPct.toExponential(1) : peakPct.toPrecision(3)}% / stop · `;
    // RAW: say what the x labels are, since there are two rows of them (or a scale that isn't DN).
    const gn = rawRefName();
    const xUnit = rawReadout() ? ` · x: ${gn} DN, × ${gn} white` : gn ? ` · x: × ${gn} white` : '';
    g.fillText(`${SHOW_STOPS ? peak : ''}${this.yScale}${xUnit}`, 6, plotTop + 4);
    const s = this.stats.L!;
    const specials: [string, number, readonly number[]][] = [
      [rawReadout() ? 'at black' : 'zero', s.zero, CLIP_COLORS.under],
      [this.negLabel, s.neg, CLIP_COLORS.negative],
      ['NaN', s.nan, CLIP_COLORS.nan],
      ['Inf', s.inf, CLIP_COLORS.nan],
    ];
    g.textAlign = 'right';
    let tx = w - 6;
    for (let i = specials.length - 1; i >= 0; i--) {
      const [label, n, col] = specials[i];
      if (!n) continue;
      const text = `${label} ${fmtCount(n)}`;
      g.fillStyle = `rgb(${col.map((c) => Math.round(c * 255)).join(',')})`;
      g.fillText(text, tx, plotTop + 4);
      tx -= g.measureText(text).width + 12;
    }
  }

  private drawLane(g: CanvasRenderingContext2D, w: number, p: DisplayParams) {
    const lut = colormapLut(p.mode === 'false' ? p.colormap : 'gray');
    const img = g.createImageData(Math.max(1, Math.round(w)), 1);
    for (let x = 0; x < img.width; x++) {
      const u = this.uAt(x + 0.5);
      // Linear mode on a linear axis: by value, so a window low below 0 shows there too.
      const { pos, level } = p.mode === 'linear' && this.xScale !== 'log' ? valueToDisplay(this.fromU(u), p) : evToDisplay(this.evOfU(u), p);
      let rgb: readonly number[];
      if (pos < 0 && p.clip) rgb = CLIP_COLORS.under.map((c) => c * 0.6);
      else if (pos > 1 && p.clip) rgb = CLIP_COLORS.over.map((c) => c * 0.6);
      else {
        const i = Math.round(level * 255) * 4;
        rgb = [lut[i] / 255, lut[i + 1] / 255, lut[i + 2] / 255];
      }
      img.data[x * 4] = rgb[0] * 255;
      img.data[x * 4 + 1] = rgb[1] * 255;
      img.data[x * 4 + 2] = rgb[2] * 255;
      img.data[x * 4 + 3] = 255;
    }
    // Draw the 1px strip stretched to the lane height.
    const strip = new OffscreenCanvas(img.width, 1);
    strip.getContext('2d')!.putImageData(img, 0, 0);
    g.imageSmoothingEnabled = false;
    g.drawImage(strip, 0, 0, w, LANE - 2);

    // Window label in the lane.
    const loX = this.xAt(this.loU(p)), hiX = this.xAt(this.uOfEv(p.hi));
    const label = fmtRange(p.lo, p.hi, p.mode === 'linear' ? p.loValue : null);
    g.font = '11px ui-monospace, SFMono-Regular, Menlo, monospace';
    const tw = g.measureText(label).width + 10;
    const cx = Math.min(w - tw / 2 - 2, Math.max(tw / 2 + 2, (Math.max(0, loX) + Math.min(w, hiX)) / 2));
    g.fillStyle = 'rgba(0,0,0,0.65)';
    g.fillRect(cx - tw / 2, 3, tw, LANE - 8);
    g.fillStyle = '#ffd27a';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(label, cx, LANE / 2 - 1);
  }

  private drawOverview() {
    const { g, w, h } = this.prep(this.overview);
    g.fillStyle = '#101215';
    g.fillRect(0, 0, w, h);
    if (!this.cum.L || !this.display) return;
    const [e0, e1] = this.extent;
    const xAt = (ev: number) => ((ev - e0) / (e1 - e0)) * w;
    const cols = Math.max(1, Math.round(w));
    const arr = new Float64Array(cols);
    let max = 0;
    for (let c = 0; c < cols; c++) {
      arr[c] = this.density('L', e0 + (c / cols) * (e1 - e0), e0 + ((c + 1) / cols) * (e1 - e0));
      max = Math.max(max, arr[c]);
    }
    g.fillStyle = 'rgba(200,200,200,0.45)';
    for (let c = 0; c < cols; c++) {
      const y = Math.sqrt(arr[c] / (max || 1)) * (h - 4);
      g.fillRect(c, h - y, 1, y);
    }
    // Display window.
    g.fillStyle = 'rgba(255,176,46,0.16)';
    const lx = xAt(this.loU()), hx = xAt(this.uOfEv(this.display.hi));
    g.fillRect(lx, 0, hx - lx, h);
    // Visible range.
    const a = xAt(this.v0), b = xAt(this.v1);
    g.fillStyle = 'rgba(0,0,0,0.5)';
    g.fillRect(0, 0, a, h);
    g.fillRect(b, 0, w - b, h);
    g.strokeStyle = 'rgba(255,255,255,0.8)';
    g.lineWidth = 1;
    g.strokeRect(Math.round(a) + 0.5, 0.5, Math.max(2, Math.round(b - a) - 1), h - 1);
  }

  // ---------- tooltip ----------

  private updateTooltip(x: number, y: number) {
    const tip = this.tooltip;
    if (this.drag || this.hoverX === null || y < LANE || !this.cum.L) {
      tip.hidden = true;
      return;
    }
    const u = this.uAt(x), v = this.fromU(u), ev = this.evOfU(u);
    const halfU = ((this.v1 - this.v0) / this.width) * 3;
    const steps = this.steps;
    // The hovered values [a, b): the steps under the cursor, or what the pixel column covers.
    const a = steps ? steps.lo : this.fromU(this.uAt(Math.floor(x)));
    const b = steps ? steps.hi : this.fromU(this.uAt(Math.floor(x) + 1));
    const raw = rawReadout();
    const gn = rawRefName();
    const white = gn ? ` × ${gn} white` : '';
    let head: string;
    if (steps) {
      // The hovered value itself (or values, when channels on different scales differ).
      const vs = (Object.entries(steps.bars) as [ChannelKey, number][]).map(([k, j]) => this.exact[k]!.values[j]);
      const v0 = Math.min(...vs), v1 = Math.max(...vs);
      const dn = (w: number) => (raw ? fmtDn(raw.black + w * raw.range) : '');
      head = v0 === v1
        ? `<b>${fmtValue(v0)}</b>${white}${raw ? ` · ${gn} DN ${dn(v0)}` : ''}`
        : `<b>${fmtValue(v0)} – ${fmtValue(v1)}</b>${white}${raw ? ` · ${gn} DN ${dn(v0)} – ${dn(v1)}` : ''}`;
    } else if (SHOW_STOPS && v > 0) head = `<b>${fmtLevel(ev)}</b> · ${fmtLinear(v)}`;
    else if (raw) {
      // Position on the axis: the value, and the green DN codes this pixel column spans.
      const d0 = Math.ceil(raw.black + a * raw.range - 1e-9), d1 = Math.ceil(raw.black + b * raw.range - 1e-9) - 1;
      const span = d1 < d0 ? `between ${gn} codes` : d1 === d0 ? `${gn} DN ${d0}` : `${gn} DN ${d0}–${d1}`;
      head = `<b>${fmtValue(v)}</b>${white} · ${span}`;
    } else head = `<b>${fmtValue(v)}</b>${white}`;
    const lines = [head];
    for (const k of this.shownKeys()) {
      const st = this.stats[k]!;
      const total = this.totals[k]!;
      const ex = this.exact[k], bars = steps?.bars[k];
      // A channel's own step, else the hovered range.
      const ka = ex && bars !== undefined ? ex.lo[bars] : a, kb = ex && bars !== undefined ? ex.hi[bars] : b;
      const perStop = (this.density(k, u - halfU, u + halfU) / total) * 100;
      const below = (this.below(k, ka) / total) * 100;
      const density = SHOW_STOPS && this.xScale === 'log' ? `${perStop.toPrecision(3)}%/stop · ` : '';
      const pctBelow = `${below.toFixed(below > 99.99 && below < 100 ? 4 : 2)}%`;
      // Exact channels also count what lies here and above, so a single photosite shows, and
      // name the channel's own raw integer.
      if (ex) {
        const at = this.below(k, kb) - this.below(k, ka);
        const above = st.pos + st.zero + st.neg - this.below(k, kb);
        const src = bars === undefined ? [] : ex.sources?.[bars] ?? [];
        const one = src.every((d) => d.dn === src[0].dn);
        // Where G and G2 photosites share the channel, say which one this step comes from.
        const cells = this.mixedCells[k] ? `${[...new Set(src.map((d) => d.cell))].join(', ')} ` : '';
        const dn = !src.length ? '' : one ? `${cells}DN ${src[0].dn} · ` : `${src.map((d) => `${d.cell} DN ${d.dn}`).join(' · ')} · `;
        lines.push(`<span class="k k${k}">${k}</span> ${dn}${density}${pctBelow} below · ${at.toLocaleString()} here · ${above.toLocaleString()} above`);
        continue;
      }
      // Without negative bins, left of zero it only knows the share at or below 0.
      const where = ka <= 0 && !this.negCum[k] ? `${(((st.neg + (ka === 0 ? 0 : st.zero)) / total) * 100).toFixed(2)}% ≤ 0 (negatives not placed)` : `${pctBelow} below`;
      lines.push(`<span class="k k${k}">${k === 'L' ? escapeHtml(this.lName) : k}</span> ${density}${where}`);
    }
    const near = this.markers.filter((m) => Math.abs(this.xAt(this.uOfEv(m.ev)) - x) <= 4);
    // Marker notes wrap (the readout lines above stay on one line each).
    const notes = near.map((m) => `<div class="note" style="color:${m.color}">${m.title ?? m.label}</div>`).join('');
    tip.innerHTML = lines.join('<br>') + notes;
    tip.hidden = false;
    // Keep it inside the panel: right of the cursor if it fits, else left of it, never past an edge.
    const r = this.main.getBoundingClientRect();
    const tw = tip.offsetWidth, th = tip.offsetHeight;
    const left = x + 14 + tw <= r.width - 4 ? x + 14 : x - 14 - tw;
    tip.style.left = `${Math.max(4, Math.min(r.width - tw - 4, left))}px`;
    tip.style.top = `${Math.max(0, Math.min(r.height - th, y - 10))}px`;
  }
}

function fmtCount(n: number) {
  if (n < 1000) return String(n);
  if (n < 1e6) return `${(n / 1000).toFixed(1)}k`;
  return `${(n / 1e6).toFixed(2)}M`;
}
