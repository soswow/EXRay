/** The collapsible gamut diagram of the color picker: the spectral locus, gamut triangles, and a pixel or an area on them. */
import { CLIP_COLORS, srgbEncode } from './display';
import { chromaticity, DIAGRAMS, FRAMES, GAMUTS, holds, LOCUS_START, LOCUS_STEP, LOCUS_XY, nearestIn709, rgbOfXy, uvToXy, xyToUv, type Cloud, type Diagram, type Gamut, type GamutId } from './gamut';

export interface GamutContent {
  /** Why there is nothing to place on the diagram; it is then left out. */
  none?: string;
  /** The pixel, or an area's mean, in linear Rec.709. */
  color?: number[] | null;
  cloud?: Cloud | null;
  /** The file's own gamut: one of GAMUTS, or drawn as a fourth triangle. */
  file?: Gamut | null;
  /** HTML below the diagram: what it says, in words. */
  text: string;
  /** How the colors were converted. */
  source: string;
}

/** Told apart by dash as well as color, since they cross every hue of the diagram. */
const LINES: Record<GamutId, { color: string; dash: number[]; width: number }> = {
  '709': { color: '#ffffff', dash: [], width: 1.75 },
  p3: { color: '#ffffff', dash: [6, 3], width: 1.25 },
  '2020': { color: '#ffffff', dash: [1.5, 2.5], width: 1.25 },
  file: { color: '#c3b5ff', dash: [], width: 1.25 },
};
const OUT = `rgb(${CLIP_COLORS.gamut.map((v) => Math.round(v * 255)).join(' ')})`;
const MUTED = '#a3a8b0';

const at = (d: Diagram, xy: number[]) => (d === 'uv' ? xyToUv(xy) : (xy as [number, number]));

/** The colors of the diagram as a square image, shared by all of them. Colors outside Rec.709 are clipped to it. */
const fills = new Map<Diagram, HTMLCanvasElement>();
function fill(d: Diagram): HTMLCanvasElement {
  let canvas = fills.get(d);
  if (canvas) return canvas;
  const n = 400, [left, right, bottom, top] = FRAMES[d];
  canvas = document.createElement('canvas');
  canvas.width = canvas.height = n;
  const ctx = canvas.getContext('2d')!, px = ctx.createImageData(n, n);
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const p = [left + ((i + 0.5) / n) * (right - left), top - ((j + 0.5) / n) * (top - bottom)];
      const xy = d === 'uv' ? uvToXy(p) : p;
      if (!(xy[1] > 1e-4)) xy[1] = 1e-4;
      const rgb = rgbOfXy(xy).map((v) => Math.max(0, v)), max = Math.max(...rgb);
      px.data.set([...rgb.map((v) => 255 * srgbEncode(v / max)), 255], (j * n + i) * 4);
    }
  }
  ctx.putImageData(px, 0, 0);
  fills.set(d, canvas);
  return canvas;
}

/** A cloud as an image, one pixel per cell: white inside Rec.709 and orange outside, denser is more opaque (log). */
const clouds = new WeakMap<Cloud, HTMLCanvasElement>();
function cloudImage(c: Cloud): HTMLCanvasElement {
  let canvas = clouds.get(c);
  if (canvas) return canvas;
  canvas = document.createElement('canvas');
  canvas.width = c.cols;
  canvas.height = c.rows;
  const ctx = canvas.getContext('2d')!, px = ctx.createImageData(c.cols, c.rows);
  const [left, right, bottom] = FRAMES[c.diagram], size = (right - left) / c.cols;
  const out = CLIP_COLORS.gamut.map((v) => v * 255);
  for (let j = 0; j < c.rows; j++) {
    for (let i = 0; i < c.cols; i++) {
      const n = c.cells[j * c.cols + i];
      if (!n) continue;
      const p = [left + (i + 0.5) * size, bottom + (j + 0.5) * size];
      const inside = holds(GAMUTS[0], rgbOfXy(c.diagram === 'uv' ? uvToXy(p) : p));
      const alpha = Math.min(1, n) * (0.35 + 0.65 * (Math.log1p(n) / Math.log1p(c.max)));
      px.data.set([...(inside ? [255, 255, 255] : out), 255 * alpha], ((c.rows - 1 - j) * c.cols + i) * 4);
    }
  }
  ctx.putImageData(px, 0, 0);
  clouds.set(c, canvas);
  return canvas;
}

const swatch = (id: GamutId) => {
  const l = LINES[id];
  return `<svg width="22" height="8" aria-hidden="true"><line x1="0" y1="4" x2="22" y2="4" stroke="${l.color}" stroke-width="${l.width}" stroke-dasharray="${l.dash.join(' ')}"/></svg>`;
};

export class GamutDiagram {
  readonly el = document.createElement('details');
  private readonly canvas: HTMLCanvasElement;
  private readonly buttons: HTMLButtonElement[];
  private diagram: Diagram = 'uv';
  private content: GamutContent | null = null;
  /** Where the pointer is on the diagram, for the readout. */
  private hover: [number, number] | null = null;
  private drawn = '';
  private cloud: Cloud | null | undefined;

  constructor(on: { toggle(): void; diagram(d: Diagram): void }) {
    this.el.className = 'gamut';
    this.el.innerHTML =
      `<summary>Gamut</summary><div class="gamut-plot"><canvas role="img" aria-label="Chromaticity diagram"></canvas><div class="seg small" role="group" aria-label="Diagram">${DIAGRAMS.map((d) => `<button type="button" data-v="${d.id}" title="${d.title}">${d.label}</button>`).join('')}</div></div>` +
      `<div class="gamut-legend"></div><div class="gamut-text"></div><p class="note"></p>`;
    this.canvas = this.el.querySelector('canvas')!;
    this.buttons = [...this.el.querySelectorAll('button')];
    this.buttons.forEach((b) => b.addEventListener('click', () => on.diagram(b.dataset.v as Diagram)));
    this.el.addEventListener('toggle', () => on.toggle());
    this.canvas.addEventListener('pointermove', (e) => {
      this.hover = [e.offsetX, e.offsetY];
      this.draw();
    });
    this.canvas.addEventListener('pointerleave', () => {
      this.hover = null;
      this.draw();
    });
    new ResizeObserver(() => this.draw()).observe(this.canvas);
  }

  update(diagram: Diagram, content: GamutContent) {
    this.diagram = diagram;
    this.content = content;
    for (const b of this.buttons) b.setAttribute('aria-pressed', String(b.dataset.v === diagram));
    const { file, none } = content;
    this.canvas.parentElement!.hidden = !!none;
    this.html('.gamut-text', none ? '' : content.text);
    const shown = [...GAMUTS, ...(file?.id === 'file' ? [file] : [])];
    this.html('.gamut-legend', none ? '' : shown.map((g) => `<span>${swatch(g.id)} ${g.label}${file === g ? (g.id === 'file' ? '' : " (the file's)") : ''}</span>`).join(''));
    this.html('.note', none || content.source);
    this.draw();
  }

  private readonly texts = new Map<string, string>();
  private html(selector: string, html: string) {
    if (this.texts.get(selector) === html) return;
    this.texts.set(selector, html);
    this.el.querySelector(selector)!.innerHTML = html;
  }

  private draw() {
    const c = this.content, d = this.diagram, w = this.canvas.clientWidth;
    if (!c || c.none || !w) return;
    const [left, right, bottom, top] = FRAMES[d];
    const s = w / (right - left), h = Math.round((top - bottom) * s), dpr = window.devicePixelRatio || 1;
    // Called on every move of the pointer over the image: only redraw what changed.
    const key = JSON.stringify([d, w, dpr, c.color, c.file?.id === 'file' && c.file.primaries, this.hover]);
    if (key === this.drawn && c.cloud === this.cloud) return;
    this.drawn = key;
    this.cloud = c.cloud;
    this.canvas.style.height = `${h}px`;
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    const ctx = this.canvas.getContext('2d')!;
    ctx.scale(dpr, dpr);
    const X = (v: number) => (v - left) * s, Y = (v: number) => (top - v) * s;
    const path = (points: number[][]) => {
      ctx.beginPath();
      for (const p of points) ctx.lineTo(X(p[0]), Y(p[1]));
      ctx.closePath();
    };
    ctx.font = `10px ${getComputedStyle(this.canvas).fontFamily}`;
    ctx.textBaseline = 'middle';

    // Grid and axes.
    ctx.strokeStyle = '#2a2e35';
    ctx.fillStyle = MUTED;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let k = 0; k / 10 < right; k++) (ctx.moveTo(X(k / 10), 0), ctx.lineTo(X(k / 10), h));
    for (let k = 0; k / 10 < top; k++) (ctx.moveTo(0, Y(k / 10)), ctx.lineTo(w, Y(k / 10)));
    ctx.stroke();

    // The locus, filled with (nearly) its colors, darkened so lines and points stand out.
    const locus = LOCUS_XY.map((p) => at(d, p));
    ctx.save();
    path(locus);
    ctx.clip();
    ctx.globalAlpha = 0.45;
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(fill(d), 0, 0, w, h);
    ctx.restore();
    path(locus);
    ctx.strokeStyle = '#8b9099';
    ctx.stroke();

    // Axis values and wavelengths.
    const halo = (text: string, x: number, y: number, color = MUTED) => {
      ctx.lineWidth = 3;
      ctx.lineJoin = 'round';
      ctx.strokeStyle = 'rgb(14 15 17 / 0.8)';
      ctx.strokeText(text, x, y);
      ctx.fillStyle = color;
      ctx.fillText(text, x, y);
    };
    ctx.textAlign = 'center';
    for (let k = 1; k / 10 < right - 0.03; k++) halo((k / 10).toFixed(1), X(k / 10), h - 7);
    ctx.textAlign = 'left';
    for (let k = 1; k / 10 < top - 0.01; k++) halo((k / 10).toFixed(1), 3, Y(k / 10));
    const mid = at(d, [1 / 3, 1 / 3]);
    ctx.textAlign = 'center';
    for (const nm of d === 'uv' ? [440, 460, 480, 500, 540, 580, 600, 620] : [460, 480, 500, 520, 540, 560, 580, 600, 620]) {
      const [px, py] = locus[(nm - LOCUS_START) / LOCUS_STEP];
      const dx = px - mid[0], dy = mid[1] - py, l = Math.hypot(dx, dy);
      ctx.fillStyle = '#c9cdd3';
      ctx.fillRect(X(px) - 1, Y(py) - 1, 2, 2);
      const x = X(px) + (dx / l) * 14, y = Y(py) + (dy / l) * 9;
      if (x > 8 && y > 5) halo(String(nm), x, y);
    }

    if (c.cloud?.diagram === d) {
      const size = w / c.cloud.cols;
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(cloudImage(c.cloud), 0, Y(bottom) - c.cloud.rows * size, w, c.cloud.rows * size);
      ctx.imageSmoothingEnabled = true;
    }

    // Triangles, largest first so Rec.709 ends up on top.
    for (const g of [...(c.file?.id === 'file' ? [c.file] : []), ...[...GAMUTS].reverse()]) {
      const corners = g.primaries.map((p) => chromaticity(p, d));
      if (!corners.every((p) => p !== null)) continue;
      const l = LINES[g.id];
      path(corners);
      ctx.setLineDash([]);
      ctx.strokeStyle = 'rgb(0 0 0 / 0.35)';
      ctx.lineWidth = l.width + 1.5;
      ctx.stroke();
      ctx.setLineDash(l.dash);
      ctx.strokeStyle = l.color;
      ctx.lineWidth = l.width;
      ctx.stroke();
    }
    ctx.setLineDash([]);
    const white = chromaticity([1, 1, 1], d)!, wx = X(white[0]), wy = Y(white[1]);
    ctx.beginPath();
    ctx.moveTo(wx - 4, wy), ctx.lineTo(wx + 4, wy), ctx.moveTo(wx, wy - 4), ctx.lineTo(wx, wy + 4);
    ctx.strokeStyle = 'rgb(255 255 255 / 0.85)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.textAlign = 'left';
    halo('D65', wx + 6, wy + 8, '#e6e6e6');

    const p = c.color ? chromaticity(c.color, d) : null;
    if (p) {
      const inside = holds(GAMUTS[0], c.color!);
      let x = X(p[0]), y = Y(p[1]);
      const uv = chromaticity(c.color!, 'uv');
      // Where the line to the color starts.
      let fx = wx, fy = wy;
      if (!inside && uv) {
        // To the nearest color of Rec.709, measured in u′v′ on either diagram.
        const near = nearestIn709(uv).at, q = d === 'uv' ? near : uvToXy(near);
        ctx.beginPath();
        fx = X(q[0]), fy = Y(q[1]);
        ctx.moveTo(fx, fy);
        ctx.lineTo(x, y);
        ctx.strokeStyle = 'rgb(0 0 0 / 0.6)';
        ctx.lineWidth = 4;
        ctx.stroke();
        ctx.strokeStyle = OUT;
        ctx.lineWidth = 2;
        ctx.stroke();
      }
      const off = x < 0 || y < 0 || x > w || y > h;
      ctx.beginPath();
      if (off) {
        // Beyond the frame: an arrowhead where the line leaves it.
        const dx = x - fx, dy = y - fy, m = 10;
        const t = Math.max(0, Math.min(dx > 0 ? (w - m - fx) / dx : dx < 0 ? (m - fx) / dx : Infinity, dy > 0 ? (h - m - fy) / dy : dy < 0 ? (m - fy) / dy : Infinity));
        const l = Math.hypot(dx, dy), ux = dx / l, uy = dy / l;
        x = fx + dx * t, y = fy + dy * t;
        ctx.moveTo(x + ux * 9, y + uy * 9), ctx.lineTo(x - ux * 6 - uy * 5, y - uy * 6 + ux * 5), ctx.lineTo(x - ux * 6 + uy * 5, y - uy * 6 - ux * 5), ctx.closePath();
      } else ctx.arc(x, y, 5, 0, 2 * Math.PI);
      ctx.fillStyle = inside ? '#fff' : OUT;
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#0e0f11';
      ctx.stroke();
    }

    if (this.hover) {
      const axes = DIAGRAMS.find((o) => o.id === d)!.axes;
      ctx.textAlign = 'right';
      halo(`${axes[0]} ${(left + this.hover[0] / s).toFixed(3)}  ${axes[1]} ${(top - this.hover[1] / s).toFixed(3)}`, w - 6, h - 22, '#e6e6e6');
    }
  }
}
