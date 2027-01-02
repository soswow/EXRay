/**
 * What the toolbar gives up when it is too long for the window, one after another: spacing, menu
 * names, the file name, the Screen menu's choice, and then the text of every menu. The styles are
 * in style.css. Only a window too narrow for all the icons gets a second line.
 */
const STEPS = ['tight', 'no-names', 'no-file', 'screen-icon', 'icons', 'wrap'];

/** Sent to the toolbar after its buttons may have moved. */
export const TOOLBAR_FIT = 'toolbarfit';

/** Keeps the toolbar on one line. How much fits depends on the file and the settings, so it is measured. */
export function fitToolbar(bar: HTMLElement) {
  // Half a pixel for rounding: with room left, the last button ends exactly at the padding.
  const overflows = () =>
    bar.lastElementChild!.getBoundingClientRect().right > bar.getBoundingClientRect().right - parseFloat(getComputedStyle(bar).paddingRight) + 0.5;
  const fit = () => {
    bar.classList.remove(...STEPS);
    for (const step of STEPS) {
      if (!overflows()) break;
      bar.classList.add(step);
    }
    bar.dispatchEvent(new Event(TOOLBAR_FIT));
  };
  window.addEventListener('resize', fit);
  // Runs before the next frame, so the longer toolbar is never seen.
  new MutationObserver((records) => {
    const changed = records.some((r) =>
      r.type === 'attributes' ? r.oldValue !== (r.target as Element).getAttribute('hidden')
      : !(r.target instanceof Element && r.target.closest('.picker-menu')));
    if (changed) fit();
  }).observe(bar, { subtree: true, childList: true, characterData: true, attributeFilter: ['hidden'], attributeOldValue: true });
  fit();
}
