export const TOUCH_SPOTLIGHT_OFFSET_MIN_PX = 56;
export const TOUCH_SPOTLIGHT_OFFSET_MAX_PX = 72;

export interface TouchSpotlightPoint {
  x: number;
  y: number;
  offsetY: number;
}

/**
 * Compute upward CSS-pixel offset for spotlight center on finger touch to prevent
 * fingertip occlusion. Apple Pencil (`pen`) and mouse (`mouse`) strictly return 0.
 */
export function getTouchSpotlightOffsetY(pointerType: string, radius: number): number {
  if (pointerType !== 'touch') {
    return 0;
  }
  const safeRadius = Number.isFinite(radius) ? radius : 60;
  const clampedRadius = Math.min(Math.max(safeRadius, 8), 160);
  return Math.max(
    TOUCH_SPOTLIGHT_OFFSET_MIN_PX,
    Math.min(
      TOUCH_SPOTLIGHT_OFFSET_MAX_PX,
      Math.round(TOUCH_SPOTLIGHT_OFFSET_MIN_PX + clampedRadius * 0.1),
    ),
  );
}

/**
 * Apply upward touch offset to viewport CSS coordinates in spotlight mode.
 * Non-touch pointers (`pen`, `mouse`) pass through untouched.
 */
export function applyTouchSpotlightOffset(
  clientX: number,
  clientY: number,
  pointerType: string,
  radius: number,
  minTop = 8,
): TouchSpotlightPoint {
  const offsetY = getTouchSpotlightOffsetY(pointerType, radius);
  if (offsetY === 0) {
    return { x: clientX, y: clientY, offsetY: 0 };
  }
  return {
    x: clientX,
    y: Math.max(minTop, clientY - offsetY),
    offsetY,
  };
}
