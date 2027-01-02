import { escapeHtml } from './format';
import { TOOLBAR_FIT } from './toolbar-fit';

export interface PickItem {
  id: string;
  /** Full name, shown in the menu. */
  label: string;
  /** Name on the button, when the full one is too long. The menu's own name stands for its default. */
  short?: string;
  /** One line under the name in the menu. */
  note?: string;
  /** The long explanation, as a tooltip. */
  title?: string;
  /** Icon id in the sprite (index.html), without the `i-`. */
  icon?: string;
  /** CSS background of a color strip, in place of an icon. */
  swatch?: string;
  /** A few letters in place of an icon, and a class for their color. */
  glyph?: { text: string; class: string };
  /** Marks the button while this item is picked: something about it needs attention. */
  warn?: boolean;
}

/** A switch below the items, for something that goes with the choice. */
export interface PickToggle {
  label: string;
  note?: string;
  title?: string;
  on: boolean;
  /** Shown as it is, but it can't be changed now. */
  fixed?: boolean;
}

export const iconSvg = (id: string) => `<svg class="icon" aria-hidden="true"><use href="#i-${id}"/></svg>`;
const visual = (it: PickItem, fallback?: string) =>
  it.swatch ? `<span class="swatch" style="background:${it.swatch}"></span>`
  : it.glyph ? `<span class="glyph ${it.glyph.class}">${escapeHtml(it.glyph.text)}</span>`
  : it.icon ?? fallback ? iconSvg((it.icon ?? fallback)!)
  : '';

const GAP = 4;

/** Puts an open menu under its button, inside the window. */
export function placeMenu(button: HTMLElement, menu: HTMLElement, width: number) {
  const r = button.getBoundingClientRect();
  const s = menu.style;
  s.width = `${Math.min(width, window.innerWidth - 16)}px`;
  s.left = `${Math.max(8, Math.min(r.left, window.innerWidth - width - 8))}px`;
  s.top = `${r.bottom + GAP}px`;
  s.maxHeight = `${window.innerHeight - r.bottom - GAP - 8}px`;
}

/** Arrows, Home and End move the focus between the items of a menu. False for any other key. */
export function moveInMenu(e: KeyboardEvent, els: HTMLElement[]) {
  const at = els.indexOf(document.activeElement as HTMLElement);
  const last = els.length - 1;
  const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: last }[e.key];
  if (to === undefined) return false;
  e.preventDefault();
  els[Math.max(0, Math.min(last, to))]?.focus();
  return true;
}

const CARET = '<svg class="caret" viewBox="0 0 8 8" aria-hidden="true"><path d="M1 2.5l3 3 3-3"/></svg>';

const textHtml = (it: { label: string; note?: string }) =>
  `<span><b>${escapeHtml(it.label)}</b>${it.note ? `<small>${escapeHtml(it.note)}</small>` : ''}</span>`;

const itemHtml = (it: PickItem, attrs = '') =>
  `<button type="button" role="menuitemradio" tabindex="-1" data-id="${escapeHtml(it.id)}"${attrs} title="${escapeHtml(it.title ?? '')}">` +
  `${visual(it)}${textHtml(it)}</button>`;

const toggleHtml = (t: PickToggle) =>
  `<hr><button type="button" role="menuitemcheckbox" tabindex="-1" aria-checked="${t.on}" aria-disabled="${!!t.fixed}" title="${escapeHtml(t.title ?? '')}">${textHtml(t)}<span class="switch"></span></button>`;

/** The switch that was clicked, unless it can't be changed now. */
function clickedToggle(e: Event) {
  const el = (e.target as HTMLElement).closest('[role="menuitemcheckbox"]');
  return el?.ariaDisabled === 'true' ? null : el;
}

/**
 * A toolbar button that opens a menu of `[data-id]` options. Works like a native select: arrows,
 * Home / End and typing move, Enter picks, Escape closes.
 */
abstract class ToolbarMenu {
  protected readonly button = document.createElement('button');
  protected readonly menu = document.createElement('div');
  protected menuWidth = 340;
  private typed = '';
  private typedAt = 0;

  /** @param root an element with `data-name`, what is picked */
  constructor(protected readonly root: HTMLElement) {
    const { button, menu } = this;
    button.type = 'button';
    button.className = 'picker-button';
    button.setAttribute('aria-haspopup', 'menu');
    menu.className = 'picker-menu';
    menu.setAttribute('role', 'menu');
    // An auto popover closes on Escape, on a click elsewhere, and when another one opens.
    menu.popover = 'auto';
    button.popoverTargetElement = menu;
    root.append(button, menu);

    menu.addEventListener('beforetoggle', (e) => {
      if ((e as ToggleEvent).newState === 'open') this.place();
    });
    menu.addEventListener('toggle', (e) => {
      const open = (e as ToggleEvent).newState === 'open';
      button.setAttribute('aria-expanded', String(open));
      if (open) (menu.querySelector<HTMLElement>('[aria-checked="true"]') ?? this.options()[0])?.focus();
    });
    menu.addEventListener('click', (e) => {
      const el = (e.target as HTMLElement).closest<HTMLElement>('[data-id]');
      if (el) this.pick(el);
    });
    menu.addEventListener('keydown', (e) => this.onKey(e));
    button.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      e.preventDefault();
      menu.showPopover();
    });
    // The menu doesn't follow the button, so close it when the layout moves.
    window.addEventListener('resize', () => menu.hidePopover());
    // A pick can change the button's text, and with it the place of every button. An open menu stays
    // where it is as long as it is still under its button, so that options can be compared.
    root.closest('.toolbar')?.addEventListener(TOOLBAR_FIT, () => {
      if (!menu.matches(':popover-open')) return;
      const b = button.getBoundingClientRect(), m = menu.getBoundingClientRect();
      if (b.left < m.left - 40 || b.right > m.right) this.place();
    });
  }

  /** An option was clicked, or Enter was pressed on it. */
  protected abstract pick(el: HTMLElement): void;

  set hidden(v: boolean) {
    this.root.hidden = v;
    if (v) this.menu.hidePopover();
  }

  protected options() {
    return [...this.menu.querySelectorAll<HTMLElement>('[data-id]')];
  }

  protected place() {
    placeMenu(this.button, this.menu, this.menuWidth);
  }

  private onKey(e: KeyboardEvent) {
    // The page's one-key shortcuts must not fire while a menu is open.
    e.stopPropagation();
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const els = [...this.menu.querySelectorAll<HTMLElement>('button')];
    if (moveInMenu(e, els)) return;
    if (e.key === 'Tab') this.menu.hidePopover();
    else if (e.key.length === 1 && e.key !== ' ') {
      this.typed = e.timeStamp - this.typedAt > 800 ? e.key : this.typed + e.key;
      this.typedAt = e.timeStamp;
      const i = els.findIndex((el) => el.querySelector('b')?.textContent?.toLowerCase().startsWith(this.typed.toLowerCase()));
      if (i < 0) return;
      e.preventDefault();
      els[i].focus();
    }
  }
}

/**
 * A dropdown for one choice: the button shows the current item's icon and short name. A switch can
 * follow the items.
 */
export class Picker extends ToolbarMenu {
  private items: PickItem[] = [];
  private current = '';

  /**
   * @param root may also have `data-icon`, the button's icon for items without one of their own,
   *   `data-show-name`, to put the name on the button before the value, and `data-icon-only`, to
   *   leave out the value
   */
  constructor(root: HTMLElement, private readonly onPick: (id: string) => void, onToggle?: (on: boolean) => void) {
    super(root);
    this.menu.addEventListener('click', (e) => {
      const toggle = clickedToggle(e);
      if (!toggle) return;
      this.menu.hidePopover();
      onToggle?.(toggle.ariaChecked !== 'true');
    });
  }

  get value() {
    return this.current;
  }
  set value(id: string) {
    if (id === this.current) return;
    this.current = id;
    this.sync();
  }

  setItems(items: PickItem[], value: string, toggle?: PickToggle) {
    this.items = items;
    this.current = value;
    this.menu.innerHTML = items.map((it) => itemHtml(it)).join('') + (toggle ? toggleHtml(toggle) : '');
    this.sync();
  }

  protected pick(el: HTMLElement) {
    const id = el.dataset.id!;
    this.menu.hidePopover();
    if (id === this.current) return;
    this.value = id;
    this.onPick(id);
  }

  private sync() {
    for (const el of this.options()) el.setAttribute('aria-checked', String(el.dataset.id === this.current));
    const it = this.items.find((i) => i.id === this.current);
    if (!it) return;
    const { name, icon, showName, iconOnly } = this.root.dataset;
    this.menu.setAttribute('aria-label', name ?? '');
    this.button.innerHTML = `${visual(it, icon)}${showName === undefined || it.short === name ? '' : `<span class="picker-name">${escapeHtml(name ?? '')}:</span>`}${iconOnly === undefined ? `<span class="picker-value">${escapeHtml(it.short ?? it.label)}</span>` : ''}${CARET}`;
    this.button.classList.toggle('warn', !!it.warn);
    this.button.title = `${name}: ${it.label}${it.title ? `\n\n${it.title}` : ''}`;
    this.button.setAttribute('aria-label', `${name}: ${it.label}`);
  }
}

export interface PickGroup<K extends string = string> {
  key: K;
  label: string;
  items: PickItem[];
  value: string;
}

/**
 * One button for several choices, each a group in its menu. The menu stays open after a pick, so
 * options can be compared and more than one changed. Each option is one line, its note at the right,
 * to leave the image and histogram in view. A switch can follow the groups.
 */
export class GroupPicker<K extends string> extends ToolbarMenu {
  constructor(root: HTMLElement, private readonly onPick: (key: K, id: string) => void, onToggle?: (on: boolean) => void) {
    super(root);
    this.menu.addEventListener('click', (e) => {
      const toggle = clickedToggle(e);
      if (toggle) onToggle?.(toggle.ariaChecked !== 'true');
    });
    this.menuWidth = 510;
    this.menu.classList.add('compact');
    this.menu.setAttribute('aria-label', root.dataset.name ?? '');
  }

  setGroups(groups: PickGroup<K>[], toggle?: PickToggle) {
    // Replacing the options drops the focus, and with it the arrow keys, so put it back.
    const at = this.options().indexOf(document.activeElement as HTMLElement);
    const onToggle = this.menu.contains(document.activeElement) && document.activeElement!.role === 'menuitemcheckbox';
    const { group, id } = at < 0 ? {} as DOMStringMap : this.options()[at].dataset;
    const top = this.menu.scrollTop;
    this.menu.innerHTML = groups
      .map((g) =>
        `<div role="group" aria-label="${escapeHtml(g.label)}"><div class="picker-group" aria-hidden="true">${escapeHtml(g.label)}</div>` +
        `${g.items.map((it) => itemHtml(it, ` data-group="${escapeHtml(g.key)}" aria-checked="${it.id === g.value}"`)).join('')}</div>`)
      .join('') + (toggle ? toggleHtml(toggle) : '');
    this.menu.scrollTop = top;
    if (onToggle) this.menu.querySelector<HTMLElement>('[role="menuitemcheckbox"]')?.focus({ preventScroll: true });
    if (at >= 0) this.options().find((el) => el.dataset.group === group && el.dataset.id === id)?.focus({ preventScroll: true });
  }

  /** @param html the button's text, already escaped */
  setButton(html: string, title: string, ariaLabel: string) {
    const { icon, name, showName } = this.root.dataset;
    this.button.innerHTML = `${icon ? iconSvg(icon) : ''}${showName === undefined ? '' : `<span class="picker-name">${escapeHtml(name ?? '')}:</span>`}<span class="picker-value">${html}</span>${CARET}`;
    this.button.title = title;
    this.button.setAttribute('aria-label', ariaLabel);
  }

  protected pick(el: HTMLElement) {
    if (el.getAttribute('aria-checked') === 'true') return;
    const { group, id } = el.dataset;
    for (const o of this.options()) if (o.dataset.group === group) o.setAttribute('aria-checked', String(o === el));
    this.onPick(group as K, id!);
  }
}
