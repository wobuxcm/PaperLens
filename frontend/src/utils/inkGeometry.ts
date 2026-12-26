import type { Box, InkPoint, InkStrokeItem, InkTool } from '../research/api';

export interface TimedInkSample {
  x: number;
  y: number;
  pressure: number;
  t: number;
}

export interface CompositeInkOptions {
  background?: string;
  pattern?: 'dots' | 'grid' | 'blank';
  maxDimension?: number;
  pageWidthPx?: number;
  pageHeightPx?: number;
}

const COORD_PRECISION = 10000;
const MAX_BACKEND_POINTS = 2400;
const MAX_DATA_URL_LENGTH = 2_600_000;

export function clamp01(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.max(0, Math.min(1, value));
}

export function roundCoord(value: number): number {
  return Math.round(clamp01(value) * COORD_PRECISION) / COORD_PRECISION;
}

export function createStrokeId(): string {
  const ts = Date.now().toString(36);
  const rand = Math.random().toString(36).slice(2, 10);
  return `ink_${ts}_${rand}`;
}

/**
 * Detect whether a stylus actually emits varying pressure.
 * Most third-party iPad styluses and passive capacitive pens emit constant 0 or 0.5.
 */
export function hasRealPressureVariation(points: readonly InkPoint[]): boolean {
  if (points.length < 3) {
    return false;
  }
  let minP = 1;
  let maxP = 0;
  for (const pt of points) {
    const p = clamp01(pt[2]);
    if (p < minP) minP = p;
    if (p > maxP) maxP = p;
  }
  return maxP > 0.02 && maxP - minP > 0.06;
}

/**
 * Smooth raw pointer samples and apply velocity-aware pressure tapering
 * for third-party styluses that lack hardware pressure sensors.
 */
export function smoothTimedSamples(
  samples: readonly TimedInkSample[],
  tool: InkTool,
  opts?: { minStepNorm?: number; velocityScale?: number },
): InkPoint[] {
  if (samples.length === 0) {
    return [];
  }
  if (samples.length === 1) {
    const only = samples[0];
    if (!only) {
      return [];
    }
    return [[roundCoord(only.x), roundCoord(only.y), tool === 'highlighter' ? 0.5 : 0.55]];
  }

  const minStep = opts?.minStepNorm ?? 0.0012;
  const minStepSq = minStep * minStep;
  const velocityScale = opts?.velocityScale ?? 1;

  // Filter near-duplicate raw samples while preserving first and last point.
  const filtered: TimedInkSample[] = [];
  for (let i = 0; i < samples.length; i += 1) {
    const cur = samples[i];
    if (!cur) continue;
    const prev = filtered[filtered.length - 1];
    if (!prev || i === samples.length - 1) {
      filtered.push(cur);
      continue;
    }
    const dx = cur.x - prev.x;
    const dy = cur.y - prev.y;
    if (dx * dx + dy * dy >= minStepSq) {
      filtered.push(cur);
    }
  }

  const rawPoints: InkPoint[] = filtered.map((s) => [
    clamp01(s.x),
    clamp01(s.y),
    clamp01(s.pressure),
  ]);

  if (tool === 'highlighter') {
    // Gentle 3-point spatial smoothing, uniform crisp highlighter weight.
    return filtered.map((s, idx) => {
      if (idx === 0 || idx === filtered.length - 1) {
        return [roundCoord(s.x), roundCoord(s.y), 0.5];
      }
      const prev = filtered[idx - 1] ?? s;
      const next = filtered[idx + 1] ?? s;
      const sx = prev.x * 0.2 + s.x * 0.6 + next.x * 0.2;
      const sy = prev.y * 0.2 + s.y * 0.6 + next.y * 0.2;
      return [roundCoord(sx), roundCoord(sy), 0.5];
    });
  }

  const realPressure = hasRealPressureVariation(rawPoints);
  const result: InkPoint[] = [];
  let smoothedPressure = realPressure ? clamp01(filtered[0]?.pressure ?? 0.5) : 0.48;

  for (let i = 0; i < filtered.length; i += 1) {
    const cur = filtered[i];
    if (!cur) continue;
    const prev = i > 0 ? (filtered[i - 1] ?? cur) : cur;
    const next = i < filtered.length - 1 ? (filtered[i + 1] ?? cur) : cur;

    // Preserve exact endpoints; lightly denoise interior jitter from 60Hz third-party styluses.
    const sx = i === 0 || i === filtered.length - 1 ? cur.x : prev.x * 0.22 + cur.x * 0.56 + next.x * 0.22;
    const sy = i === 0 || i === filtered.length - 1 ? cur.y : prev.y * 0.22 + cur.y * 0.56 + next.y * 0.22;

    let targetP: number;
    if (realPressure) {
      targetP = Math.max(0.25, Math.min(1.0, cur.pressure));
    } else {
      const dist = Math.hypot(cur.x - prev.x, cur.y - prev.y);
      const dt = Math.max(4, cur.t - prev.t);
      const velocity = (dist * velocityScale) / dt; // scaled normalized units per ms
      // Slower deliberate strokes -> slightly fuller; faster sweeps -> subtly leaner.
      const velocityWeight = Math.max(0.36, Math.min(0.7, 0.66 - velocity * 140));
      // Subtle calligraphic taper at stroke start and end.
      const edgeTaper =
        i === 0
          ? 0.42
          : i === filtered.length - 1
            ? 0.36
            : i === filtered.length - 2
              ? 0.46
              : velocityWeight;
      targetP = edgeTaper;
    }

    smoothedPressure = i === 0 ? targetP : smoothedPressure * 0.62 + targetP * 0.38;
    result.push([roundCoord(sx), roundCoord(sy), roundCoord(smoothedPressure)]);
  }

  return result;
}

function perpendicularDistanceSq(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-12) {
    const ex = px - ax;
    const ey = py - ay;
    return ex * ex + ey * ey;
  }
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  const projX = ax + t * dx;
  const projY = ay + t * dy;
  const ex = px - projX;
  const ey = py - projY;
  return ex * ex + ey * ey;
}

function rdpIndices(points: readonly InkPoint[], epsilon: number): number[] {
  const n = points.length;
  if (n <= 2) {
    return n === 2 ? [0, 1] : n === 1 ? [0] : [];
  }

  const epsSq = epsilon * epsilon;
  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;

  // Iterative stack avoids call-stack overflow on long continuous strokes.
  const stack: Array<[number, number]> = [[0, n - 1]];
  while (stack.length > 0) {
    const range = stack.pop();
    if (!range) break;
    const [start, end] = range;
    if (end - start <= 1) continue;

    const pStart = points[start];
    const pEnd = points[end];
    if (!pStart || !pEnd) continue;

    let maxDistSq = -1;
    let maxIdx = start;
    for (let i = start + 1; i < end; i += 1) {
      const pt = points[i];
      if (!pt) continue;
      const distSq = perpendicularDistanceSq(pt[0], pt[1], pStart[0], pStart[1], pEnd[0], pEnd[1]);
      if (distSq > maxDistSq) {
        maxDistSq = distSq;
        maxIdx = i;
      }
    }

    if (maxDistSq > epsSq && maxIdx > start && maxIdx < end) {
      keep[maxIdx] = 1;
      stack.push([start, maxIdx], [maxIdx, end]);
    }
  }

  const kept: number[] = [];
  for (let i = 0; i < n; i += 1) {
    if (keep[i] === 1) {
      kept.push(i);
    }
  }
  return kept;
}

/**
 * Ramer-Douglas-Peucker simplification + 4-decimal rounding.
 * Guarantees output stays compact (~5-15KB/page) and strictly <= backend max point count.
 */
export function simplifyStrokePoints(points: readonly InkPoint[], epsilon = 0.0014): InkPoint[] {
  if (points.length === 0) {
    return [];
  }

  const normalized: InkPoint[] = [];
  for (let i = 0; i < points.length; i += 1) {
    const pt = points[i];
    if (!pt) continue;
    const rounded: InkPoint = [roundCoord(pt[0]), roundCoord(pt[1]), roundCoord(pt[2])];
    const prev = normalized[normalized.length - 1];
    if (
      !prev ||
      i === points.length - 1 ||
      prev[0] !== rounded[0] ||
      prev[1] !== rounded[1]
    ) {
      normalized.push(rounded);
    }
  }

  if (normalized.length <= 2) {
    return normalized;
  }

  let currentEps = Math.max(0.0002, epsilon);
  let indices = rdpIndices(normalized, currentEps);
  while (indices.length > MAX_BACKEND_POINTS && currentEps < 0.05) {
    currentEps *= 1.65;
    indices = rdpIndices(normalized, currentEps);
  }

  // Final safety cap if stroke still exceeds backend limit.
  if (indices.length > MAX_BACKEND_POINTS) {
    const stride = Math.ceil(indices.length / MAX_BACKEND_POINTS);
    const sampled: number[] = [];
    for (let i = 0; i < indices.length; i += stride) {
      const idx = indices[i];
      if (idx !== undefined) sampled.push(idx);
    }
    const lastIdx = indices[indices.length - 1];
    if (lastIdx !== undefined && sampled[sampled.length - 1] !== lastIdx) {
      sampled.push(lastIdx);
    }
    indices = sampled;
  }

  const out: InkPoint[] = [];
  for (const idx of indices) {
    const pt = normalized[idx];
    if (pt) out.push(pt);
  }
  return out;
}

/**
 * Snap predominantly horizontal highlighter strokes into a crisp magazine-style bar.
 */
export function maybeStraightenHighlighter(
  points: readonly InkPoint[],
  enabled = true,
): InkPoint[] {
  if (!enabled || points.length < 2) {
    return [...points];
  }

  let minX = 1;
  let maxX = 0;
  let minY = 1;
  let maxY = 0;
  let sumY = 0;

  for (const pt of points) {
    const x = clamp01(pt[0]);
    const y = clamp01(pt[1]);
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    sumY += y;
  }

  const dx = maxX - minX;
  const dy = maxY - minY;
  if (dy < 0.04 && dx > 0.03 && dy / dx < 0.16) {
    const avgY = roundCoord(sumY / points.length);
    return [
      [roundCoord(minX), avgY, 0.5],
      [roundCoord(maxX), avgY, 0.5],
    ];
  }

  return [...points];
}

export function computeStrokeBbox(points: readonly InkPoint[]): Box {
  if (points.length === 0) {
    return [0, 0, 0, 0];
  }
  let minX = 1;
  let minY = 1;
  let maxX = 0;
  let maxY = 0;
  for (const pt of points) {
    const x = clamp01(pt[0]);
    const y = clamp01(pt[1]);
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  const x0 = roundCoord(minX);
  const y0 = roundCoord(minY);
  const x1 = roundCoord(Math.max(minX, maxX));
  const y1 = roundCoord(Math.max(minY, maxY));
  return [x0, y0, x1, y1];
}

/**
 * Quadratic Bezier midpoint spline builder for silky smooth SVG strokes.
 */
export function buildStrokeSvgPath(
  points: readonly InkPoint[],
  viewBoxWidth = 1000,
  viewBoxHeight = 1000,
): string {
  const n = points.length;
  if (n === 0) {
    return '';
  }

  const fmt = (v: number): string => (Math.round(v * 100) / 100).toString();
  const p0 = points[0];
  if (!p0) {
    return '';
  }
  const x0 = p0[0] * viewBoxWidth;
  const y0 = p0[1] * viewBoxHeight;

  if (n === 1) {
    return `M ${fmt(x0)} ${fmt(y0)} L ${fmt(x0 + 0.05)} ${fmt(y0)}`;
  }

  if (n === 2) {
    const p1 = points[1];
    if (!p1) {
      return `M ${fmt(x0)} ${fmt(y0)} L ${fmt(x0 + 0.05)} ${fmt(y0)}`;
    }
    return `M ${fmt(x0)} ${fmt(y0)} L ${fmt(p1[0] * viewBoxWidth)} ${fmt(p1[1] * viewBoxHeight)}`;
  }

  const p1 = points[1];
  if (!p1) {
    return '';
  }
  const parts: string[] = [
    `M ${fmt(x0)} ${fmt(y0)}`,
    `L ${fmt(((p0[0] + p1[0]) * 0.5) * viewBoxWidth)} ${fmt(((p0[1] + p1[1]) * 0.5) * viewBoxHeight)}`,
  ];

  for (let i = 1; i < n - 1; i += 1) {
    const cur = points[i];
    const next = points[i + 1];
    if (!cur || !next) continue;
    const cx = cur[0] * viewBoxWidth;
    const cy = cur[1] * viewBoxHeight;
    const mx = ((cur[0] + next[0]) * 0.5) * viewBoxWidth;
    const my = ((cur[1] + next[1]) * 0.5) * viewBoxHeight;
    parts.push(`Q ${fmt(cx)} ${fmt(cy)} ${fmt(mx)} ${fmt(my)}`);
  }

  const last = points[n - 1];
  if (last) {
    parts.push(`L ${fmt(last[0] * viewBoxWidth)} ${fmt(last[1] * viewBoxHeight)}`);
  }
  return parts.join(' ');
}

/**
 * Compute subtle pressure-modulated effective stroke width for SVG rendering.
 */
export function computeEffectiveStrokeWidth(
  stroke: Pick<InkStrokeItem, 'tool' | 'width' | 'points'>,
  stageWidthPx: number,
): number {
  const basePx = Math.max(1, stroke.width * Math.max(240, stageWidthPx));
  if (stroke.tool === 'highlighter' || stroke.points.length === 0) {
    return basePx;
  }
  let sumP = 0;
  for (const pt of stroke.points) {
    sumP += clamp01(pt[2]);
  }
  const avgP = sumP / stroke.points.length;
  const factor = 0.84 + avgP * 0.34;
  return Math.max(1, basePx * factor);
}

/**
 * Draw a single stroke onto a 2D canvas with quadratic midpoint smoothing
 * and subtle per-segment velocity/pressure width modulation for pen strokes.
 */
export function drawStrokeOnCanvas(
  ctx: CanvasRenderingContext2D,
  points: readonly InkPoint[],
  style: { tool: InkTool; color: string; widthPx: number; opacity: number },
  transform: (nx: number, ny: number) => [number, number],
): void {
  const n = points.length;
  if (n === 0) {
    return;
  }

  ctx.save();
  ctx.strokeStyle = style.color;
  ctx.fillStyle = style.color;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.globalAlpha = style.opacity;
  ctx.globalCompositeOperation = style.tool === 'highlighter' ? 'multiply' : 'source-over';

  if (n === 1) {
    const only = points[0];
    if (only) {
      const [x, y] = transform(only[0], only[1]);
      const radius = Math.max(0.75, style.widthPx * 0.5);
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
    return;
  }

  if (style.tool === 'highlighter') {
    // Draw highlighter as one single path so translucent segments never double-darken at joints.
    ctx.lineWidth = Math.max(1, style.widthPx);
    const p0 = points[0];
    if (!p0) {
      ctx.restore();
      return;
    }
    const [x0, y0] = transform(p0[0], p0[1]);
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    if (n === 2) {
      const p1 = points[1];
      if (p1) {
        const [x1, y1] = transform(p1[0], p1[1]);
        ctx.lineTo(x1, y1);
      }
    } else {
      for (let i = 1; i < n - 1; i += 1) {
        const cur = points[i];
        const next = points[i + 1];
        if (!cur || !next) continue;
        const [cx, cy] = transform(cur[0], cur[1]);
        const [nx, ny] = transform(next[0], next[1]);
        ctx.quadraticCurveTo(cx, cy, (cx + nx) * 0.5, (cy + ny) * 0.5);
      }
      const last = points[n - 1];
      if (last) {
        const [lx, ly] = transform(last[0], last[1]);
        ctx.lineTo(lx, ly);
      }
    }
    ctx.stroke();
    ctx.restore();
    return;
  }

  // Pen tool: subtle smooth variable-width quadratic segments.
  const first = points[0];
  const second = points[1];
  if (!first || !second) {
    ctx.restore();
    return;
  }
  const [fx, fy] = transform(first[0], first[1]);
  const [sx, sy] = transform(second[0], second[1]);
  let prevMidX = (fx + sx) * 0.5;
  let prevMidY = (fy + sy) * 0.5;

  ctx.beginPath();
  ctx.lineWidth = Math.max(0.8, style.widthPx * (0.78 + clamp01(first[2]) * 0.44));
  ctx.moveTo(fx, fy);
  ctx.lineTo(prevMidX, prevMidY);
  ctx.stroke();

  for (let i = 1; i < n - 1; i += 1) {
    const cur = points[i];
    const next = points[i + 1];
    if (!cur || !next) continue;
    const [cx, cy] = transform(cur[0], cur[1]);
    const [nx, ny] = transform(next[0], next[1]);
    const midX = (cx + nx) * 0.5;
    const midY = (cy + ny) * 0.5;
    ctx.beginPath();
    ctx.lineWidth = Math.max(0.8, style.widthPx * (0.78 + clamp01(cur[2]) * 0.44));
    ctx.moveTo(prevMidX, prevMidY);
    ctx.quadraticCurveTo(cx, cy, midX, midY);
    ctx.stroke();
    prevMidX = midX;
    prevMidY = midY;
  }

  const last = points[n - 1];
  if (last) {
    const [lx, ly] = transform(last[0], last[1]);
    ctx.beginPath();
    ctx.lineWidth = Math.max(0.8, style.widthPx * (0.78 + clamp01(last[2]) * 0.44));
    ctx.moveTo(prevMidX, prevMidY);
    ctx.lineTo(lx, ly);
    ctx.stroke();
  }

  ctx.restore();
}

/**
 * Point-to-segment distance hit test for stroke-based eraser.
 */
export function hitTestStroke(
  stroke: InkStrokeItem,
  nx: number,
  ny: number,
  radius: number,
  aspectRatio = 1,
): boolean {
  const safeAspect = Number.isFinite(aspectRatio) && aspectRatio > 0.1 ? aspectRatio : 1;
  const hitRadius = Math.max(0.004, radius) + stroke.width * 0.55;
  const [bx0, by0, bx1, by1] = stroke.bbox;
  const yPad = hitRadius / safeAspect;

  if (nx < bx0 - hitRadius || nx > bx1 + hitRadius || ny < by0 - yPad || ny > by1 + yPad) {
    return false;
  }

  const pts = stroke.points;
  if (pts.length === 0) {
    return false;
  }
  const hitRadiusSq = hitRadius * hitRadius;
  const qy = ny * safeAspect;

  if (pts.length === 1) {
    const only = pts[0];
    if (!only) return false;
    const dx = nx - only[0];
    const dy = qy - only[1] * safeAspect;
    return dx * dx + dy * dy <= hitRadiusSq;
  }

  for (let i = 0; i < pts.length - 1; i += 1) {
    const a = pts[i];
    const b = pts[i + 1];
    if (!a || !b) continue;
    const distSq = perpendicularDistanceSq(
      nx,
      qy,
      a[0],
      a[1] * safeAspect,
      b[0],
      b[1] * safeAspect,
    );
    if (distSq <= hitRadiusSq) {
      return true;
    }
  }
  return false;
}

/**
 * Compute and validate a normalized lasso selection bounding box.
 */
export function computeLassoBox(points: ReadonlyArray<readonly [number, number]>): Box | null {
  if (points.length < 2) {
    return null;
  }
  let minX = 1;
  let minY = 1;
  let maxX = 0;
  let maxY = 0;

  for (const pt of points) {
    const x = clamp01(pt[0]);
    const y = clamp01(pt[1]);
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }

  if (maxX - minX < 0.025 || maxY - minY < 0.015) {
    return null;
  }

  return [roundCoord(minX), roundCoord(minY), roundCoord(maxX), roundCoord(maxY)];
}

function isPointInPolygon(
  x: number,
  y: number,
  polygon: ReadonlyArray<readonly [number, number]>,
): boolean {
  let inside = false;
  const n = polygon.length;
  for (let i = 0, j = n - 1; i < n; j = i, i += 1) {
    const pi = polygon[i];
    const pj = polygon[j];
    if (!pi || !pj) continue;
    const xi = pi[0];
    const yi = pi[1];
    const xj = pj[0];
    const yj = pj[1];
    const intersects =
      yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-12) + xi;
    if (intersects) {
      inside = !inside;
    }
  }
  return inside;
}

function ccw(ax: number, ay: number, bx: number, by: number, cx: number, cy: number): number {
  return (cy - ay) * (bx - ax) - (by - ay) * (cx - ax);
}

function onSegment(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  px: number,
  py: number,
): boolean {
  return (
    px >= Math.min(ax, bx) - 1e-9 &&
    px <= Math.max(ax, bx) + 1e-9 &&
    py >= Math.min(ay, by) - 1e-9 &&
    py <= Math.max(ay, by) + 1e-9
  );
}

function segmentsIntersect(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number,
): boolean {
  const o1 = ccw(ax, ay, bx, by, cx, cy);
  const o2 = ccw(ax, ay, bx, by, dx, dy);
  const o3 = ccw(cx, cy, dx, dy, ax, ay);
  const o4 = ccw(cx, cy, dx, dy, bx, by);

  if (((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) && ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0))) {
    return true;
  }
  if (Math.abs(o1) < 1e-10 && onSegment(ax, ay, bx, by, cx, cy)) return true;
  if (Math.abs(o2) < 1e-10 && onSegment(ax, ay, bx, by, dx, dy)) return true;
  if (Math.abs(o3) < 1e-10 && onSegment(cx, cy, dx, dy, ax, ay)) return true;
  if (Math.abs(o4) < 1e-10 && onSegment(cx, cy, dx, dy, bx, by)) return true;
  return false;
}

/**
 * Select all strokes whose points or segments fall inside or intersect a normalized lasso polygon.
 */
export function selectStrokesInLasso(
  strokes: readonly InkStrokeItem[],
  polygonNorm: ReadonlyArray<readonly [number, number]>,
): InkStrokeItem[] {
  if (strokes.length === 0 || polygonNorm.length < 2) {
    return [];
  }

  let lx0 = 1;
  let ly0 = 1;
  let lx1 = 0;
  let ly1 = 0;
  for (const pt of polygonNorm) {
    const x = clamp01(pt[0]);
    const y = clamp01(pt[1]);
    if (x < lx0) lx0 = x;
    if (y < ly0) ly0 = y;
    if (x > lx1) lx1 = x;
    if (y > ly1) ly1 = y;
  }

  // Require meaningful drag span so accidental tiny taps deselect cleanly.
  if (lx1 - lx0 < 0.008 && ly1 - ly0 < 0.008) {
    return [];
  }

  const usePolygon = polygonNorm.length >= 3;
  const selected: InkStrokeItem[] = [];

  for (const stroke of strokes) {
    const [bx0, by0, bx1, by1] = stroke.bbox;
    const pad = Math.max(0.002, stroke.width * 0.5);
    if (bx1 + pad < lx0 || bx0 - pad > lx1 || by1 + pad < ly0 || by0 - pad > ly1) {
      continue;
    }

    if (!usePolygon) {
      selected.push(stroke);
      continue;
    }

    const pts = stroke.points;
    let matched = false;
    for (let i = 0; i < pts.length; i += 1) {
      const pt = pts[i];
      if (!pt) continue;
      if (isPointInPolygon(pt[0], pt[1], polygonNorm)) {
        matched = true;
        break;
      }
      if (i > 0) {
        const prev = pts[i - 1];
        if (!prev) continue;
        const midX = (prev[0] + pt[0]) * 0.5;
        const midY = (prev[1] + pt[1]) * 0.5;
        if (isPointInPolygon(midX, midY, polygonNorm)) {
          matched = true;
          break;
        }
        // Catch long straight strokes (e.g. fraction bars) crossing through the lasso loop.
        for (let e = 0; e < polygonNorm.length; e += 1) {
          const ea = polygonNorm[e];
          const eb = polygonNorm[(e + 1) % polygonNorm.length];
          if (!ea || !eb) continue;
          if (segmentsIntersect(prev[0], prev[1], pt[0], pt[1], ea[0], ea[1], eb[0], eb[1])) {
            matched = true;
            break;
          }
        }
        if (matched) break;
      }
    }

    if (matched) {
      selected.push(stroke);
    }
  }

  return selected;
}

/**
 * Clamp a group translation delta (dx, dy) so every stroke stays within [0, 1]
 * while preserving exact relative spacing between all strokes in the group.
 */
export function clampGroupTranslation(
  strokes: readonly InkStrokeItem[],
  dx: number,
  dy: number,
): [number, number] {
  if (strokes.length === 0) {
    return [0, 0];
  }
  let minX = 1;
  let minY = 1;
  let maxX = 0;
  let maxY = 0;
  let hasPoint = false;

  for (const stroke of strokes) {
    for (const pt of stroke.points) {
      hasPoint = true;
      if (pt[0] < minX) minX = pt[0];
      if (pt[1] < minY) minY = pt[1];
      if (pt[0] > maxX) maxX = pt[0];
      if (pt[1] > maxY) maxY = pt[1];
    }
  }
  if (!hasPoint) {
    return [0, 0];
  }

  const safeDx = Number.isFinite(dx) ? dx : 0;
  const safeDy = Number.isFinite(dy) ? dy : 0;
  const clampedDx = Math.max(-minX, Math.min(1 - maxX, safeDx));
  const clampedDy = Math.max(-minY, Math.min(1 - maxY, safeDy));
  return [clampedDx, clampedDy];
}

/**
 * Translate a group of strokes together, clamping the group delta rigidly within [0, 1]
 * and recomputing 4-decimal rounded points and bbox for backend upsert.
 */
export function translateStrokesGroup(
  strokes: readonly InkStrokeItem[],
  dx: number,
  dy: number,
): InkStrokeItem[] {
  if (strokes.length === 0) {
    return [];
  }
  const [clampedDx, clampedDy] = clampGroupTranslation(strokes, dx, dy);
  return strokes.map((stroke) => {
    const nextPoints: InkPoint[] = stroke.points.map((pt) => [
      roundCoord(pt[0] + clampedDx),
      roundCoord(pt[1] + clampedDy),
      roundCoord(pt[2]),
    ]);
    return {
      ...stroke,
      points: nextPoints,
      bbox: computeStrokeBbox(nextPoints),
    };
  });
}

/**
 * Compute an auto-padded bounding box around a set of scratchpad strokes for crisp AI Vision input.
 */
export function computeStrokesUnionBox(
  strokes: readonly InkStrokeItem[],
  padding = 0.06,
  minSpan = 0.36,
): Box {
  if (strokes.length === 0) {
    return [0, 0, 1, 1];
  }
  let minX = 1;
  let minY = 1;
  let maxX = 0;
  let maxY = 0;
  for (const stroke of strokes) {
    const [x0, y0, x1, y1] = stroke.bbox;
    if (x0 < minX) minX = x0;
    if (y0 < minY) minY = y0;
    if (x1 > maxX) maxX = x1;
    if (y1 > maxY) maxY = y1;
  }

  let x0 = clamp01(minX - padding);
  let y0 = clamp01(minY - padding);
  let x1 = clamp01(maxX + padding);
  let y1 = clamp01(maxY + padding);

  if (x1 - x0 < minSpan) {
    const cx = (x0 + x1) * 0.5;
    x0 = clamp01(cx - minSpan * 0.5);
    x1 = clamp01(x0 + minSpan);
    if (x1 - x0 < minSpan) {
      x0 = clamp01(x1 - minSpan);
    }
  }
  if (y1 - y0 < minSpan) {
    const cy = (y0 + y1) * 0.5;
    y0 = clamp01(cy - minSpan * 0.5);
    y1 = clamp01(y0 + minSpan);
    if (y1 - y0 < minSpan) {
      y0 = clamp01(y1 - minSpan);
    }
  }

  return [roundCoord(x0), roundCoord(y0), roundCoord(x1), roundCoord(y1)];
}

function drawScratchpadPattern(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  pattern: 'dots' | 'grid' | 'blank',
): void {
  if (pattern === 'blank') {
    return;
  }
  const spacing = Math.max(18, Math.round(Math.min(width, height) / 28));
  ctx.save();
  if (pattern === 'dots') {
    ctx.fillStyle = 'rgba(100, 116, 139, 0.24)';
    for (let y = spacing; y < height; y += spacing) {
      for (let x = spacing; x < width; x += spacing) {
        ctx.beginPath();
        ctx.arc(x, y, 1.15, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  } else {
    ctx.strokeStyle = 'rgba(100, 116, 139, 0.14)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = spacing; x < width; x += spacing) {
      ctx.moveTo(x + 0.5, 0);
      ctx.lineTo(x + 0.5, height);
    }
    for (let y = spacing; y < height; y += spacing) {
      ctx.moveTo(0, y + 0.5);
      ctx.lineTo(width, y + 0.5);
    }
    ctx.stroke();
  }
  ctx.restore();
}

/**
 * Composite cropped PDF canvas (or clean scratchpad background) + overlapping vector ink
 * into a crisp PNG (or JPEG fallback if oversized) data URL, capped at max 1280px longest side.
 */
export function compositeCanvasWithInk(
  sourceCanvas: HTMLCanvasElement | null,
  strokes: readonly InkStrokeItem[],
  bbox: Box,
  options?: CompositeInkOptions,
): string | null {
  if (typeof document === 'undefined') {
    return null;
  }

  const x0 = clamp01(bbox[0]);
  const y0 = clamp01(bbox[1]);
  const x1 = clamp01(bbox[2]);
  const y1 = clamp01(bbox[3]);
  const bw = x1 - x0;
  const bh = y1 - y0;
  if (bw <= 0.005 || bh <= 0.005) {
    return null;
  }

  const maxDim = Math.max(256, Math.min(2048, options?.maxDimension ?? 1280));
  const hasSource = Boolean(sourceCanvas && sourceCanvas.width > 0 && sourceCanvas.height > 0);
  const fullW = hasSource && sourceCanvas ? sourceCanvas.width : Math.max(400, options?.pageWidthPx ?? 1000);
  const fullH = hasSource && sourceCanvas ? sourceCanvas.height : Math.max(400, options?.pageHeightPx ?? 1280);

  let outW = Math.max(1, Math.round(bw * fullW));
  let outH = Math.max(1, Math.round(bh * fullH));
  const longest = Math.max(outW, outH);
  if (longest > maxDim) {
    const scale = maxDim / longest;
    outW = Math.max(1, Math.round(outW * scale));
    outH = Math.max(1, Math.round(outH * scale));
  } else if (!hasSource && longest < 720) {
    // Upscale tiny scratchpad crops moderately for legible LaTeX Vision OCR.
    const scale = Math.min(2.2, 720 / longest);
    outW = Math.max(1, Math.round(outW * scale));
    outH = Math.max(1, Math.round(outH * scale));
  }

  const offscreen = document.createElement('canvas');
  offscreen.width = outW;
  offscreen.height = outH;

  try {
    const ctx = offscreen.getContext('2d');
    if (!ctx) {
      return null;
    }

    ctx.fillStyle = options?.background ?? '#ffffff';
    ctx.fillRect(0, 0, outW, outH);

    if (hasSource && sourceCanvas) {
      const sx = x0 * sourceCanvas.width;
      const sy = y0 * sourceCanvas.height;
      const sw = bw * sourceCanvas.width;
      const sh = bh * sourceCanvas.height;
      ctx.drawImage(sourceCanvas, sx, sy, sw, sh, 0, 0, outW, outH);
    } else if (options?.pattern) {
      drawScratchpadPattern(ctx, outW, outH, options.pattern);
    }

    const overlapping = strokes.filter((stroke) => {
      const pad = Math.max(0.01, stroke.width);
      const [sx0, sy0, sx1, sy1] = stroke.bbox;
      return sx1 + pad >= x0 && sx0 - pad <= x1 && sy1 + pad >= y0 && sy0 - pad <= y1;
    });

    const highlighters = overlapping.filter((s) => s.tool === 'highlighter');
    const pens = overlapping.filter((s) => s.tool === 'pen');
    const fullOutWidthPx = outW / bw;
    const mapPoint = (nx: number, ny: number): [number, number] => [
      ((nx - x0) / bw) * outW,
      ((ny - y0) / bh) * outH,
    ];

    for (const stroke of highlighters) {
      drawStrokeOnCanvas(
        ctx,
        stroke.points,
        {
          tool: stroke.tool,
          color: stroke.color,
          widthPx: stroke.width * fullOutWidthPx,
          opacity: stroke.opacity,
        },
        mapPoint,
      );
    }

    for (const stroke of pens) {
      drawStrokeOnCanvas(
        ctx,
        stroke.points,
        {
          tool: stroke.tool,
          color: stroke.color,
          widthPx: stroke.width * fullOutWidthPx,
          opacity: stroke.opacity,
        },
        mapPoint,
      );
    }

    const pngUrl = offscreen.toDataURL('image/png');
    if (pngUrl.length <= MAX_DATA_URL_LENGTH) {
      return pngUrl;
    }
    const jpegUrl = offscreen.toDataURL('image/jpeg', 0.9);
    return jpegUrl.length <= MAX_DATA_URL_LENGTH ? jpegUrl : offscreen.toDataURL('image/jpeg', 0.78);
  } finally {
    // Release backing store immediately for iPadOS Safari canvas memory safety.
    offscreen.width = 0;
    offscreen.height = 0;
  }
}
