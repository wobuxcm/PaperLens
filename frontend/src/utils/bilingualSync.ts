/**
 * Piecewise-linear anchor scroll synchronization for side-by-side bilingual paper views.
 *
 * Maps vertical positions between an original PDF pane and a structured translation pane
 * (or two PDF panes) using matched page/block anchors so differing English/Chinese lengths
 * never drift apart during continuous scrolling.
 */

import type { BlockItem, PageSize } from '../types/paper';

export interface ScrollAnchor {
  /** Monotonic vertical coordinate in the driving scroll container (px). */
  sourceY: number;
  /** Corresponding vertical coordinate in the follower scroll container (px). */
  targetY: number;
}

export interface RawBlockAnchor {
  pageNum: number;
  pdfY: number;
  zhY: number;
}

/**
 * Sanitize raw pairs into strictly increasing sourceY anchors with non-decreasing targetY,
 * bounded by (0, 0) and (sourceEnd, targetEnd).
 */
export function buildMonotonicAnchors(
  raw: ScrollAnchor[],
  sourceEnd: number,
  targetEnd: number,
): ScrollAnchor[] {
  const safeSourceEnd = Math.max(0, sourceEnd);
  const safeTargetEnd = Math.max(0, targetEnd);
  if (safeSourceEnd === 0 || safeTargetEnd === 0) {
    return [
      { sourceY: 0, targetY: 0 },
      { sourceY: safeSourceEnd, targetY: safeTargetEnd },
    ];
  }

  const clamped = raw
    .filter((pt) => Number.isFinite(pt.sourceY) && Number.isFinite(pt.targetY))
    .map((pt) => ({
      sourceY: Math.max(0, Math.min(safeSourceEnd, pt.sourceY)),
      targetY: Math.max(0, Math.min(safeTargetEnd, pt.targetY)),
    }))
    .sort((a, b) => (a.sourceY !== b.sourceY ? a.sourceY - b.sourceY : a.targetY - b.targetY));

  const out: ScrollAnchor[] = [{ sourceY: 0, targetY: 0 }];
  for (const pt of clamped) {
    const prev = out[out.length - 1];
    if (!prev) {
      continue;
    }
    // Skip duplicate or near-identical source coordinates to avoid division instability
    if (pt.sourceY - prev.sourceY < 2) {
      continue;
    }
    // Enforce monotonic targetY so two-column vertical reversals cannot cause reverse jumps
    if (pt.targetY < prev.targetY) {
      continue;
    }
    out.push(pt);
  }

  const last = out[out.length - 1];
  if (!last || safeSourceEnd - last.sourceY >= 1) {
    out.push({
      sourceY: safeSourceEnd,
      targetY: Math.max(last?.targetY ?? 0, safeTargetEnd),
    });
  } else {
    last.targetY = Math.max(last.targetY, safeTargetEnd);
  }

  return out;
}

/**
 * Build anchors in either direction from ordered (pageNum, pdfY, zhY) pairs.
 * On multi-column pages where reading-order pdfY jumps backward for column 2,
 * page boundary anchors remain exact while backward jumps are filtered cleanly.
 */
export function buildDirectionalAnchors(
  pageAnchors: RawBlockAnchor[],
  blockAnchors: RawBlockAnchor[],
  direction: 'pdf_to_zh' | 'zh_to_pdf',
  sourceEnd: number,
  targetEnd: number,
): ScrollAnchor[] {
  const combined: ScrollAnchor[] = [];

  for (const p of pageAnchors) {
    combined.push(
      direction === 'pdf_to_zh'
        ? { sourceY: p.pdfY, targetY: p.zhY }
        : { sourceY: p.zhY, targetY: p.pdfY },
    );
  }

  // Track max pdfY seen per page so two-column second-column blocks do not invert pdf_to_zh mapping
  const maxPdfYByPage = new Map<number, number>();
  for (const b of blockAnchors) {
    const prevMax = maxPdfYByPage.get(b.pageNum);
    const isColumnJump = prevMax !== undefined && b.pdfY < prevMax - 24;
    if (!isColumnJump) {
      maxPdfYByPage.set(b.pageNum, Math.max(prevMax ?? b.pdfY, b.pdfY));
      combined.push(
        direction === 'pdf_to_zh'
          ? { sourceY: b.pdfY, targetY: b.zhY }
          : { sourceY: b.zhY, targetY: b.pdfY },
      );
    }
  }

  return buildMonotonicAnchors(combined, sourceEnd, targetEnd);
}

/**
 * Interpolate a follower scroll coordinate from a driving coordinate using monotonic anchors.
 */
export function mapScrollByAnchors(sourcePos: number, anchors: ScrollAnchor[]): number {
  if (anchors.length === 0) {
    return Math.max(0, sourcePos);
  }
  const first = anchors[0];
  const last = anchors[anchors.length - 1];
  if (!first || !last) {
    return Math.max(0, sourcePos);
  }
  if (sourcePos <= first.sourceY) {
    return first.targetY;
  }
  if (sourcePos >= last.sourceY) {
    return last.targetY;
  }

  // Binary search for the segment [lo, lo + 1] containing sourcePos
  let lo = 0;
  let hi = anchors.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    const midPt = anchors[mid];
    if (midPt && midPt.sourceY <= sourcePos) {
      lo = mid;
    } else {
      hi = mid;
    }
  }

  const a = anchors[lo];
  const b = anchors[lo + 1];
  if (!a || !b) {
    return first.targetY;
  }
  const span = b.sourceY - a.sourceY;
  if (span <= 0) {
    return a.targetY;
  }
  const t = (sourcePos - a.sourceY) / span;
  return a.targetY + t * (b.targetY - a.targetY);
}

/**
 * Measure an element's vertical offset relative to its scrollable container's content top.
 */
export function getElementScrollTopOffset(
  el: HTMLElement,
  scrollContainer: HTMLElement,
): number {
  const elRect = el.getBoundingClientRect();
  const containerRect = scrollContainer.getBoundingClientRect();
  return elRect.top - containerRect.top + scrollContainer.scrollTop;
}

export interface PageCropBox {
  minX: number;
  maxX: number;
  widthRatio: number;
  isCropped: boolean;
}

const UNCROPPED_BOX: PageCropBox = {
  minX: 0,
  maxX: 1,
  widthRatio: 1,
  isCropped: false,
};

const CROP_BREATHING_PAD = 0.02;
const CROP_MIN_WIDTH_RATIO = 0.48;
const CROP_MAX_EFFECTIVE_RATIO = 0.94;

function clampUnit(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function sortedQuantile(sorted: number[], q: number): number {
  if (sorted.length === 0) {
    return 0;
  }
  if (sorted.length === 1) {
    return sorted[0] ?? 0;
  }
  const pos = (sorted.length - 1) * clampUnit(q);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  const loVal = sorted[lo] ?? sorted[0] ?? 0;
  const hiVal = sorted[hi] ?? loVal;
  return loVal + (hiVal - loVal) * (pos - lo);
}

function finalizeCropBox(rawMinX: number, rawMaxX: number): PageCropBox {
  if (!Number.isFinite(rawMinX) || !Number.isFinite(rawMaxX) || rawMaxX <= rawMinX) {
    return { ...UNCROPPED_BOX };
  }

  let minX = Math.max(0, rawMinX - CROP_BREATHING_PAD);
  let maxX = Math.min(1, rawMaxX + CROP_BREATHING_PAD);
  let widthRatio = maxX - minX;

  if (widthRatio < CROP_MIN_WIDTH_RATIO) {
    const center = (minX + maxX) / 2;
    minX = center - CROP_MIN_WIDTH_RATIO / 2;
    maxX = center + CROP_MIN_WIDTH_RATIO / 2;
    if (minX < 0) {
      maxX = Math.min(1, maxX - minX);
      minX = 0;
    }
    if (maxX > 1) {
      minX = Math.max(0, minX - (maxX - 1));
      maxX = 1;
    }
    widthRatio = maxX - minX;
  }

  if (widthRatio >= CROP_MAX_EFFECTIVE_RATIO) {
    return { ...UNCROPPED_BOX };
  }

  const finalMinX = Number(minX.toFixed(4));
  const finalMaxX = Number(maxX.toFixed(4));
  const finalWidthRatio = Number((finalMaxX - finalMinX).toFixed(4));
  if (finalWidthRatio >= CROP_MAX_EFFECTIVE_RATIO) {
    return { ...UNCROPPED_BOX };
  }

  return {
    minX: finalMinX,
    maxX: finalMaxX,
    widthRatio: finalWidthRatio,
    isCropped: true,
  };
}

/**
 * Compute robust document-level and per-page horizontal fit-content crop boxes
 * from parsed PDF layout blocks.
 *
 * Includes all substantive text, heading, figure, and equation blocks so wide
 * figures/tables are never clipped, while filtering tiny header/footer badges.
 */
export function computePdfHorizontalCrop(
  blocks: BlockItem[],
  pageSizes: Record<string, PageSize>,
): { docCrop: PageCropBox; pageCrops: Record<number, PageCropBox> } {
  if (blocks.length === 0) {
    return { docCrop: { ...UNCROPPED_BOX }, pageCrops: {} };
  }

  const substantiveByPage = new Map<number, Array<{ x0: number; x1: number }>>();
  const allValidByPage = new Map<number, Array<{ x0: number; x1: number }>>();

  for (const block of blocks) {
    const size = pageSizes[String(block.page_num)];
    if (
      !size ||
      !Number.isFinite(size.width) ||
      !Number.isFinite(size.height) ||
      size.width <= 0 ||
      size.height <= 0
    ) {
      continue;
    }

    const [bx0, by0, bx1, by1] = block.bbox;
    if (
      !Number.isFinite(bx0) ||
      !Number.isFinite(by0) ||
      !Number.isFinite(bx1) ||
      !Number.isFinite(by1)
    ) {
      continue;
    }

    const x0 = clampUnit(bx0 / size.width);
    const x1 = clampUnit(bx1 / size.width);
    const y0 = clampUnit(by0 / size.height);
    const y1 = clampUnit(by1 / size.height);

    if (x1 <= x0 || y1 < y0) {
      continue;
    }

    const span = { x0, x1 };
    const allList = allValidByPage.get(block.page_num);
    if (allList) {
      allList.push(span);
    } else {
      allValidByPage.set(block.page_num, [span]);
    }

    const isTinyHeaderOrFooterBadge = x1 - x0 < 0.16 && (y1 < 0.07 || y0 > 0.93);
    if (!isTinyHeaderOrFooterBadge) {
      const subList = substantiveByPage.get(block.page_num);
      if (subList) {
        subList.push(span);
      } else {
        substantiveByPage.set(block.page_num, [span]);
      }
    }
  }

  if (allValidByPage.size === 0) {
    return { docCrop: { ...UNCROPPED_BOX }, pageCrops: {} };
  }

  const pageRawBounds = new Map<number, { minX: number; maxX: number }>();
  const pageMinXs: number[] = [];
  const pageMaxXs: number[] = [];

  for (const [pageNum, allSpans] of allValidByPage.entries()) {
    const subSpans = substantiveByPage.get(pageNum);
    const spans = subSpans && subSpans.length > 0 ? subSpans : allSpans;
    let rawMinX = 1;
    let rawMaxX = 0;
    for (const s of spans) {
      if (s.x0 < rawMinX) rawMinX = s.x0;
      if (s.x1 > rawMaxX) rawMaxX = s.x1;
    }
    if (rawMaxX <= rawMinX) {
      continue;
    }
    pageRawBounds.set(pageNum, { minX: rawMinX, maxX: rawMaxX });
    pageMinXs.push(rawMinX);
    pageMaxXs.push(rawMaxX);
  }

  if (pageRawBounds.size === 0) {
    return { docCrop: { ...UNCROPPED_BOX }, pageCrops: {} };
  }

  pageMinXs.sort((a, b) => a - b);
  pageMaxXs.sort((a, b) => a - b);

  let docRawMinX = sortedQuantile(pageMinXs, 0.1);
  let docRawMaxX = sortedQuantile(pageMaxXs, 0.9);
  if (docRawMaxX <= docRawMinX) {
    docRawMinX = pageMinXs[0] ?? 0;
    docRawMaxX = pageMaxXs[pageMaxXs.length - 1] ?? 1;
  }

  const docCrop = finalizeCropBox(docRawMinX, docRawMaxX);
  const pageCrops: Record<number, PageCropBox> = {};

  for (const [pageNum, raw] of pageRawBounds.entries()) {
    const combinedMinX = Math.min(docRawMinX, raw.minX);
    const combinedMaxX = Math.max(docRawMaxX, raw.maxX);
    pageCrops[pageNum] = finalizeCropBox(combinedMinX, combinedMaxX);
  }

  return { docCrop, pageCrops };
}
