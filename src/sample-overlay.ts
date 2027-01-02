import { escapeHtml } from './format';
import { iconSvg } from './picker';
import { isPixel, pixelCount, type Corner, type Rect, type Sample } from './samples';

/** Where the image is in the viewport: CSS px per image px, and its top-left corner. */
interface View {
  scale: number;
  x: number;
  y: number;
}
interface Point {
  x: number;
  y: number;
}
interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}
/** A sample that is on the image shown, with its place in image coordinates. */
export interface PlacedSample {
  sample: Sample;
  rect: Rect;
}

export interface OverlayState {
  samples: PlacedSample[];
  /** The pixel clicked or area dragged last, or being dragged, and not added. */
  draft: { rect: Rect; corner: Corner } | null;
  view: View;
  /** The pointer in the viewport; null when it is elsewhere. */
  pointer: Point | null;
  /** A drag is going on: no buttons. */
  busy: boolean;
  /** The sample hovered in the list. */
  listed: Sample | null;
}

/** How close the pointer must come for a button to show, in CSS px. */
const NEAR = 24;
const BUTTON = 26;
const GAP = 6;

const distance = (p: Point, b: Box) => Math.hypot(Math.max(b.x - p.x, 0, p.x - b.x - b.w), Math.max(b.y - p.y, 0, p.y - b.y - b.h));
const overlaps = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** Marks the samples on the image, and puts an add or delete button by the one the pointer is near. */
export class SampleOverlay {
  /** The sample the pointer is near. */
  active: Sample | null = null;
  /** The pointer is near the pixel or area not added yet. */
  nearDraft = false;
  /** The pointer is on the add button. */
  onAddButton = false;
  private readonly root = document.createElement('div');
  private readonly svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  private readonly plus = document.createElement('button');
  private readonly trash = document.createElement('button');
  private drawn = '';

  constructor(before: HTMLElement, cb: { onAdd(): void; onDelete(s: Sample): void }) {
    this.root.className = 'samples-overlay';
    this.root.hidden = true;
    this.plus.innerHTML = iconSvg('plus');
    this.trash.innerHTML = iconSvg('trash');
    this.trash.className = 'danger';
    for (const b of [this.plus, this.trash]) {
      b.type = 'button';
      b.hidden = true;
    }
    this.root.append(this.svg, this.plus, this.trash);
    before.before(this.root);
    this.plus.addEventListener('click', () => cb.onAdd());
    this.trash.addEventListener('click', (e) => {
      // The trash button takes the plus button's place: a double-click on that must not undo itself.
      if (this.active && e.detail < 2) cb.onDelete(this.active);
    });
  }

  hide() {
    this.root.hidden = true;
    this.active = null;
    this.nearDraft = this.onAddButton = false;
  }

  draw(s: OverlayState) {
    this.root.hidden = false;
    const { view, pointer: p } = s;
    const W = this.root.clientWidth, H = this.root.clientHeight;
    /** An area's box on screen, or the target's for a single pixel. */
    const boxOf = (r: Rect): Box => {
      const b = { x: view.x + r.x0 * view.scale, y: view.y + r.y0 * view.scale, w: (r.x1 - r.x0 + 1) * view.scale, h: (r.y1 - r.y0 + 1) * view.scale };
      if (!isPixel(r)) return b;
      const R = targetRadius(view.scale);
      return { x: b.x + b.w / 2 - R, y: b.y + b.h / 2 - R, w: 2 * R, h: 2 * R };
    };
    /** Outside the corner, but always in view. */
    const buttonAt = (r: Rect, [right, bottom]: Corner): Box => {
      const b = boxOf(r), clamp = (v: number, size: number) => Math.max(4, Math.min(size - BUTTON - 4, v));
      return {
        x: clamp(right ? b.x + b.w + GAP : b.x - GAP - BUTTON, W),
        y: clamp(bottom ? b.y + b.h + GAP : b.y - GAP - BUTTON, H),
        w: BUTTON,
        h: BUTTON,
      };
    };
    const show = (el: HTMLElement, at: Box | null) => {
      el.hidden = !at;
      if (at) el.style.translate = `${at.x}px ${at.y}px`;
    };

    const draftButton = s.draft && buttonAt(s.draft.rect, s.draft.corner);
    this.nearDraft = !!s.draft && !!p && (distance(p, boxOf(s.draft.rect)) <= NEAR || distance(p, draftButton!) <= GAP);

    // The nearest sample; inside several, the smallest. One whose button the pointer is on stays.
    let best: PlacedSample | null = null;
    if (p && !s.busy) {
      const held = this.trash.hidden ? undefined : s.samples.find((o) => o.sample === this.active);
      if (held && distance(p, buttonAt(held.rect, held.sample.corner)) <= GAP) best = held;
      else {
        let bestD = NEAR;
        for (const o of s.samples) {
          const d = distance(p, boxOf(o.rect));
          if (d < bestD || (d === bestD && (!best || pixelCount(o.rect) < pixelCount(best.rect)))) [best, bestD] = [o, d];
        }
      }
    }
    this.active = best?.sample ?? null;

    const plusAt = this.nearDraft && !s.busy ? draftButton : null;
    const trashAt = best && buttonAt(best.rect, best.sample.corner);
    this.onAddButton = !!plusAt && distance(p!, plusAt) === 0;
    show(this.plus, plusAt);
    if (s.draft) {
      this.plus.title = `Add this ${isPixel(s.draft.rect) ? 'pixel' : 'area'} to the samples`;
      this.plus.setAttribute('aria-label', this.plus.title);
    }
    show(this.trash, trashAt && !(plusAt && overlaps(plusAt, trashAt)) ? trashAt : null);
    if (best) {
      this.trash.title = `Delete ${best.sample.name}`;
      this.trash.setAttribute('aria-label', this.trash.title);
    }

    const shape = (r: Rect) => (isPixel(r) ? target(boxOf(r), view.scale) : outline(boxOf(r)));
    const marks = s.samples.map(({ sample, rect }) => {
      const b = boxOf(rect);
      if (!overlaps(b, { x: 0, y: 0, w: W, h: H })) return '';
      const on = sample === this.active || sample === s.listed;
      return `<g class="${on ? 'on' : ''}">${shape(rect)}${label(sample.name, b, isPixel(rect), W, H)}</g>`;
    });
    if (s.draft) marks.push(`<g class="draft">${shape(s.draft.rect)}</g>`);
    const html = marks.join('');
    if (html !== this.drawn) this.svg.innerHTML = this.drawn = html;
  }
}

/** The pixel itself stays clear: the target's hole is as wide as it, or 3 px when it is smaller. */
const holeSize = (scale: number) => Math.max(3, scale);
const targetRadius = (scale: number) => Math.max(9, holeSize(scale) * Math.SQRT1_2 + 6);

/** Drawn twice, dark and wide under light and thin, to show on any image. */
const stroked = (d: string) => `<path class="halo" d="${d}"/><path class="line" d="${d}"/>`;

function target(b: Box, scale: number): string {
  const R = b.w / 2, cx = b.x + R, cy = b.y + R, h = holeSize(scale) / 2;
  const circle = `M${cx - R} ${cy}a${R} ${R} 0 1 0 ${2 * R} 0a${R} ${R} 0 1 0 ${-2 * R} 0Z`;
  const hole = (o: number) => `M${cx - h - o} ${cy - h - o}h${2 * (h + o)}v${2 * (h + o)}h${-2 * (h + o)}Z`;
  const ticks = `M${cx - R - 5} ${cy}h5M${cx + R} ${cy}h5M${cx} ${cy - R - 5}v5M${cx} ${cy + R}v5`;
  return `<path class="shade" fill-rule="evenodd" d="${circle}${hole(0)}"/>${stroked(`${circle}${ticks}${scale >= 6 ? hole(1) : ''}`)}`;
}

/** Just outside the area, so none of its pixels are covered. */
const outline = (b: Box) => stroked(`M${b.x - 1} ${b.y - 1}h${b.w + 2}v${b.h + 2}h${-b.w - 2}Z`);

function label(name: string, b: Box, pixel: boolean, W: number, H: number): string {
  const text = name.length > 24 ? `${name.slice(0, 23)}…` : name;
  // Beside a target, above an area; kept in view.
  const x = Math.max(4, Math.min(W - 40, pixel ? b.x + b.w + 9 : b.x));
  const y = Math.max(14, Math.min(H - 6, pixel ? b.y + b.h / 2 + 4 : b.y - 6));
  return `<text x="${x}" y="${y}">${escapeHtml(text)}</text>`;
}
