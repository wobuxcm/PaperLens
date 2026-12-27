import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowUpRight,
  MessageCircleQuestion,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type { AskHistoryItem, Box } from './api';
import type { PageCropBox } from '../utils/bilingualSync';
import '../styles/ask-anchors.css';

export interface AskAnchorsLayerProps {
  items: AskHistoryItem[];
  paperId: string;
  pageNum: number;
  inkActive?: boolean;
  cropBox?: PageCropBox;
  onOpenItem: (item: AskHistoryItem) => void;
  onDeleteItem?: (item: AskHistoryItem) => void;
}

interface PositionedAnchor {
  item: AskHistoryItem;
  bbox: Box;
  displayIndex: number;
  rawCenterYPct: number;
  bubbleTopPct: number;
  boxLeftPct: number;
  boxTopPct: number;
  boxWidthPct: number;
  boxHeightPct: number;
  boxRightPct: number;
  dotVisible: boolean;
}

const MIN_TOP_PCT = 4;
const MAX_TOP_PCT = 94;
const PREFERRED_MIN_GAP_PCT = 4.6;
const PREVIEW_WIDTH = 292;
const PREVIEW_EST_HEIGHT = 178;
const VIEWPORT_MARGIN = 12;
const HOVER_CLOSE_DELAY_MS = 140;

function isValidBox(box: Box | null | undefined): box is Box {
  if (!Array.isArray(box) || box.length !== 4) {
    return false;
  }
  const [x0, y0, x1, y1] = box;
  return (
    Number.isFinite(x0) &&
    Number.isFinite(y0) &&
    Number.isFinite(x1) &&
    Number.isFinite(y1) &&
    x1 > x0 &&
    y1 > y0
  );
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function mapBoxToVisibleFrame(
  bbox: Box,
  cropBox?: PageCropBox,
): {
  leftPct: number;
  topPct: number;
  widthPct: number;
  heightPct: number;
  rightPct: number;
  centerYPct: number;
  dotVisible: boolean;
} {
  const [rawX0, rawY0, rawX1, rawY1] = bbox;
  const x0 = cropBox?.isCropped && cropBox.widthRatio > 0
    ? (rawX0 - cropBox.minX) / cropBox.widthRatio
    : rawX0;
  const x1 = cropBox?.isCropped && cropBox.widthRatio > 0
    ? (rawX1 - cropBox.minX) / cropBox.widthRatio
    : rawX1;

  const clampedX0 = clamp(x0, 0, 1);
  const clampedX1 = clamp(x1, 0, 1);
  const clampedY0 = clamp(rawY0, 0, 1);
  const clampedY1 = clamp(rawY1, 0, 1);

  const leftPct = clampedX0 * 100;
  const topPct = clampedY0 * 100;
  const widthPct = Math.max(0.8, (clampedX1 - clampedX0) * 100);
  const heightPct = Math.max(0.8, (clampedY1 - clampedY0) * 100);
  const rightPct = Math.min(100, leftPct + widthPct);
  const centerYPct = ((clampedY0 + clampedY1) / 2) * 100;

  return {
    leftPct,
    topPct,
    widthPct,
    heightPct,
    rightPct,
    centerYPct,
    dotVisible: x1 >= 0 && x1 <= 1.02,
  };
}

function relaxBubblePositions(rawCenters: number[]): number[] {
  const count = rawCenters.length;
  if (count === 0) {
    return [];
  }
  if (count === 1) {
    return [clamp(rawCenters[0] ?? 50, MIN_TOP_PCT, MAX_TOP_PCT)];
  }

  const span = MAX_TOP_PCT - MIN_TOP_PCT;
  const minGap = Math.min(PREFERRED_MIN_GAP_PCT, span / Math.max(1, count - 1));
  const positions = rawCenters.map((cy) => clamp(cy, MIN_TOP_PCT, MAX_TOP_PCT));

  // Forward pass: push overlapping lower bubbles down
  for (let i = 1; i < count; i += 1) {
    const prev = positions[i - 1] ?? MIN_TOP_PCT;
    const cur = positions[i] ?? prev;
    if (cur < prev + minGap) {
      positions[i] = prev + minGap;
    }
  }

  // Backward pass: keep the lowest bubble inside MAX_TOP_PCT
  const lastIdx = count - 1;
  if ((positions[lastIdx] ?? 0) > MAX_TOP_PCT) {
    positions[lastIdx] = MAX_TOP_PCT;
    for (let i = lastIdx - 1; i >= 0; i -= 1) {
      const next = positions[i + 1] ?? MAX_TOP_PCT;
      const cur = positions[i] ?? next;
      if (cur > next - minGap) {
        positions[i] = next - minGap;
      }
    }
  }

  return positions.map((p) => clamp(p, MIN_TOP_PCT, MAX_TOP_PCT));
}

function formatRelativeTime(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) {
    return '';
  }
  const diffSec = Math.floor((Date.now() - ts) / 1000);
  if (diffSec < 60) {
    return '刚刚';
  }
  if (diffSec < 3600) {
    return `${Math.floor(diffSec / 60)} 分钟前`;
  }
  if (diffSec < 86400) {
    return `${Math.floor(diffSec / 3600)} 小时前`;
  }
  const d = new Date(ts);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  return `${mm}-${dd} ${hh}:${min}`;
}

function summarizeAnswer(answer: string): string {
  return answer
    .replace(/```[\s\S]*?```/g, '[代码/公式]')
    .replace(/\$\$[\s\S]*?\$\$/g, '[公式]')
    .replace(/[#>*_`~]+/g, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

function computeLeftExpandedCardPos(
  anchorRect: DOMRect,
  estimatedHeight: number,
): { left: number; top: number } {
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
  const cardWidth = Math.min(PREVIEW_WIDTH, vw - VIEWPORT_MARGIN * 2);

  // Expand to the left of the bubble so it never clips off the right viewport edge
  let left = anchorRect.left - cardWidth - 10;
  if (left < VIEWPORT_MARGIN) {
    left = VIEWPORT_MARGIN;
  }
  if (left + cardWidth > vw - VIEWPORT_MARGIN) {
    left = vw - cardWidth - VIEWPORT_MARGIN;
  }

  let top = anchorRect.top + anchorRect.height / 2 - estimatedHeight / 2;
  top = clamp(top, VIEWPORT_MARGIN, Math.max(VIEWPORT_MARGIN, vh - estimatedHeight - VIEWPORT_MARGIN));

  return { left, top };
}

function stopInkPropagation(e: React.SyntheticEvent): void {
  e.stopPropagation();
}

export const AskAnchorsLayer: React.FC<AskAnchorsLayerProps> = ({
  items,
  paperId,
  pageNum,
  inkActive = false,
  cropBox,
  onOpenItem,
  onDeleteItem,
}) => {
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [hoveredPageBadge, setHoveredPageBadge] = useState(false);
  const [anchorRect, setAnchorRect] = useState<DOMRect | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const bubbleRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const badgeRef = useRef<HTMLButtonElement | null>(null);

  const clearCloseTimer = useCallback((): void => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const scheduleClose = useCallback((): void => {
    clearCloseTimer();
    closeTimerRef.current = window.setTimeout(() => {
      setHoveredId(null);
      setHoveredPageBadge(false);
      setAnchorRect(null);
      closeTimerRef.current = null;
    }, HOVER_CLOSE_DELAY_MS);
  }, [clearCloseTimer]);

  useEffect(() => {
    return () => {
      clearCloseTimer();
    };
  }, [clearCloseTimer]);

  useEffect(() => {
    if (inkActive) {
      clearCloseTimer();
      setHoveredId(null);
      setHoveredPageBadge(false);
      setAnchorRect(null);
    }
  }, [inkActive, clearCloseTimer]);

  // Dismiss stale hover preview when the user scrolls
  useEffect(() => {
    if (!hoveredId && !hoveredPageBadge) {
      return;
    }
    const handleScroll = (): void => {
      clearCloseTimer();
      setHoveredId(null);
      setHoveredPageBadge(false);
      setAnchorRect(null);
    };
    window.addEventListener('scroll', handleScroll, true);
    return () => window.removeEventListener('scroll', handleScroll, true);
  }, [hoveredId, hoveredPageBadge, clearCloseTimer]);

  const { anchoredItems, pageLevelItems } = useMemo(() => {
    const withBox: Array<{ item: AskHistoryItem; bbox: Box; rawCenterYPct: number }> = [];
    const withoutBox: AskHistoryItem[] = [];

    for (const item of items) {
      if (isValidBox(item.bbox)) {
        const [, y0, , y1] = item.bbox;
        withBox.push({
          item,
          bbox: item.bbox,
          rawCenterYPct: clamp(((y0 + y1) / 2) * 100, 0, 100),
        });
      } else {
        withoutBox.push(item);
      }
    }

    withBox.sort((a, b) => {
      const yDiff = a.rawCenterYPct - b.rawCenterYPct;
      if (Math.abs(yDiff) > 0.25) {
        return yDiff;
      }
      return (a.bbox[0] ?? 0) - (b.bbox[0] ?? 0);
    });

    const relaxedTops = relaxBubblePositions(withBox.map((entry) => entry.rawCenterYPct));
    const positioned: PositionedAnchor[] = withBox.map((entry, idx) => {
      const mapped = mapBoxToVisibleFrame(entry.bbox, cropBox);
      return {
        item: entry.item,
        bbox: entry.bbox,
        displayIndex: idx + 1,
        rawCenterYPct: mapped.centerYPct,
        bubbleTopPct: relaxedTops[idx] ?? mapped.centerYPct,
        boxLeftPct: mapped.leftPct,
        boxTopPct: mapped.topPct,
        boxWidthPct: mapped.widthPct,
        boxHeightPct: mapped.heightPct,
        boxRightPct: mapped.rightPct,
        dotVisible: mapped.dotVisible,
      };
    });

    return {
      anchoredItems: positioned,
      pageLevelItems: withoutBox,
    };
  }, [items, cropBox]);

  const hoveredAnchor = useMemo(
    () => (hoveredId ? anchoredItems.find((a) => a.item.id === hoveredId) ?? null : null),
    [anchoredItems, hoveredId],
  );

  if (items.length === 0) {
    return null;
  }

  const handleOpenBubbleHover = (anchor: PositionedAnchor): void => {
    if (inkActive) {
      return;
    }
    clearCloseTimer();
    const el = bubbleRefs.current.get(anchor.item.id);
    setHoveredPageBadge(false);
    setHoveredId(anchor.item.id);
    setAnchorRect(el ? el.getBoundingClientRect() : null);
  };

  const handleOpenPageBadgeHover = (): void => {
    if (inkActive) {
      return;
    }
    clearCloseTimer();
    setHoveredId(null);
    setHoveredPageBadge(true);
    setAnchorRect(badgeRef.current ? badgeRef.current.getBoundingClientRect() : null);
  };

  const connectorPath = hoveredAnchor
    ? (() => {
        const x1 = clamp(hoveredAnchor.boxRightPct, 0, 100);
        const y1 = clamp(hoveredAnchor.rawCenterYPct, 0, 100);
        const x2 = 100;
        const y2 = clamp(hoveredAnchor.bubbleTopPct, MIN_TOP_PCT, MAX_TOP_PCT);
        const midX = x1 + (x2 - x1) * 0.55;
        return `M ${x1.toFixed(2)} ${y1.toFixed(2)} C ${midX.toFixed(2)} ${y1.toFixed(2)}, ${midX.toFixed(2)} ${y2.toFixed(2)}, ${x2.toFixed(2)} ${y2.toFixed(2)}`;
      })()
    : null;

  const anchorCardPos = hoveredAnchor && anchorRect
    ? computeLeftExpandedCardPos(anchorRect, PREVIEW_EST_HEIGHT)
    : null;
  const pageBadgeEstHeight = Math.min(280, 74 + Math.min(pageLevelItems.length, 4) * 52);
  const pageBadgeCardPos = hoveredPageBadge && anchorRect
    ? computeLeftExpandedCardPos(anchorRect, pageBadgeEstHeight)
    : null;

  return (
    <div
      className={`pl-ask-anchors-layer${inkActive ? ' is-ink-active' : ''}`}
      data-paper-id={paperId}
      data-ask-page={pageNum}
      data-ink-ui="true"
      data-no-longpress="true"
      data-no-canvas-pointer="true"
      aria-label={`第 ${pageNum} 页问答锚点`}
    >
      {/* Dashed highlight box inside visible page frame when hovering an anchored bubble */}
      {hoveredAnchor && !inkActive && (
        <>
          <div className="pl-ask-anchor-clip" aria-hidden="true">
            <div
              className="pl-ask-anchor-box"
              style={{
                left: `${hoveredAnchor.boxLeftPct.toFixed(3)}%`,
                top: `${hoveredAnchor.boxTopPct.toFixed(3)}%`,
                width: `${hoveredAnchor.boxWidthPct.toFixed(3)}%`,
                height: `${hoveredAnchor.boxHeightPct.toFixed(3)}%`,
              }}
            />
          </div>

          {connectorPath && (
            <svg
              className="pl-ask-anchor-connector"
              viewBox="0 0 100 100"
              preserveAspectRatio="none"
              aria-hidden="true"
            >
              <path d={connectorPath} />
            </svg>
          )}

          {hoveredAnchor.dotVisible && (
            <span
              className="pl-ask-anchor-dot"
              aria-hidden="true"
              style={{
                left: `${hoveredAnchor.boxRightPct.toFixed(3)}%`,
                top: `${clamp(hoveredAnchor.rawCenterYPct, 0, 100).toFixed(3)}%`,
              }}
            />
          )}
        </>
      )}

      {/* Page-level Q&A badge (records without bbox) */}
      {pageLevelItems.length > 0 && (
        <button
          ref={badgeRef}
          type="button"
          className={`pl-ask-page-badge${hoveredPageBadge ? ' is-hovered' : ''}`}
          data-ink-ui="true"
          data-no-longpress="true"
          data-no-canvas-pointer="true"
          tabIndex={inkActive ? -1 : 0}
          aria-label={`查看第 ${pageNum} 页的 ${pageLevelItems.length} 条问答记录`}
          onPointerDown={stopInkPropagation}
          onMouseEnter={handleOpenPageBadgeHover}
          onMouseLeave={scheduleClose}
          onFocus={handleOpenPageBadgeHover}
          onBlur={scheduleClose}
          onClick={(e) => {
            e.stopPropagation();
            if (inkActive) {
              return;
            }
            const first = pageLevelItems[0];
            if (first) {
              onOpenItem(first);
            }
          }}
        >
          <MessageCircleQuestion size={12} aria-hidden="true" />
          <span>P.{pageNum} · {pageLevelItems.length} 条问答</span>
        </button>
      )}

      {/* Anchored right-edge bubbles (records with bbox) */}
      {anchoredItems.map((anchor) => {
        const isHovered = hoveredId === anchor.item.id;
        const isDef = anchor.item.mode === 'definition';
        return (
          <button
            key={anchor.item.id}
            ref={(el) => {
              if (el) {
                bubbleRefs.current.set(anchor.item.id, el);
              } else {
                bubbleRefs.current.delete(anchor.item.id);
              }
            }}
            type="button"
            className={[
              'pl-ask-anchor-bubble',
              isHovered ? 'is-hovered' : '',
              isDef ? 'is-definition' : '',
            ]
              .filter(Boolean)
              .join(' ')}
            style={{ top: `${anchor.bubbleTopPct.toFixed(3)}%` }}
            data-ask-anchor-id={anchor.item.id}
            data-ink-ui="true"
            data-no-longpress="true"
            data-no-canvas-pointer="true"
            tabIndex={inkActive ? -1 : 0}
            aria-label={`打开问答 #${anchor.displayIndex}：${anchor.item.question.slice(0, 40)}`}
            onPointerDown={stopInkPropagation}
            onMouseEnter={() => handleOpenBubbleHover(anchor)}
            onMouseLeave={scheduleClose}
            onFocus={() => handleOpenBubbleHover(anchor)}
            onBlur={scheduleClose}
            onClick={(e) => {
              e.stopPropagation();
              if (inkActive) {
                return;
              }
              setHoveredId(null);
              setAnchorRect(null);
              onOpenItem(anchor.item);
            }}
          >
            <MessageCircleQuestion size={11} aria-hidden="true" />
            <span>{anchor.displayIndex}</span>
          </button>
        );
      })}

      {/* Portal preview card for hovered anchored bubble */}
      {hoveredAnchor && anchorCardPos && !inkActive && createPortal(
        <div
          className="pl-ask-preview-card"
          role="tooltip"
          data-ink-ui="true"
          data-no-longpress="true"
          data-no-canvas-pointer="true"
          style={{ left: anchorCardPos.left, top: anchorCardPos.top }}
          onPointerDown={stopInkPropagation}
          onClick={(e) => {
            e.stopPropagation();
            setHoveredId(null);
            setAnchorRect(null);
            onOpenItem(hoveredAnchor.item);
          }}
          onMouseEnter={clearCloseTimer}
          onMouseLeave={scheduleClose}
        >
          <div className="pl-ask-preview-head">
            <div className="pl-ask-preview-meta">
              <span className="pl-ask-chip">P.{hoveredAnchor.item.page_num}</span>
              <span className={`pl-ask-chip${hoveredAnchor.item.model ? '' : ' is-local'}`}>
                {hoveredAnchor.item.model ? (
                  <>
                    <Sparkles size={10} aria-hidden="true" />
                    AI
                  </>
                ) : (
                  '本地'
                )}
              </span>
              {hoveredAnchor.item.mode === 'definition' && (
                <span className="pl-ask-chip is-def">符号</span>
              )}
              <span>{formatRelativeTime(hoveredAnchor.item.created_at)}</span>
            </div>
            {onDeleteItem && (
              <button
                type="button"
                className="pl-ask-preview-delete"
                data-ink-ui="true"
                data-no-longpress="true"
                data-no-canvas-pointer="true"
                aria-label="删除此条问答记录"
                title="删除此条问答记录"
                onPointerDown={stopInkPropagation}
                onClick={(e) => {
                  e.stopPropagation();
                  setHoveredId(null);
                  setAnchorRect(null);
                  onDeleteItem(hoveredAnchor.item);
                }}
              >
                <Trash2 size={12} />
              </button>
            )}
          </div>

          <div className="pl-ask-preview-question">
            {hoveredAnchor.item.question}
          </div>

          <div className="pl-ask-preview-answer">
            {summarizeAnswer(hoveredAnchor.item.answer) || '（无回答摘要）'}
          </div>

          <div className="pl-ask-preview-footer">
            <span>查看完整问答</span>
            <ArrowUpRight size={13} aria-hidden="true" />
          </div>
        </div>,
        document.body,
      )}

      {/* Portal preview card for page-level Q&A badge */}
      {hoveredPageBadge && pageBadgeCardPos && !inkActive && createPortal(
        <div
          className="pl-ask-preview-card"
          role="tooltip"
          data-ink-ui="true"
          data-no-longpress="true"
          data-no-canvas-pointer="true"
          style={{ left: pageBadgeCardPos.left, top: pageBadgeCardPos.top }}
          onPointerDown={stopInkPropagation}
          onClick={stopInkPropagation}
          onMouseEnter={clearCloseTimer}
          onMouseLeave={scheduleClose}
        >
          <div className="pl-ask-preview-head">
            <div className="pl-ask-preview-meta">
              <span className="pl-ask-chip">P.{pageNum}</span>
              <span>页级问答 · 共 {pageLevelItems.length} 条</span>
            </div>
          </div>

          <div className="pl-ask-preview-list">
            {pageLevelItems.slice(0, 4).map((entry) => (
              <button
                key={entry.id}
                type="button"
                className="pl-ask-preview-list-item"
                data-ink-ui="true"
                data-no-longpress="true"
                data-no-canvas-pointer="true"
                onPointerDown={stopInkPropagation}
                onClick={(e) => {
                  e.stopPropagation();
                  setHoveredPageBadge(false);
                  setAnchorRect(null);
                  onOpenItem(entry);
                }}
              >
                <div className="pl-ask-preview-meta">
                  <span className={`pl-ask-chip${entry.model ? '' : ' is-local'}`}>
                    {entry.model ? 'AI' : '本地'}
                  </span>
                  {entry.mode === 'definition' && (
                    <span className="pl-ask-chip is-def">符号</span>
                  )}
                  <span>{formatRelativeTime(entry.created_at)}</span>
                </div>
                <div className="pl-ask-preview-question">{entry.question}</div>
              </button>
            ))}
          </div>

          {pageLevelItems.length > 4 && (
            <div className="pl-ask-preview-list-more">
              其余 {pageLevelItems.length - 4} 条可在弹窗中查看
            </div>
          )}

          <div
            className="pl-ask-preview-footer"
            onClick={(e) => {
              e.stopPropagation();
              setHoveredPageBadge(false);
              setAnchorRect(null);
              const first = pageLevelItems[0];
              if (first) {
                onOpenItem(first);
              }
            }}
          >
            <span>打开最新问答</span>
            <ArrowUpRight size={13} aria-hidden="true" />
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
};
