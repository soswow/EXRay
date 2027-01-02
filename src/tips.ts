/** Explanations that pop up right away over parts of a text, unlike a `title`, which takes a second. */
import { escapeHtml } from './format';

/** `html` with an explanation (plain text, may have line breaks). It shows only inside an element given to `showTips`. */
export const tip = (text: string, html: string) => `<span data-tip="${escapeHtml(text)}">${html}</span>`;

/** Shows the explanations in `root` while the pointer is on them. Call the function it returns when the text may have changed. */
export function showTips(root: HTMLElement): () => void {
  const el = document.createElement('div');
  el.className = 'tip';
  el.hidden = true;
  document.body.append(el);
  let target: HTMLElement | null = null;
  const hide = () => {
    target = null;
    el.hidden = true;
  };
  const show = (t: HTMLElement) => {
    target = t;
    if (el.textContent !== t.dataset.tip) el.textContent = t.dataset.tip!;
    el.hidden = false;
    // Above the text, from where it starts, or below it where there is no room. A text that wraps has several boxes: the first counts.
    const r = t.getClientRects()[0] ?? t.getBoundingClientRect(), w = el.offsetWidth, h = el.offsetHeight, gap = 6;
    el.style.left = `${Math.max(4, Math.min(innerWidth - w - 4, r.left - 10))}px`;
    el.style.top = `${r.top - h - gap >= 4 ? r.top - h - gap : Math.min(innerHeight - h - 4, r.bottom + gap)}px`;
  };
  root.addEventListener('pointerover', (e) => {
    const t = (e.target as Element).closest<HTMLElement>('[data-tip]');
    // Not while text is being selected.
    if (t && !(e.pointerType === 'mouse' && e.buttons)) show(t);
    else hide();
  });
  // A finger leaves when it lifts: its explanation stays until the next tap.
  root.addEventListener('pointerleave', (e) => e.pointerType !== 'touch' && hide());
  document.addEventListener('pointerdown', (e) => !(target && target.contains(e.target as Node)) && hide(), true);
  document.addEventListener('scroll', hide, true);
  return () => {
    if (!target) return;
    if (!target.isConnected || !target.offsetParent) hide();
    else if (el.textContent !== target.dataset.tip) show(target);
  };
}
