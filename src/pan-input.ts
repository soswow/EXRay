/**
 * Panning that works the same everywhere: the middle mouse button, or the left one while the space
 * bar is held. Areas that can be panned carry `data-pan`.
 */

let space = false;
function setSpace(on: boolean) {
  space = on;
  document.body.classList.toggle('space-pan', on);
}

/** Whether this press starts a pan, whatever the area would otherwise do with it. */
export const isPanPress = (e: PointerEvent) => e.button === 1 || (e.button === 0 && space);

window.addEventListener('keydown', (e) => {
  if (e.code !== 'Space' || e.metaKey || e.ctrlKey || e.altKey) return;
  if ((e.target as HTMLElement).closest('input, select, textarea')) return;
  // Elsewhere, space keeps pressing the focused button. Key repeat gets here again, so moving onto
  // the image with space already down works too.
  if (!space && !document.querySelector('[data-pan]:hover')) return;
  e.preventDefault();
  setSpace(true);
});
window.addEventListener('keyup', (e) => {
  if (e.code !== 'Space' || !space) return;
  e.preventDefault();
  setSpace(false);
});
window.addEventListener('blur', () => setSpace(false));

// No autoscroll on a middle press.
window.addEventListener('mousedown', (e) => {
  if (e.button === 1 && (e.target as HTMLElement).closest('[data-pan]')) e.preventDefault();
});
