/** Skip the intermediate PDF pages when moving far; this also avoids creating
 * dozens of temporary page bitmaps while restoring a long document. */
export function scrollTarget(el: HTMLElement, block: 'start' | 'center') {
  const viewport = el.closest('.reflow-scroll')?.getBoundingClientRect();
  const box = el.getBoundingClientRect();
  const far = viewport && Math.abs(box.top - viewport.top) > viewport.height * 2.5;
  const instant = far || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  el.scrollIntoView({ behavior:instant ? 'instant' : 'smooth', block });
}
