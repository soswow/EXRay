import { colormapLut } from './colormaps';
import { CLIP_COLORS, logWindow, MIN_WINDOW, valueToDisplay, type DataBounds, type DisplayParams } from './display';
import { barAfter, binCode, binEdges, distribution, EV_END, EV_ORIGIN, percentile, type Distribution } from './histogram';
import { isPanPress } from './pan-input';
import { escapeHtml, fmtDn, fmtLevel, fmtLinear, fmtRange, fmtStops, fmtValue, rawReadout, rawRefName, SHOW_STOPS } from './format';
import type { HoverRanges } from './renderer';
import type { ChannelHistogram, ChannelKey, ChannelStats, DecodedImage, ExactDistribution } from './types';

export type YScale = 'linear' | 'sqrt' | 'log';
/**
 * What the curve's height is a count per on the Sqrt axis: one unit of the axis (the area under the
 * curve is then the number of values, but the curve dips to 0 at 0, where the axis stretches values
 * apart), or one unit of value, dN/dv (the Lin curve, only stretched sideways). Log₂ and Lin always
 * count per unit of their axis: on Lin that is the same thing, and dN/dv on Log₂ is just the per-stop
 * curve divided by the value, halving with every stop.
 */
export type CountPer = 'axis' | 'value';
/**
 * X axis: log2 of the value (equal width per stop), the value itself (equal width per DN for
 * RAW), or its signed square root (shot noise looks about equally wide everywhere).
 */
export type XScale = 'log' | 'linear' | 'sqrt';

interface Callbacks {
  /** The user changed the display window (values, lo < hi; the caller keeps it inside the data). */
  onWindow(lo: number, hi: number): void;
  /**
   * Hovered values, for highlighting pixels: in each curve shown, the range [a, b) the tooltip
   * counts. Null when nothing is hovered.
   */
  onHover(ranges: HoverRanges | null): void;
}

const LANE = 20; // window bar at the top of the main histogram, CSS px
const AXIS = 32; // tick labels at the bottom
const EDGE_GRAB = 6;
const MIN_SPAN = 1 / 8;
const MAX_SPAN = EV_END - EV_ORIGIN;
/** Width of the zero column on the split log axis, in axis units (stops). */
const ZERO_W = 1;
/** Smallest normal float32: the hover range [0, this) holds exactly 0 on the GPU. */
const JUST_ABOVE_ZERO = 2 ** -126;

/**
 * The log axis when the image has zeros or negative values: right of the zero column, log2 of the
 * value as usual; in the column [z0, pStart), 0; left of it, log2 of the magnitude, mirrored, so
 * negatives also get the same width per stop. Each side starts a stop below the value nearest 0 on
 * it (half that value, so the step of a RAW value 1 DN from black still fits whole). Values
 * between those starts and 0 don't occur in the data; they sit at the column's edges.
 */
interface SplitLog {
  /** Axis units where the positive side starts: log2 of its smallest value. */
  pStart: number;
  /** Axis units where the zero column starts (= pStart - ZERO_W). */
  z0: number;
  /** log2 of the smallest magnitude on the negative side (at z0), or null when there are no negatives. */
  nStart: number | null;
}

const CHANNEL_STYLE: Record<ChannelKey, { stroke: string; fill: string; recorded: string }> = {
  L: { stroke: 'rgba(235,235,235,0.9)', fill: 'rgba(235,235,235,0.22)', recorded: 'rgba(235,235,235,0.5)' },
  R: { stroke: 'rgba(255,90,90,0.95)', fill: 'rgba(255,90,90,0.2)', recorded: 'rgba(255,90,90,0.5)' },
  G: { stroke: 'rgba(90,230,110,0.95)', fill: 'rgba(90,230,110,0.2)', recorded: 'rgba(90,230,110,0.5)' },
  B: { stroke: 'rgba(100,150,255,0.95)', fill: 'rgba(100,150,255,0.2)', recorded: 'rgba(100,150,255,0.5)' },
};

/** RAW: the recorded values of a channel whose curve has rebuilt or white highlights, drawn as a thin line. */
type RecordedKey = `${ChannelKey}-recorded`;
type CurveKey = ChannelKey | RecordedKey;
const recordedKey = (k: ChannelKey): RecordedKey => `${k}-recorded`;

/** A labeled vertical line on the histogram, e.g. a RAW white level or noise floor. */
export interface HistMarker {
  value: number;
  label: string;
  color: string;
  /** Longer explanation for the tooltip. */
  title?: string;
}

/** The hovered values [lo, hi), which the tooltip counts and the image highlights. */
interface HoverRange {
  lo: number;
  hi: number;
  /**
   * Exact channels (RAW photosites): the index of the value whose step is under the cursor. Such a
   * channel counts its own step; [lo, hi) is then the union of the steps.
   */
  bars?: Partial<Record<ChannelKey, number>>;
  /** Binned channels: the one half-float code the range is, when a code is wide enough on screen. */
  code?: number;
}

type Drag =
  | { kind: 'pan'; startX: number; v0: number; v1: number }
  | { kind: 'lo' | 'hi' }
  | { kind: 'move'; startU: number; loU: number; hiU: number }
  | { kind: 'select'; anchor: number }
  | { kind: 'ov-pan'; startX: number; v0: number; v1: number }
  | { kind: 'ov-lo' | 'ov-hi' };

/**
 * The interactive histogram: an x-axis that pans and zooms like a timeline, an overview strip of
 * the whole data range, and a draggable display window.
 *
 * Everything is a value, as in the pixels: the display window, markers, the probe and the hovered
 * range. Only the plot's own geometry, the view (v0, v1), extent and focus, is in axis units
 * u = toU(value), which depend on xScale.
 */
export class HistogramView {
  private dist: Partial<Record<CurveKey, Distribution>> = {};
  /** Exact channels read from more than one photosite color (G and G2): the tooltip names it. */
  private mixedCells: Partial<Record<ChannelKey, boolean>> = {};
  private stats: Partial<Record<CurveKey, ChannelStats>> = {};
  private total = 0;
  /** Values per channel; RAW photosite channels have fewer values than pixels. */
  private totals: Partial<Record<ChannelKey, number>> = {};
  markers: HistMarker[] = [];
  private extent: [number, number] = [-10, 10];
  /** The log axis's layout around 0; null when the image has no zeros or negatives, or off Log₂. */
  private split: SplitLog | null = null;
  /** Magnitude of the negative value nearest 0 in any channel; Infinity when there are none. */
  private nearNeg = Infinity;
  /** The histogram still needs the lowest value when no positive display window exists. */
  private floor = Infinity;

  /** Visible range of the main histogram, in axis units. */
  v0 = -10;
  v1 = 10;
  yScale: YScale = 'sqrt';
  /** The Sqrt axis's choice (see CountPer); the other axes count per unit of the axis. */
  countPer: CountPer = 'value';
  xScale: XScale = 'log';
  channels = new Set<ChannelKey>(['L']);
  /** Label for the count of values below 0 ("below black" for camera RGB). */
  negLabel = 'neg';
  /** Name of the L curve: Y, or a single channel's own name ("Z"). */
  lName = 'Y';
  /** Data layers with three channels have no luminance: the L curve is left out. */
  lHidden = false;

  /** A single channel: R, G and B only repeat the L curve, so there is just that one. */
  lOnly = false;

  /** The curves this image has. */
  availableKeys(): ChannelKey[] {
    if (this.lOnly) return ['L'];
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
  private hovered: HoverRange | null = null;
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
   * `l` replaces the image's L histogram, which the default view follows: for data with three
   * channels, the R, G and B values pooled.
   */
  setImage(img: DecodedImage, l?: ChannelHistogram) {
    this.tooltip.hidden = true; // its readout belonged to the previous image
    this.total = img.width * img.height;
    let minPos = Infinity, max = -Infinity, floor = Infinity;
    // The ends of what is drawn, without values that are only recorded.
    let drawnMin = Infinity, drawnMax = -Infinity;
    this.nearNeg = Infinity;
    for (const k of ['L', 'R', 'G', 'B'] as ChannelKey[]) {
      const h = k === 'L' && l ? l : img.histograms[k];
      const rec = img.recorded?.[k], rk = recordedKey(k);
      this.dist[k] = distribution(h);
      this.dist[rk] = rec && distribution(rec);
      this.stats[rk] = rec?.stats;
      this.mixedCells[k] = new Set(h.exact?.sources?.flat().map((d) => d.cell)).size > 1;
      const st = (this.stats[k] = h.stats);
      this.totals[k] = st.pos + st.zero + st.neg + st.nan + st.inf || this.total;
      if (st.pos) [drawnMin, drawnMax] = [Math.min(drawnMin, st.minPos), Math.max(drawnMax, st.maxPos)];
      for (const o of rec ? [h, rec] : [h]) {
        const s = o.stats;
        this.nearNeg = Math.min(this.nearNeg, nearestNegative(o));
        if (s.pos) [minPos, max] = [Math.min(minPos, s.minPos), Math.max(max, s.maxPos)];
        floor = Math.min(floor, s.neg ? s.minNeg : s.zero ? 0 : Infinity, o.exact?.values[0] ?? Infinity);
      }
    }
    this.floor = Math.min(floor, minPos);
    // R, G and B of photosites don't count rebuilt highlights, but the window has to reach them.
    if (drawnMax > 0) drawnMax = Math.max(drawnMax, img.raw?.clipped?.max ?? 0);
    max = Math.max(max, drawnMax);
    this.bounds = Number.isFinite(minPos) ? { floor: this.floor, minPos, max } : null;
    this.full = Number.isFinite(drawnMin) ? [drawnMin, drawnMax] : null;
    this.computeExtent();
    [this.v0, this.v1] = this.focus;
    this.fitView();
  }

  /**
   * Switches the x axis, rescaling the view around two anchors, one per side: the display window's
   * mark on that side keeps its place on screen when it is in view; when it is off screen, the
   * value at that edge of the view stays at the edge. Without a usable window, the view keeps its
   * place in the overview strip instead.
   */
  setXScale(x: XScale) {
    if (x === this.xScale) return;
    // f: the anchor's place across the plot (0 left edge, 1 right edge); win: which window end it
    // is, or v: the value at the view edge.
    type Anchor = { f: number; win?: 0 | 1; v?: number };
    let anchors: [Anchor, Anchor] | null = null;
    if (this.display && this.dist.L) {
      const [w0, w1] = this.winU(), span = this.v1 - this.v0;
      const fa = (w0 - this.v0) / span, fb = (w1 - this.v0) / span;
      anchors = [
        fa >= 0 && fa <= 1 ? { f: fa, win: 0 } : { f: 0, v: this.fromU(this.v0) },
        fb >= 0 && fb <= 1 ? { f: fb, win: 1 } : { f: 1, v: this.fromU(this.v1) },
      ];
    }
    const [e0, e1] = this.extent;
    const a = (this.v0 - e0) / (e1 - e0), b = (this.v1 - e0) / (e1 - e0);
    this.xScale = x;
    if (!this.dist.L) return;
    this.computeExtent();
    const w = this.winU();
    const [u0, u1] = (anchors ?? []).map((an) => (an.win !== undefined ? w[an.win] : this.toU(an.v!)));
    // A view edge at or below 0 has no place on the log axis: the extent's start stands in.
    const lo = Number.isFinite(u0) ? u0 : this.extent[0];
    const s = anchors ? (u1 - lo) / (anchors[1].f - anchors[0].f) : NaN;
    if (Number.isFinite(s) && s > 0) {
      this.setView(lo - anchors![0].f * s, lo + (1 - anchors![0].f) * s);
    } else {
      const [n0, n1] = this.extent;
      this.setView(n0 + a * (n1 - n0), n0 + b * (n1 - n0));
    }
    this.tooltip.hidden = true;
  }

  /** Overview extent and default view (focus), in axis units. */
  private computeExtent() {
    const statsL = this.stats.L!;
    const cumL = this.dist.L!.cum;
    const b = this.bounds;
    if (this.xScale === 'log') {
      let [lo, hi] = b ? [Math.log2(b.minPos), Math.log2(b.max)] : [-10, 10];
      // Reference markers (e.g. the RAW white levels) stay reachable even above the data.
      const topMark = Math.max(-Infinity, ...this.markers.map((m) => Math.log2(m.value)));
      // Pad and keep a minimum span so tiny ranges are still readable.
      lo = Math.floor(lo) - 1;
      hi = Math.max(Math.ceil(hi) + 1, topMark + 0.25);
      if (hi - lo < 8) {
        const c = (lo + hi) / 2;
        lo = c - 4;
        hi = c + 4;
      }
      this.extent = [Math.max(EV_ORIGIN, lo), Math.min(EV_END, hi)];
      // Zeros or negatives: the zero column and the mirrored negative side go left of the positive
      // side, which keeps its place.
      const s = (this.split = this.floor <= 0 ? splitLayout(this.extent[0], this.nearNeg) : null);
      const pStart = this.extent[0];
      if (s) this.extent[0] = (s.nStart === null ? s.z0 : this.toU(this.floor)) - 1;
      // The default view focuses on where the data is (ignoring a few far outliers such as
      // denormals); the overview strip always shows the full extent.
      if (statsL.pos) {
        let f0 = Math.floor(Math.log2(percentile(cumL, 0.005, statsL))) - 3;
        let f1 = Math.ceil(Math.log2(percentile(cumL, 0.9995, statsL))) + 2;
        f0 = Math.max(pStart, Math.min(f0, Math.log2(statsL.maxPos) - 8));
        f1 = Math.max(f1, Math.log2(statsL.maxPos) + 1, topMark + 0.25);
        // Zeros and negatives in at least 0.5% of the luminance: show them too, the negatives down
        // to the magnitude 99.5% of them stay under.
        if (s && statsL.zero + statsL.neg >= 0.005 * this.totals.L!) f0 = this.negFocus(s);
        this.focus = [Math.max(this.extent[0], f0), Math.min(this.extent[1], f1)];
      } else {
        this.focus = this.extent;
      }
    } else {
      this.split = null;
      // From the lowest value in any channel (RAW: below black; Rec.709: channels outside its
      // gamut) or 0, to the largest.
      const lo = Math.min(0, this.floor);
      let hi = b?.max ?? 0;
      for (const m of this.markers) hi = Math.max(hi, m.value);
      if (!(hi > lo)) hi = lo + 1;
      const e0 = this.toU(lo), e1 = this.toU(hi), pad = (e1 - e0) * 0.02;
      this.extent = [e0 - pad, e1 + pad];
      // Focus: the bulk of the luminance, and every reference marker (e.g. RAW white levels).
      // Negatives only down to as far below 0 as that reaches above it, so far outliers don't
      // squeeze the view (the overview and Fit still show them).
      let f1 = statsL.pos ? percentile(cumL, 0.9995, statsL) * 1.25 : hi;
      for (const m of this.markers) f1 = Math.max(f1, m.value * 1.03);
      const f0 = this.toU(statsL.pos ? Math.max(lo, -f1) : lo) - pad;
      this.focus = [Math.max(this.extent[0], f0), Math.min(this.extent[1], this.toU(f1))];
    }
  }

  // ---------- axis units ----------

  /** Where the negatives start: how far left the default view reaches on the split log axis. */
  private negFocus(s: SplitLog) {
    const st = this.stats.L!, L = this.dist.L!;
    if (s.nStart === null || !st.neg) return s.z0 - ZERO_W / 2;
    let m = s.nStart;
    while (m < Math.log2(-this.floor) && L.below(-(2 ** m)) > 0.005 * st.neg) m++;
    return this.toU(-(2 ** m)) - 1;
  }

  /** Value → axis units. */
  private toU(v: number) {
    switch (this.xScale) {
      case 'log': {
        const s = this.split;
        if (!s) return v > 0 ? Math.log2(v) : -Infinity;
        if (v > 0) return Math.max(s.pStart, Math.log2(v));
        if (v === 0) return s.z0 + ZERO_W / 2;
        if (v < 0) return s.nStart === null ? s.z0 : s.z0 - Math.max(0, Math.log2(-v) - s.nStart);
        return NaN;
      }
      case 'linear': return v;
      case 'sqrt': return Math.sign(v) * Math.sqrt(Math.abs(v));
    }
  }
  /** Axis units → value. */
  private fromU(u: number) {
    switch (this.xScale) {
      case 'log': {
        const s = this.split;
        if (!s || u >= s.pStart) return 2 ** u;
        if (u >= s.z0 || s.nStart === null) return 0;
        return -(2 ** (s.nStart + s.z0 - u));
      }
      case 'linear': return u;
      case 'sqrt': return Math.sign(u) * u * u;
    }
  }
  /** Whether v has its own place on the axis (on the split log axis: not between a side's start and 0). */
  private onAxis(v: number) {
    const s = this.xScale === 'log' ? this.split : null;
    if (this.xScale === 'log' && !s) return v > 0;
    if (!s || v === 0) return true;
    return v > 0 ? Math.log2(v) >= s.pStart : s.nStart !== null && Math.log2(-v) >= s.nStart;
  }
  /** The value under canvas x. */
  private valueAt(x: number) {
    return this.fromU(this.uAt(x));
  }
  /**
   * The display window in axis units. On the log axis without zeros or negatives that is the
   * window log and false color use (logWindow), which starts at the smallest positive value when
   * the low is at or below 0; on the split log axis a low at or below 0 has a place of its own.
   */
  private winU(p: DisplayParams = this.display): [number, number] {
    return this.xScale === 'log' && !this.split ? logWindow(p) : [this.toU(p.lo), this.toU(p.hi)];
  }
  /** Smallest/largest view span and how far the view may go, in axis units. */
  private limits() {
    if (this.xScale === 'log') {
      // The split axis reaches left of the positive values: past EV_ORIGIN with denormals.
      const lo = Math.min(EV_ORIGIN, this.extent[0] - 2);
      return { min: MIN_SPAN, max: Math.max(MAX_SPAN, EV_END - lo), lo, hi: EV_END };
    }
    const e = this.extent[1] - this.extent[0];
    return { min: e * 1e-6, max: e * 3, lo: this.extent[0] - e, hi: this.extent[1] + e };
  }

  private focus: [number, number] = [-10, 10];
  /** The values in the image, which the display window stays inside; null when none is positive. */
  private bounds: DataBounds | null = null;

  dataBounds() {
    return this.bounds;
  }
  /** Smallest and largest positive value drawn, in any channel; `bounds` also has those only recorded. */
  private full: [number, number] | null = null;
  fullRange() {
    return this.full;
  }

  /** Prefix sums of channel k's positive bins, for percentiles. */
  cumFor(k: ChannelKey) {
    return this.dist[k]?.cum;
  }

  /** Zoom to the bulk of the data. Calling it again while already there shows everything. */
  fitView() {
    const tolerance = (this.focus[1] - this.focus[0]) * 1e-6;
    const atFocus = Math.abs(this.v0 - this.focus[0]) < tolerance && Math.abs(this.v1 - this.focus[1]) < tolerance;
    [this.v0, this.v1] = atFocus ? this.extent : this.focus;
    this.tooltip.hidden = true;
    this.emitHover();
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
      if (!this.width) return; // collapsed: drawn again when it gets its size back
      this.drawMain();
      this.drawOverview();
    });
  }

  // ---------- geometry ----------

  private get width() {
    return this.main.clientWidth;
  }
  private inView(u: number) {
    return u >= this.v0 && u <= this.v1;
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

  private setWindow(lo: number, hi: number) {
    if (!this.bounds && (Math.max(lo, hi) <= 0 || lo === hi)) return;
    this.cb.onWindow(Math.min(lo, hi), Math.max(lo, hi));
  }

  /**
   * Shifts the window by du axis units, keeping its span in axis units: a fixed number of stops on a
   * log axis, a fixed value difference on a linear one. Stops at the ends of the data.
   */
  private moveWindow(loU: number, hiU: number, du: number) {
    const d = this.bounds;
    if (!d) return;
    const a = this.toU(this.xScale === 'log' && !this.split ? d.minPos : d.floor), b = this.toU(d.max);
    const span = Math.min(hiU - loU, b - a);
    const lo = Math.min(Math.max(loU + du, a), b - span);
    this.setWindow(this.fromU(lo), this.fromU(lo + span));
  }

  // ---------- interaction: main ----------

  private bindMain() {
    const el = this.main;
    const local = (e: PointerEvent | WheelEvent) => {
      const r = el.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };

    const hitTest = (x: number, y: number, shift: boolean): Drag['kind'] => {
      const [loX, hiX] = this.winU().map((u) => this.xAt(u));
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
      const grab = isPanPress(e);
      if (e.button !== 0 && !grab) return;
      const { x, y } = local(e);
      const kind = grab ? 'pan' : hitTest(x, y, e.shiftKey);
      el.setPointerCapture(e.pointerId);
      switch (kind) {
        case 'pan': this.drag = { kind, startX: x, v0: this.v0, v1: this.v1 }; el.style.cursor = 'grabbing'; break;
        case 'move':
          this.drag = { kind, startU: this.uAt(x), loU: this.winU()[0], hiU: this.winU()[1] };
          el.style.cursor = 'grabbing';
          break;
        case 'select': this.drag = { kind, anchor: this.valueAt(x) }; break;
        default: this.drag = { kind: kind as 'lo' | 'hi' };
      }
    });

    el.addEventListener('pointermove', (e) => {
      const { x, y } = local(e);
      const d = this.drag;
      if (!d) {
        el.style.cursor = cursorFor[hitTest(x, y, e.shiftKey)];
      } else {
        const v = this.valueAt(x), { lo, hi } = this.display;
        switch (d.kind) {
          case 'pan': {
            const du = ((x - d.startX) / this.width) * (d.v1 - d.v0);
            this.setView(d.v0 - du, d.v1 - du);
            break;
          }
          // Each edge stops short of the other (the window's minimum width keeps the low below the high).
          case 'lo': this.setWindow(Math.min(v, hi / 2 ** MIN_WINDOW), hi); break;
          case 'hi': this.setWindow(lo, Math.max(v, lo > 0 ? lo * 2 ** MIN_WINDOW : 0)); break;
          case 'move': this.moveWindow(d.loU, d.hiU, this.uAt(x) - d.startU); break;
          case 'select': this.setWindow(d.anchor, v); break;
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
        const du = (e.deltaX / this.width) * span;
        this.setView(this.v0 + du, this.v1 + du);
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
    const h = (this.hovered = this.hoverX === null || !this.dist.L ? null : this.rangeAt(this.hoverX));
    if (!h) return this.cb.onHover(null);
    // In the zero column both ends are 0: [0, the smallest normal float) holds exactly 0.
    this.cb.onHover(Object.fromEntries(this.shownKeys().map((k) => {
      const [a, b] = this.channelRange(k, h);
      return [k, [a, a === 0 && b === 0 ? JUST_ABOVE_ZERO : b]];
    })));
  }

  /** The hovered range in channel k: its own step where it has one, else the common range. */
  private channelRange(k: ChannelKey, h: HoverRange): [number, number] {
    const j = h.bars?.[k], ex = this.dist[k]!.exact;
    return ex && j !== undefined ? [ex.lo[j], ex.hi[j]] : [h.lo, h.hi];
  }

  /**
   * The values the cursor stands for: the exact value (RAW DN) whose step is under it, else ±3 CSS
   * px, enough to see in the image. With binned channels that range is made of whole bins, so the
   * count is of real values, not a share of a bin; where one bin is wider than it, just that one.
   */
  private rangeAt(x: number): HoverRange {
    const steps = this.stepsAt(x);
    if (steps) return steps;
    const u = this.uAt(x), half = ((this.v1 - this.v0) / this.width) * 3;
    let u0 = u - half, u1 = u + half;
    const s = this.split;
    if (s) {
      // Stay on the cursor's side of the split axis: positive values, exactly 0, or negatives.
      if (u >= s.z0 && u < s.pStart) return { lo: 0, hi: 0 };
      if (u >= s.pStart) u0 = Math.max(u0, s.pStart);
      else u1 = Math.min(u1, s.z0 - 1e-9);
    }
    const lo = this.fromU(u0), hi = this.fromU(u1);
    if (this.shownKeys().every((k) => this.dist[k]!.exact)) return { lo, hi };
    const v = this.fromU(u), [c0, c1] = binEdges(v);
    if (c1 - c0 >= hi - lo) return { lo: c0, hi: c1, code: (Math.sign(v) * (Math.abs(c0) + Math.abs(c1))) / 2 };
    return { lo: binEdges(lo)[0], hi: binEdges(hi)[1] };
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
  private stepsAt(x: number): HoverRange | null {
    const u = this.uAt(x), c = this.fromU(u);
    const bars: HoverRange['bars'] = {}, steps: HoverRange = { bars, lo: Infinity, hi: -Infinity };
    for (const k of this.shownKeys()) {
      const ex = this.dist[k]?.exact;
      if (!ex) continue;
      const j = barAfter(ex, c);
      if (!this.onStep(ex, j, u)) continue;
      const [x0, x1] = this.barX(ex, j);
      if (x1 - x0 < 1) continue;
      bars[k] = j;
      steps.lo = Math.min(steps.lo, ex.lo[j]);
      steps.hi = Math.max(steps.hi, ex.hi[j]);
    }
    return Object.keys(bars).length ? steps : null;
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
      const grab = isPanPress(e);
      if (e.button !== 0 && !grab) return;
      const x = localX(e);
      el.setPointerCapture(e.pointerId);
      const kind = grab ? 'ov-pan' : hit(x);
      if (kind === 'ov-pan') {
        const a = xAt(this.v0), b = xAt(this.v1);
        if (!grab && (x < a || x > b)) {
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
        const du = ((x - d.startX) / W()) * (this.extent[1] - this.extent[0]);
        this.setView(d.v0 + du, d.v1 + du);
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
   * Values of channel k over [u0, u1), as drawn (see Distribution.drawnBelow), per axis unit (per
   * stop on the log axis) or per unit value (on Sqrt, see CountPer).
   */
  private density(k: CurveKey, u0: number, u1: number, per: CountPer = this.per) {
    const n = this.drawnU(k, u1) - this.drawnU(k, u0);
    return n / Math.max(1e-300, per === 'value' ? this.fromU(u1) - this.fromU(u0) : u1 - u0);
  }
  /** What the curve counts per: the Sqrt axis's choice; the other axes, per unit of the axis. */
  private get per(): CountPer {
    return this.xScale === 'sqrt' ? this.countPer : 'axis';
  }

  /**
   * Channel k's values drawn left of axis position u (see Distribution.drawnBelow). On the split
   * log axis zeros spread evenly over the zero column, and each side holds only its own sign,
   * though an exact value's step may reach across 0.
   */
  private drawnU(k: CurveKey, u: number) {
    const d = this.dist[k]!, s = this.split;
    if (!s) return d.drawnBelow(this.fromU(u));
    const st = this.stats[k]!;
    if (u < s.z0) return Math.min(d.drawnBelow(this.fromU(u)), st.neg);
    if (u < s.pStart) return st.neg + (st.zero * (u - s.z0)) / ZERO_W;
    // Binned data leaves zeros out of drawnBelow; exact data counts them in.
    const atOrBelow0 = d.exact ? st.zero : 0;
    return Math.max(d.drawnBelow(this.fromU(u)) - atOrBelow0, st.neg) + st.zero;
  }

  /**
   * Axis units an exact value's step spans. On the log axis a step reaching zero ends at half its
   * value; on the split log axis a zero's step is the zero column.
   */
  private stepU(ex: ExactDistribution, j: number): [number, number] {
    const v = ex.values[j];
    if (this.xScale === 'log') {
      const s = this.split;
      if (s && v === 0) return [s.z0, s.pStart];
      if (v > 0 && ex.lo[j] <= 0) return [this.toU(v / 2), this.toU(ex.hi[j])];
      if (v < 0 && ex.hi[j] >= 0) return [this.toU(ex.lo[j]), this.toU(v / 2)];
    }
    return [this.toU(ex.lo[j]), this.toU(ex.hi[j])];
  }
  /** Whether axis position u lies on exact value j's step. */
  private onStep(ex: ExactDistribution, j: number, u: number) {
    if (j >= ex.values.length || !this.onAxis(ex.values[j])) return false;
    const [a, b] = this.stepU(ex, j);
    return a <= u && u < b;
  }

  /**
   * Density drawn in the pixel column [u0, u1). Where an exact value's step is at least a column
   * wide, the column takes that step's mean density (count ÷ its width on the axis, or in value
   * per CountPer), so each step is flat and its edges vertical. Spread evenly in value, a step would slope on the log and
   * sqrt axes, and a column across an edge would average two steps into a notch.
   */
  private columnDensity(k: CurveKey, u0: number, u1: number) {
    const ex = this.dist[k]!.exact;
    if (!ex) return this.density(k, u0, u1);
    const n = ex.values.length, cu = u1 - u0;
    const wide = (j: number) => {
      const [a, b] = this.stepU(ex, j);
      return b - a >= cu;
    };
    const um = (u0 + u1) / 2;
    const j = barAfter(ex, this.fromU(um));
    const on = this.onStep(ex, j, um);
    if (on && wide(j)) {
      const [a, b] = this.stepU(ex, j);
      return (ex.cum[j + 1] - ex.cum[j]) / (this.per === 'value' ? ex.hi[j] - ex.lo[j] : b - a);
    }
    if (!on) {
      // Between values: empty, unless a step too narrow to own a column reaches in.
      const v0 = this.fromU(u0), v1 = this.fromU(u1);
      const left = j > 0 && ex.hi[j - 1] > v0 && !wide(j - 1);
      const right = j < n && ex.lo[j] < v1 && !wide(j);
      if (!left && !right) return 0;
    }
    return this.density(k, u0, u1);
  }

  /**
   * The Log₂ axis's grid, at any zoom, as on a log plot: labels mark where each run of unlabeled
   * ticks starts and ends, and between two labels the unlabeled ticks step evenly in value, so they
   * bunch up toward the upper label and start over there (1, then 2 … 9, then 10).
   *
   * Labels, in label units (the value; RAW: DN above black, so they read black + 10, 20, 50 … DN):
   * each decade splits at 1, 2 and 5, and each part steps by 1, 0.5, 0.2, 0.1 … × the decade, the
   * finest whose labels near the top of the part (or of the view) stay LABEL_PX apart. Decades too
   * narrow for 1, 2 and 5 are labeled alone, every 1, 2, 4 … decades. Between two labels: the
   * finest round step (… 1, 0.5, 0.2 …, dividing the gap and the lower label) whose ticks below
   * the upper label stay MINOR_PX apart; between labels decades apart, each decade between them.
   * RAW: whole DN only. The negative side of a split axis mirrors the positive one.
   */
  private logGrid(w: number): { labels: { v: number; major: boolean }[]; minors: { v: number; decade: boolean }[] } {
    const LABEL_PX = 64, MINOR_PX = 5;
    const raw = rawReadout();
    const unit = raw ? raw.range : 1; // label units per value
    const pxPerStop = w / (this.v1 - this.v0);
    const pxPerDecade = pxPerStop * Math.log2(10);
    const gap = (lo: number, hi: number) => Math.log2(hi / lo) * pxPerStop;
    const clean = (x: number) => Number(x.toPrecision(12));
    const whole = (x: number) => Math.abs(x - Math.round(x)) < 1e-6;
    // Mantissa steps: 1, 0.5, 0.2, 0.1, 0.05 …
    const stepAt = (j: number) => [1, 0.5, 0.2][j % 3] * 10 ** -Math.floor(j / 3);
    const startsLabeled = gap(1, 2) >= LABEL_PX; // 1, 2 and 5 × every decade
    const every = startsLabeled ? 1 : [1, 2, 4, 8, 16, 32].find((n) => n * pxPerDecade >= LABEL_PX) ?? 64;
    const labels: { v: number; major: boolean }[] = [];
    const minors: { v: number; decade: boolean }[] = [];
    const s = this.split;
    // Each side's visible range in log2 of the magnitude (value units), as for the bins.
    const sides: [number, number, number][] = [[s ? Math.max(this.v0, s.pStart) : this.v0, this.v1, 1]];
    if (s && s.nStart !== null && this.v0 < s.z0) {
      sides.push([s.nStart + Math.max(0, s.z0 - this.v1), s.nStart + (s.z0 - this.v0), -1]);
    }
    for (const [lo2, hi2, sign] of sides) {
      const mLo = 2 ** lo2 * unit, mHi = 2 ** hi2 * unit; // visible magnitudes, in label units
      // Labels, reaching one past each end of the view so the ticks between them reach its edges.
      const ls: number[] = [];
      const k0 = Math.floor(Math.log10(mLo)), k1 = Math.floor(Math.log10(mHi));
      for (let k = k0 - every; k <= k1 + every; k++) {
        const dec = 10 ** k;
        if (!startsLabeled) {
          if (((k % every) + every) % every === 0) ls.push(dec);
          continue;
        }
        for (const [a, b] of [[1, 2], [2, 5], [5, 10]]) {
          ls.push(clean(a * dec));
          if (b * dec <= mLo || a * dec >= mHi) continue;
          const top = Math.min(b, mHi / dec);
          let sLabel = 0;
          for (let j = 0; j < 60; j++) {
            const st = stepAt(j);
            if (st >= b - a) continue;
            if ((raw && st * dec < 1 - 1e-9) || gap(top - st, top) < LABEL_PX) break;
            sLabel = st;
          }
          if (!sLabel) continue;
          const n = Math.round((b - a) / sLabel);
          const i0 = Math.max(1, Math.floor((mLo / dec - a) / sLabel)), i1 = Math.min(n - 1, Math.ceil((mHi / dec - a) / sLabel));
          for (let i = i0; i <= i1; i++) ls.push(clean((a + i * sLabel) * dec));
        }
      }
      const sorted = [...new Set(ls.filter((l) => !raw || whole(l)))].sort((x, y) => x - y);
      const at = (l: number) => (sign * l) / unit;
      for (const l of sorted) labels.push({ v: at(l), major: l === 1 });
      // Between each two labels.
      for (let p = 0; p + 1 < sorted.length; p++) {
        const l0 = sorted[p], l1 = sorted[p + 1];
        if (l1 <= mLo || l0 >= mHi) continue;
        if (l1 / l0 > 10 + 1e-9) {
          if (pxPerDecade >= MINOR_PX) {
            for (let d = 10 ** Math.round(Math.log10(l0)) * 10; d < l1 * (1 - 1e-9); d = clean(d * 10)) minors.push({ v: at(d), decade: true });
          }
          continue;
        }
        const span = l1 - l0;
        let st = 0;
        for (let e = Math.floor(Math.log10(span)); e > Math.floor(Math.log10(span)) - 15; e--) {
          let done = false;
          for (const c of [5, 2, 1]) {
            const t = c * 10 ** e;
            if (t >= span * (1 - 1e-9)) continue;
            if ((raw && t < 1 - 1e-9) || gap(l1 - t, l1) < MINOR_PX) { done = true; break; }
            if (whole(span / t) && whole(l0 / t)) st = t;
          }
          if (done) break;
        }
        if (!st) continue;
        // Only the ticks in view: zoomed far in, a gap between labels can hold far more.
        const n = Math.round(span / st);
        const i0 = Math.max(1, Math.floor((mLo - l0) / st)), i1 = Math.min(n - 1, Math.ceil((mHi - l0) / st));
        for (let i = i0; i <= i1; i++) minors.push({ v: at(clean(l0 + i * st)), decade: false });
      }
    }
    return { labels, minors };
  }

  /**
   * Labeled axis ticks as values. Log₂: see logGrid. Lin and Sqrt: round numbers in what the label
   * shows (RAW: green DN, which are whole numbers, else the value).
   */
  private ticks(w: number): { v: number; major: boolean; fine?: boolean }[] {
    if (this.xScale === 'log') {
      const out = this.logGrid(w).labels.filter((t) => this.onAxis(t.v) && this.inView(this.toU(t.v)));
      if (this.split) {
        if (this.inView(this.toU(0))) out.push({ v: 0, major: true });
        // Keep the labels next to 0 clear of its own.
        const zx = this.xAt(this.toU(0));
        return out.filter((t) => t.v === 0 || Math.abs(this.xAt(this.toU(t.v)) - zx) >= 56);
      }
      return out;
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
      // Square root: spacing varies, so round closely spaced positions to local round numbers;
      // the overlap pass below thins them out.
      for (let x = 0; x <= w; x += GAP / 3) {
        const step = nice(Math.abs(lAtX(x + GAP) - lAtX(x)) / 2);
        ls.push(Math.round(lAtX(x) / step) * step);
      }
    }
    ls.push(toL(0)); // zero: black for RAW
    const ticks: { v: number; major: boolean; fine: boolean; x: number }[] = [];
    for (const l of [...new Set(ls)]) {
      const v = fromL(l);
      if (!this.onAxis(v)) continue;
      const x = this.xAt(this.toU(v));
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

  /**
   * Unlabeled ticks between the labeled ones, so the grid shows the axis's shape the way a log
   * plot's 2…9 per decade does. Log₂: even steps of value between two labels, bunching toward the
   * upper one (labels a stop apart: 1.125, 1.25 … 1.875 × the lower one). Otherwise a round step,
   * a fourth or a fifth of the labels' (RAW: whole DN), which on Sqrt spreads out near 0.
   */
  private minorTicks(w: number, major: { v: number }[]): { x: number; decade: boolean }[] {
    const raw = rawReadout();
    const xs: { x: number; decade: boolean }[] = [];
    const push = (v: number, decade = false) => {
      if (!this.onAxis(v)) return;
      const x = this.xAt(this.toU(v));
      if (x >= 0 && x <= w) xs.push({ x, decade });
    };
    if (this.xScale === 'log') {
      for (const t of this.logGrid(w).minors) push(t.v, t.decade);
    } else if (major.length >= 2) {
      const toL = (v: number) => (raw ? raw.black + v * raw.range : v);
      const fromL = (l: number) => (raw ? (l - raw.black) / raw.range : l);
      const ls = major.map((t) => toL(t.v));
      const ends = [toL(this.fromU(this.uAt(0))), toL(this.fromU(this.uAt(w)))];
      for (let i = 0; i <= ls.length; i++) {
        // Between labels i-1 and i; past the first and last, with their neighbor's step.
        const g = Math.min(Math.max(i, 1), ls.length - 1);
        const d = ls[g] - ls[g - 1];
        const p = 10 ** Math.floor(Math.log10(d / 4));
        let ms = [5, 2, 1].map((m) => m * p).find((m) => m <= d / 4 * (1 + 1e-9))!;
        if (raw) ms = Math.max(1, Math.round(ms));
        if (!(ms < d)) continue;
        const l0 = i === 0 ? ends[0] : ls[i - 1], l1 = i === ls.length ? ends[1] : ls[i];
        for (let k = Math.ceil(l0 / ms - 1e-9); k * ms < l1 - ms * 1e-6; k++) {
          const l = k * ms;
          if (Math.abs(l - l0) > ms * 1e-6) push(fromL(l));
        }
      }
    }
    // Drop ticks closer than 3 px to a label's or to one already kept.
    const taken = major.map((t) => this.xAt(this.toU(t.v)));
    xs.sort((a, b) => a.x - b.x);
    const out: typeof xs = [];
    for (const t of xs) {
      if (taken.some((x) => Math.abs(x - t.x) < 3) || (out.length && t.x - out[out.length - 1].x < 3)) continue;
      out.push(t);
    }
    return out;
  }

  /**
   * The y grid, as a share of the peak (the tallest column of the curves drawn). Lin: every 10 %,
   * labeled every 20 %. Sqrt and Log: 1…9 × each power of ten, like a log plot's ticks, while a
   * decade's ticks are 4 px or more apart; labels go on 1, then 5, then 2 × a power of ten where
   * there is room.
   */
  private yGrid(max: number, one: number, top: number, bottom: number): { y: number; decade: boolean; label?: string }[] {
    if (!(max > 0)) return [];
    const yOf = (f: number) => bottom - this.yMap(f * max, max, one) * (bottom - top - 4);
    const lines: { f: number; prio: number }[] = [];
    if (this.yScale === 'linear') {
      for (let i = 1; i <= 10; i++) lines.push({ f: i / 10, prio: i % 2 ? 9 : 0 });
    } else {
      lines.push({ f: 1, prio: 0 });
      for (let k = 1; k <= 12; k++) {
        const d = 10 ** -k;
        if (bottom - yOf(d) < 4) break;
        const dense = yOf(9 * d) - yOf(10 * d) >= 4;
        for (let m = 1; m <= 9; m++) {
          if (m === 1 || dense) lines.push({ f: m * d, prio: m === 1 ? 0 : m === 5 ? 1 : m === 2 ? 2 : 9 });
        }
      }
    }
    const out = lines.map(({ f, prio }) => ({ y: yOf(f), f, prio, decade: this.yScale !== 'linear' && prio === 0, label: undefined as string | undefined }));
    // Labels sit above their line, clear of the scale name at the top and of each other.
    const labeled: number[] = [];
    for (const prio of [0, 1, 2]) {
      for (const t of out) {
        if (t.prio !== prio || t.y - 12 < top + 16 || labeled.some((y) => Math.abs(y - t.y) < 13)) continue;
        const pct = t.f * 100;
        t.label = pct >= 0.00099 ? `${+pct.toPrecision(3)}%` : `${pct.toExponential(0)}%`;
        labeled.push(t.y);
      }
    }
    return out;
  }

  /**
   * The Log count's unit: the density of a single value, spread over one pixel column, or over one
   * step (half-float code, raw DN) where that is wider; both at the end of the view farthest from
   * 0, where they cover the most. Heights are log₁₀(1 + density ÷ this), so one value stands just
   * above the baseline whatever the x axis's unit is.
   */
  private oneValue(keys: ChannelKey[]) {
    const { v0, v1 } = this, cu = (v1 - v0) / Math.max(1, Math.round(this.width * (window.devicePixelRatio || 1)));
    const right = Math.abs(this.fromU(v1)) >= Math.abs(this.fromU(v0));
    const size = (a: number, b: number) => (this.per === 'value' ? this.fromU(b) - this.fromU(a) : b - a);
    const col = right ? size(v1 - cu, v1) : size(v0, v0 + cu);
    const end = this.fromU(right ? v1 - cu / 2 : v0 + cu / 2);
    let unit = Infinity;
    for (const k of keys) {
      const ex = this.dist[k]!.exact;
      let step = 0;
      if (ex?.values.length) {
        const [a, b] = this.stepU(ex, Math.min(ex.values.length - 1, barAfter(ex, end)));
        step = size(a, b);
      } else if (end !== 0) {
        const [a, b] = binEdges(end);
        step = size(this.toU(a), this.toU(b));
      }
      const wide = Math.max(col, Number.isFinite(step) ? step : 0);
      unit = Math.min(unit, this.total / this.totals[k]! / wide);
    }
    return unit;
  }

  /** Height (0..1) of density d; `one` is the Log count's unit (see oneValue). */
  private yMap(d: number, max: number, one: number) {
    if (max <= 0) return 0;
    switch (this.yScale) {
      case 'linear': return d / max;
      case 'sqrt': return Math.sqrt(d / max);
      case 'log': return Math.log1p(d / one) / Math.log1p(max / one);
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
    if (!this.dist.L || !p) return;

    // Window lane: what each value turns into on screen.
    this.drawLane(g, w, p);

    // Grid + ticks; the brighter line marks the origin (log: the grid origin, else zero / black).
    g.font = '11px ui-monospace, SFMono-Regular, Menlo, monospace';
    g.textAlign = 'center';
    g.textBaseline = 'top';
    g.lineWidth = 1;
    // Labels strong (the origin, 1 or 1 DN above black, or 0 on the other axes, brightest);
    // unlabeled ticks faint, except decades between labels that are decades apart.
    const ticks = this.ticks(w);
    const line = (x: number, lineA: number, markLen: number, markA: number) => {
      g.strokeStyle = `rgba(255,255,255,${lineA})`;
      g.beginPath();
      g.moveTo(x, plotTop);
      g.lineTo(x, plotBottom);
      g.stroke();
      g.strokeStyle = `rgba(255,255,255,${markA})`;
      g.beginPath();
      g.moveTo(x, plotBottom);
      g.lineTo(x, plotBottom + markLen);
      g.stroke();
    };
    for (const m of this.minorTicks(w, ticks)) {
      line(Math.round(m.x) + 0.5, m.decade ? 0.12 : 0.06, m.decade ? 5 : 3, m.decade ? 0.6 : 0.4);
    }
    // A label near an edge moves inside it: cut off, "1.40e-4" would read ".40e-4".
    const label = (s: string, x: number, y: number) => {
      const half = g.measureText(s).width / 2 + 2;
      g.fillText(s, Math.max(half, Math.min(w - half, x)), y);
    };
    for (const t of ticks) {
      const x = Math.round(this.xAt(this.toU(t.v))) + 0.5;
      line(x, t.major ? 0.32 : 0.2, 7, 0.85);
      g.fillStyle = 'rgba(235,235,235,0.95)';
      if (SHOW_STOPS && t.v > 0) {
        label(fmtStops(Math.log2(t.v), t.fine ? 3 : 0), x, plotBottom + 8);
        g.fillStyle = 'rgba(160,160,160,0.75)';
        label(fmtLinear(t.v), x, plotBottom + 20);
      } else if (rawReadout()) {
        // RAW: DN (green), and below it the ratio to the white level.
        label(this.dnTick(t.v), x, plotBottom + 8);
        g.fillStyle = 'rgba(160,160,160,0.75)';
        label(fmtValue(t.v), x, plotBottom + 20);
      } else {
        label(fmtTick(t.v), x, plotBottom + 8);
      }
    }

    // Split log axis: the zero column, and a break on each side of it (no finite distance from 0
    // to any value on a log axis).
    if (this.split) this.drawZeroColumn(g, plotTop, plotBottom);

    // Histogram curves: compute densities per device pixel column, from prefix sums, so a column
    // spanning many bins sums them all exactly, and one inside a bin takes its share of it.
    // A bin (one half-float code) or an exact value (RAW DN, spread over its one-integer-wide
    // bar) wider than a column reads as one flat step.
    const cols = Math.max(1, Math.round(w * dpr));
    const keys = this.shownKeys();
    const densities = (k: CurveKey, total: number) => {
      const arr = new Float64Array(cols);
      for (let c = 0; c < cols; c++) {
        const u0 = this.v0 + (c / cols) * (this.v1 - this.v0);
        const u1 = this.v0 + ((c + 1) / cols) * (this.v1 - this.v0);
        // Each channel as a share of its own values, so photosite channels compare fairly.
        arr[c] = this.columnDensity(k, u0, u1) * (this.total / total);
      }
      return arr;
    };
    const top = (curves: Partial<Record<ChannelKey, Float64Array>>) =>
      Object.values(curves).reduce((m, arr) => arr.reduce((a, b) => Math.max(a, b), m), 0);
    const dens: Partial<Record<ChannelKey, Float64Array>> = {}, recorded: typeof dens = {};
    for (const k of keys) {
      dens[k] = densities(k, this.totals[k]!);
      if (this.dist[recordedKey(k)]) recorded[k] = densities(recordedKey(k), this.totals[k]!);
    }
    // What is drawn sets the height. The recorded values can pile up where channels clip: cut off at the
    // top, that pile doesn't flatten everything else.
    const max = top(dens) || top(recorded);
    const one = this.oneValue(keys);
    // Y grid (behind the curves; its labels go on top at the end).
    const yGrid = this.yGrid(max, one, plotTop, plotBottom);
    for (const t of yGrid) {
      const y = Math.round(t.y) + 0.5;
      g.strokeStyle = `rgba(255,255,255,${t.decade ? 0.2 : t.label ? 0.09 : 0.04})`;
      g.beginPath();
      g.moveTo(0, y);
      g.lineTo(w, y);
      g.stroke();
      g.strokeStyle = `rgba(255,255,255,${t.decade ? 0.85 : t.label ? 0.6 : 0.35})`;
      g.beginPath();
      g.moveTo(0, y);
      g.lineTo(t.decade ? 7 : t.label ? 5 : 3, y);
      g.stroke();
    }
    const yAt = (d: number) => Math.max(plotTop, plotBottom - this.yMap(d, max, one) * (plotH - 4));
    for (const k of keys) {
      const arr = recorded[k];
      if (!arr) continue;
      g.beginPath();
      for (let c = 0; c < cols; c++) {
        // Only where there are values: along the bottom it would read as a second axis.
        if (!arr[c]) {
          if (arr[c - 1]) g.lineTo(c / dpr, plotBottom);
          continue;
        }
        if (!arr[c - 1]) g.moveTo(c / dpr, plotBottom);
        g.lineTo(c / dpr, yAt(arr[c]));
        g.lineTo((c + 1) / dpr, yAt(arr[c]));
      }
      g.strokeStyle = CHANNEL_STYLE[k].recorded;
      g.lineWidth = 1;
      g.stroke();
    }
    for (const k of keys) {
      const arr = dens[k]!;
      const style = CHANNEL_STYLE[k];
      g.beginPath();
      g.moveTo(0, plotBottom);
      for (let c = 0; c < cols; c++) {
        const y = yAt(arr[c]);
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
    const [loX, hiX] = this.winU(p).map((u) => this.xAt(u));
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
    for (const m of [...this.markers].sort((a, b) => a.value - b.value)) {
      const x = Math.round(this.xAt(this.toU(m.value))) + 0.5;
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
      // Clear of the count axis's labels at the left edge.
      const x0 = right ? x - 3 - tw : Math.max(44, x + 3);
      let row = rowEnds.findIndex((end) => end < x0 - 4);
      if (row < 0) row = rowEnds.length;
      rowEnds[row] = x0 + tw;
      g.textAlign = 'left';
      g.fillText(m.label, x0, plotTop + 18 + 12 * row);
    }
    g.font = '11px ui-monospace, SFMono-Regular, Menlo, monospace';

    // Probe markers: where the hovered image pixel sits. A value the plot can't show (at or below
    // 0 on a log axis without a zero column, or outside the view) gets a label at that edge instead, so no channel
    // goes missing.
    if (this.probe) {
      const off: { k: ChannelKey; v: number; left: boolean }[] = [];
      for (const k of ['L', 'R', 'G', 'B'] as ChannelKey[]) {
        const v = this.probe[k];
        if (v === undefined || !Number.isFinite(v)) continue;
        const x = this.xScale === 'log' && !this.split && !(v > 0) ? -Infinity : this.xAt(this.toU(v));
        if (x < 0 || x > w) {
          off.push({ k, v, left: x < 0 });
          continue;
        }
        g.strokeStyle = CHANNEL_STYLE[k].stroke;
        g.lineWidth = k === 'L' ? 2 : 1.5;
        g.setLineDash(k === 'L' ? [] : [3, 3]);
        g.beginPath();
        g.moveTo(x, plotTop);
        g.lineTo(x, plotBottom);
        g.stroke();
        g.setLineDash([]);
      }
      g.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
      g.textBaseline = 'top';
      const rows = { left: 0, right: 0 };
      for (const { k, v, left } of off) {
        const name = k === 'L' ? this.lName : k;
        const why = this.xScale === 'log' && !this.split && !(v > 0) ? ', not on log₂' : '';
        const text = left ? `◀ ${name} ${fmtValue(v)}${why}` : `${name} ${fmtValue(v)} ▶`;
        const tw = g.measureText(text).width;
        const x0 = left ? 3 : w - 3 - tw - 6, y0 = plotBottom - 16 - 13 * rows[left ? 'left' : 'right']++;
        g.fillStyle = 'rgba(0,0,0,0.7)';
        g.fillRect(x0, y0, tw + 6, 12);
        g.fillStyle = CHANNEL_STYLE[k].stroke;
        g.textAlign = 'left';
        g.fillText(text, x0 + 3, y0 + 1);
      }
      g.font = '11px ui-monospace, SFMono-Regular, Menlo, monospace';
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

    // Y-axis tick labels, scale name and special-value counters.
    g.textAlign = 'left';
    g.textBaseline = 'bottom';
    g.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
    for (const t of yGrid) {
      if (!t.label) continue;
      const tw = g.measureText(t.label).width;
      g.fillStyle = 'rgba(22,24,28,0.6)';
      g.fillRect(6, t.y - 12, tw + 4, 11);
      g.fillStyle = 'rgba(200,200,200,0.75)';
      g.fillText(t.label, 8, t.y - 1);
    }
    g.font = '11px ui-monospace, SFMono-Regular, Menlo, monospace';
    g.textBaseline = 'top';
    g.fillStyle = 'rgba(200,200,200,0.7)';
    const peakPct = (max / this.total) * 100; // per stop on the log axis
    const peak = `peak ${peakPct < 0.01 ? peakPct.toExponential(1) : peakPct.toPrecision(3)}% / stop · `;
    // RAW: say what the x labels are, since there are two rows of them (or a scale that isn't DN).
    const gn = rawRefName();
    const xUnit = rawReadout() ? ` · x: ${gn} DN${this.xScale === 'log' ? ' above black' : ''}, × ${gn} white` : gn ? ` · x: × ${gn} white` : '';
    const per = this.per === 'value' ? ' per value' : '';
    g.fillText(`${SHOW_STOPS && !per ? peak : ''}${this.yScale}${per} · y: % of peak${xUnit}${Object.keys(recorded).length ? ' · thin line: as recorded' : ''}`, 6, plotTop + 4);
    // Special values, counted in the curves shown: named and in their colors when there are several.
    const specials: [string, 'zero' | 'neg' | 'nan' | 'inf', readonly number[]][] = [
      [rawReadout() ? 'at black' : 'zero', 'zero', CLIP_COLORS.under],
      [this.negLabel, 'neg', CLIP_COLORS.negative],
      ['NaN', 'nan', CLIP_COLORS.nan],
      ['Inf', 'inf', CLIP_COLORS.nan],
    ];
    const runs: { text: string; color: string }[] = [];
    for (const [label, key, col] of specials) {
      if (!keys.some((k) => this.stats[k]![key])) continue;
      runs.push({ text: `${runs.length ? '  ' : ''}${label}`, color: `rgb(${col.map((c) => Math.round(c * 255)).join(',')})` });
      for (const k of keys) {
        const n = this.stats[k]![key];
        if (n) runs.push({ text: ` ${keys.length > 1 ? `${k === 'L' ? this.lName : k} ` : ''}${fmtCount(n)}`, color: keys.length > 1 ? CHANNEL_STYLE[k].stroke : runs[runs.length - 1].color });
      }
    }
    g.textAlign = 'left';
    let tx = w - 6 - runs.reduce((n, t) => n + g.measureText(t.text).width, 0);
    for (const t of runs) {
      g.fillStyle = t.color;
      g.fillText(t.text, tx, plotTop + 4);
      tx += g.measureText(t.text).width;
    }
  }

  /**
   * A RAW tick's DN: the raw integer on Lin and Sqrt. Log₂ is a log of the DN above black, so its
   * ticks are round there and are labeled so (+10, +20, +50 …): black is rarely a whole number.
   */
  private dnTick(v: number) {
    if (v === 0) return 'black';
    if (this.xScale !== 'log') return fmtLinear(v);
    const d = v * rawReadout()!.range;
    return `${d < 0 ? '−' : '+'}${fmtDn(Math.abs(d))}`;
  }

  private drawZeroColumn(g: CanvasRenderingContext2D, top: number, bottom: number) {
    const s = this.split!;
    const x0 = this.xAt(s.z0), x1 = this.xAt(s.pStart);
    g.fillStyle = 'rgba(255,255,255,0.035)';
    g.fillRect(x0, top, x1 - x0, bottom - top);
    g.strokeStyle = 'rgba(255,255,255,0.35)';
    g.lineWidth = 1;
    for (const x of [x0, x1]) {
      // Two slanted strokes across the axis line, the usual mark for a broken axis.
      g.beginPath();
      for (const dx of [-2, 2]) {
        g.moveTo(x + dx - 3, bottom + 5);
        g.lineTo(x + dx + 3, bottom - 5);
      }
      g.stroke();
      g.setLineDash([1, 4]);
      g.beginPath();
      g.moveTo(Math.round(x) + 0.5, top);
      g.lineTo(Math.round(x) + 0.5, bottom);
      g.stroke();
      g.setLineDash([]);
    }
  }

  private drawLane(g: CanvasRenderingContext2D, w: number, p: DisplayParams) {
    const lut = colormapLut(p.mode === 'false' ? p.colormap : 'gray');
    const img = g.createImageData(Math.max(1, Math.round(w)), 1);
    for (let x = 0; x < img.width; x++) {
      const { mark, level } = valueToDisplay(this.valueAt(x + 0.5), p);
      let rgb: readonly number[];
      if (mark && p.clip) rgb = CLIP_COLORS[mark].map((c) => c * 0.6);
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
    const [loX, hiX] = this.winU(p).map((u) => this.xAt(u));
    const label = fmtRange(p.lo, p.hi);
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
    if (!this.dist.L || !this.display) return;
    const [e0, e1] = this.extent;
    const xAt = (u: number) => ((u - e0) / (e1 - e0)) * w;
    const cols = Math.max(1, Math.round(w));
    // The outline of the curves shown above, each as a share of its own values.
    const arr = new Float64Array(cols);
    let max = 0;
    for (const k of this.shownKeys()) {
      const share = this.total / this.totals[k]!;
      for (let c = 0; c < cols; c++) {
        arr[c] = Math.max(arr[c], this.columnDensity(k, e0 + (c / cols) * (e1 - e0), e0 + ((c + 1) / cols) * (e1 - e0)) * share);
        max = Math.max(max, arr[c]);
      }
    }
    g.fillStyle = 'rgba(200,200,200,0.45)';
    for (let c = 0; c < cols; c++) {
      const y = Math.sqrt(arr[c] / (max || 1)) * (h - 4);
      g.fillRect(c, h - y, 1, y);
    }
    // Display window.
    g.fillStyle = 'rgba(255,176,46,0.16)';
    const [lx, hx] = this.winU().map(xAt);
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
    if (this.drag || this.hoverX === null || y < LANE || !this.dist.L) {
      tip.hidden = true;
      return;
    }
    const u = this.uAt(x), v = this.fromU(u);
    const halfU = ((this.v1 - this.v0) / this.width) * 3;
    const h = (this.hovered ??= this.rangeAt(x)), { lo: a, hi: b, bars: steps } = h;
    const raw = rawReadout();
    const gn = rawRefName();
    const white = gn ? ` × ${gn} white` : '';
    let head: string;
    if (steps) {
      // The hovered value itself (or values, when channels on different scales differ).
      const vs = (Object.entries(steps) as [ChannelKey, number][]).map(([k, j]) => this.dist[k]!.exact!.values[j]);
      const v0 = Math.min(...vs), v1 = Math.max(...vs);
      const dn = (w: number) => (raw ? fmtDn(raw.black + w * raw.range) : '');
      head = v0 === v1
        ? `<b>${fmtValue(v0)}</b>${white}${raw ? ` · ${gn} DN ${dn(v0)}` : ''}`
        : `<b>${fmtValue(v0)} – ${fmtValue(v1)}</b>${white}${raw ? ` · ${gn} DN ${dn(v0)} – ${dn(v1)}` : ''}`;
    } else if (SHOW_STOPS && v > 0) head = `<b>${fmtLevel(v)}</b> · ${fmtLinear(v)}`;
    else if (raw) {
      // Position on the axis: the value, and the green DN codes the hovered range spans.
      const d0 = Math.ceil(raw.black + a * raw.range - 1e-9), d1 = Math.ceil(raw.black + b * raw.range - 1e-9) - 1;
      const span = d1 < d0 ? `between ${gn} codes` : d1 === d0 ? `${gn} DN ${d0}` : `${gn} DN ${d0}–${d1}`;
      head = `<b>${fmtValue(v)}</b>${white} · ${span}`;
    } else if (h.code !== undefined) head = `<b>${fmtTick(h.code)}</b>${white} · one half-float code`;
    else if (a === b) head = `<b>${fmtValue(v)}</b>${white}`;
    else head = `<b>${fmtValue(v)}</b>${white} · ${fmtSpan(a, b)}`;
    const lines = [head];
    for (const k of this.shownKeys()) {
      const st = this.stats[k]!;
      const total = this.totals[k]!;
      const dist = this.dist[k]!, ex = dist.exact, bar = steps?.[k];
      const [ka, kb] = this.channelRange(k, h);
      const perStop = (this.density(k, u - halfU, u + halfU, 'axis') / total) * 100;
      const below = (dist.below(ka) / total) * 100;
      const density = SHOW_STOPS && this.xScale === 'log' ? `${perStop.toPrecision(3)}%/stop · ` : '';
      const pctBelow = `${below.toFixed(below > 99.99 && below < 100 ? 4 : 2)}%`;
      // What lies in the range (the pixels highlighted) and above it, so a single pixel shows. The
      // zero column's range is [0, 0]: the values that are exactly 0.
      const at = ka === kb ? st.zero : Math.round(dist.below(kb) - dist.below(ka));
      const above = Math.round(st.pos + st.zero + st.neg - dist.below(ka)) - at;
      // Exact channels name their own raw integer.
      const src = bar === undefined ? [] : ex?.sources?.[bar] ?? [];
      const one = src.every((d) => d.dn === src[0].dn);
      // Where G and G2 photosites share the channel, say which one this step comes from.
      const cells = this.mixedCells[k] ? `${[...new Set(src.map((d) => d.cell))].join(', ')} ` : '';
      const dn = !src.length ? '' : one ? `${cells}DN ${src[0].dn} · ` : `${src.map((d) => `${d.cell} DN ${d.dn}`).join(' · ')} · `;
      lines.push(`<span class="k k${k}">${k === 'L' ? escapeHtml(this.lName) : k}</span> ${dn}${density}${pctBelow} below · ${at.toLocaleString()} here · ${above.toLocaleString()} above`);
      const rec = this.dist[recordedKey(k)], rst = this.stats[recordedKey(k)];
      if (rec && rst) {
        const was = ka === kb ? rst.zero : Math.round(rec.below(kb) - rec.below(ka));
        if (was !== at) lines.push(`<span class="k k${k}"></span> <span class="ev">as recorded: ${was.toLocaleString()} here</span>`);
      }
    }
    const near = this.markers.filter((m) => Math.abs(this.xAt(this.toU(m.value)) - x) <= 4);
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

/**
 * The split log axis: the positive side keeps its start (pStart, a stop below half the smallest
 * positive value); the zero column goes left of it; the negative side, when there is one, starts a
 * stop below half the magnitude nearest 0.
 */
function splitLayout(pStart: number, nearNeg: number): SplitLog {
  return {
    pStart,
    z0: pStart - ZERO_W,
    nStart: Number.isFinite(nearNeg) ? Math.max(EV_ORIGIN, Math.floor(Math.log2(nearNeg)) - 1) : null,
  };
}

/** Magnitude of a channel's negative value nearest 0; Infinity when it has none. */
function nearestNegative(h: ChannelHistogram): number {
  if (!h.stats.neg) return Infinity;
  if (h.exact) {
    const vs = h.exact.values;
    let i = 0;
    while (i < vs.length && vs[i] < 0) i++;
    return -vs[i - 1];
  }
  // The first used bin by magnitude: the half-float code it holds.
  const i = h.negBins ? h.negBins.findIndex((n) => n > 0) : -1;
  if (i < 0) return -h.stats.minNeg; // no bins kept: only the most negative is known
  return binCode(i);
}

/** A range of values, with as many digits as it takes to tell its ends apart. */
function fmtSpan(a: number, b: number) {
  for (let p = 4; p < 12; p++) {
    const [x, y] = [a, b].map((v) => String(Number(v.toPrecision(p))));
    if (x !== y) return `${x} – ${y}`.replace(/e\+/g, 'e');
  }
  return fmtValue(a);
}

function fmtCount(n: number) {
  if (n < 1000) return String(n);
  if (n < 1e6) return `${(n / 1000).toFixed(1)}k`;
  return `${(n / 1e6).toFixed(2)}M`;
}

/** A tick's value in full (fmtValue keeps 4 digits, too few for ticks far zoomed in): 0.25, 1.0005e5. */
function fmtTick(v: number) {
  const a = Math.abs(v);
  if (a === 0 || (a >= 1e-3 && a < 1e5)) return String(Number(v.toPrecision(10)));
  return Number(v.toPrecision(10)).toExponential().replace('e+', 'e');
}
