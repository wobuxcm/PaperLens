import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { BookmarkPlus, Check, Loader2, Trash2, X } from 'lucide-react';
import type {
  Box,
  HighlightColor,
  HighlightItem,
  HighlightPatchInput,
} from './api';

export interface HighlightColorMeta {
  label: string;
  hex: string;
}

export const HIGHLIGHT_COLORS: Record<HighlightColor, HighlightColorMeta> = {
  yellow: { label: '重点', hex: '#facc15' },
  green: { label: '方法', hex: '#4ade80' },
  blue: { label: '公式', hex: '#60a5fa' },
  red: { label: '疑问', hex: '#f87171' },
};

export const HIGHLIGHT_COLOR_ORDER: readonly HighlightColor[] = [
  'yellow',
  'green',
  'blue',
  'red',
] as const;

interface PdfHighlightOverlayProps {
  highlights: HighlightItem[];
  pulsingHighlightId: string | null;
  selectedHighlightId: string | null;
  previewRect?: Box | null;
  previewColor?: HighlightColor;
  interactive: boolean;
  onSelectHighlight: (highlight: HighlightItem, anchorRect: DOMRect) => void;
}

export const PdfHighlightOverlay: React.FC<PdfHighlightOverlayProps> = ({
  highlights,
  pulsingHighlightId,
  selectedHighlightId,
  previewRect = null,
  previewColor = 'yellow',
  interactive,
  onSelectHighlight,
}) => {
  if (highlights.length === 0 && !previewRect) {
    return null;
  }

  return (
    <div className="pl-hl-layer" aria-label="荧光高亮标注层">
      {highlights.map((hl) => {
        const isPulsing = hl.id === pulsingHighlightId;
        const isSelected = hl.id === selectedHighlightId;
        return hl.rects.map((rect, idx) => {
          const [x0, y0, x1, y1] = rect;
          const left = Math.max(0, Math.min(1, x0)) * 100;
          const top = Math.max(0, Math.min(1, y0)) * 100;
          const width = Math.max(0.2, (Math.min(1, x1) - Math.max(0, x0)) * 100);
          const height = Math.max(0.2, (Math.min(1, y1) - Math.max(0, y0)) * 100);
          const colorMeta = HIGHLIGHT_COLORS[hl.color] ?? HIGHLIGHT_COLORS.yellow;
          return (
            <div
              key={`${hl.id}-${idx}`}
              data-pl-hl-id={idx === 0 ? hl.id : undefined}
              data-no-canvas-pointer={interactive ? 'true' : undefined}
              className={[
                'pl-hl-rect',
                `pl-hl-${hl.color}`,
                isPulsing ? 'is-pulse' : '',
                isSelected ? 'is-selected' : '',
                interactive ? 'is-interactive' : '',
              ]
                .filter(Boolean)
                .join(' ')}
              style={{
                left: `${left.toFixed(3)}%`,
                top: `${top.toFixed(3)}%`,
                width: `${width.toFixed(3)}%`,
                height: `${height.toFixed(3)}%`,
                pointerEvents: interactive ? 'auto' : 'none',
              }}
              title={
                interactive
                  ? `${colorMeta.label}高亮${hl.note_text ? `：${hl.note_text}` : '（点击编辑或记入笔记）'}`
                  : undefined
              }
              onPointerDown={
                interactive
                  ? (e) => {
                      e.stopPropagation();
                    }
                  : undefined
              }
              onClick={
                interactive
                  ? (e) => {
                      e.stopPropagation();
                      onSelectHighlight(hl, e.currentTarget.getBoundingClientRect());
                    }
                  : undefined
              }
            />
          );
        });
      })}

      {previewRect && (
        <div
          className={`pl-hl-rect pl-hl-${previewColor} is-preview`}
          style={{
            left: `${(Math.max(0, previewRect[0]) * 100).toFixed(3)}%`,
            top: `${(Math.max(0, previewRect[1]) * 100).toFixed(3)}%`,
            width: `${Math.max(0.1, (Math.min(1, previewRect[2]) - Math.max(0, previewRect[0])) * 100).toFixed(3)}%`,
            height: `${Math.max(0.1, (Math.min(1, previewRect[3]) - Math.max(0, previewRect[1])) * 100).toFixed(3)}%`,
            pointerEvents: 'none',
          }}
        />
      )}
    </div>
  );
};

interface HighlightPopoverProps {
  highlight: HighlightItem;
  anchorRect: DOMRect;
  onUpdate?: (id: string, patch: HighlightPatchInput) => Promise<HighlightItem | null>;
  onDelete?: (id: string) => Promise<void>;
  onAppendToNote?: (highlight: HighlightItem) => void;
  onClose: () => void;
}

const POPOVER_WIDTH = 300;
const POPOVER_EST_HEIGHT = 270;
const VIEWPORT_MARGIN = 12;

export const HighlightPopover: React.FC<HighlightPopoverProps> = ({
  highlight,
  anchorRect,
  onUpdate,
  onDelete,
  onAppendToNote,
  onClose,
}) => {
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const [noteDraft, setNoteDraft] = useState(highlight.note_text);
  const [saving, setSaving] = useState(false);
  const [savedFlash, setSavedFlash] = useState(false);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    setNoteDraft(highlight.note_text);
    setSavedFlash(false);
  }, [highlight.id, highlight.note_text]);

  useEffect(() => {
    const onPointerDownOutside = (e: PointerEvent): void => {
      const target = e.target;
      if (!(target instanceof Node)) {
        return;
      }
      if (popoverRef.current?.contains(target)) {
        return;
      }
      onClose();
    };
    const onEsc = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    document.addEventListener('pointerdown', onPointerDownOutside);
    window.addEventListener('keydown', onEsc);
    return () => {
      document.removeEventListener('pointerdown', onPointerDownOutside);
      window.removeEventListener('keydown', onEsc);
    };
  }, [onClose]);

  const position = useMemo(() => {
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 800;

    let left = anchorRect.left + anchorRect.width / 2 - POPOVER_WIDTH / 2;
    left = Math.max(VIEWPORT_MARGIN, Math.min(left, vw - POPOVER_WIDTH - VIEWPORT_MARGIN));

    let top = anchorRect.bottom + 8;
    if (top + POPOVER_EST_HEIGHT > vh - VIEWPORT_MARGIN) {
      top = anchorRect.top - POPOVER_EST_HEIGHT - 8;
    }
    top = Math.max(VIEWPORT_MARGIN, Math.min(top, vh - POPOVER_EST_HEIGHT - VIEWPORT_MARGIN));

    return { left, top };
  }, [anchorRect]);

  const handleColorChange = async (color: HighlightColor): Promise<void> => {
    if (!onUpdate || color === highlight.color) {
      return;
    }
    setSaving(true);
    try {
      await onUpdate(highlight.id, { color });
    } finally {
      setSaving(false);
    }
  };

  const handleSaveNote = async (): Promise<void> => {
    if (!onUpdate) {
      return;
    }
    setSaving(true);
    try {
      await onUpdate(highlight.id, { note_text: noteDraft.trim() });
      setSavedFlash(true);
      window.setTimeout(() => setSavedFlash(false), 1400);
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (): Promise<void> => {
    if (!onDelete || deleting) {
      return;
    }
    setDeleting(true);
    try {
      await onDelete(highlight.id);
      onClose();
    } finally {
      setDeleting(false);
    }
  };

  const handleAppend = (): void => {
    if (!onAppendToNote) {
      return;
    }
    const merged: HighlightItem = {
      ...highlight,
      note_text: noteDraft.trim(),
    };
    onAppendToNote(merged);
  };

  const colorMeta = HIGHLIGHT_COLORS[highlight.color] ?? HIGHLIGHT_COLORS.yellow;
  const isDirty = noteDraft.trim() !== highlight.note_text.trim();

  return createPortal(
    <div
      ref={popoverRef}
      className="pl-hl-popover"
      role="dialog"
      aria-label="荧光高亮详情"
      data-no-canvas-pointer="true"
      style={{ left: position.left, top: position.top, width: POPOVER_WIDTH }}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="pl-hl-popover-head">
        <div className="pl-hl-popover-title">
          <span
            className={`pl-hl-dot pl-hl-dot-${highlight.color}`}
            style={{ backgroundColor: colorMeta.hex }}
            aria-hidden="true"
          />
          <strong>{colorMeta.label}</strong>
          <span className="pl-hl-page-chip">P.{highlight.page_num}</span>
        </div>
        <button
          type="button"
          className="pl-hl-close-btn"
          onClick={onClose}
          aria-label="关闭高亮浮窗"
        >
          <X size={14} />
        </button>
      </div>

      <div className="pl-hl-color-row" role="radiogroup" aria-label="切换高亮颜色">
        {HIGHLIGHT_COLOR_ORDER.map((c) => {
          const meta = HIGHLIGHT_COLORS[c];
          const active = c === highlight.color;
          return (
            <button
              key={c}
              type="button"
              role="radio"
              aria-checked={active}
              className={`pl-hl-color-btn ${active ? 'is-active' : ''}`}
              disabled={saving || !onUpdate}
              title={`切换为${meta.label}`}
              onClick={() => void handleColorChange(c)}
            >
              <span
                className={`pl-hl-dot pl-hl-dot-${c}`}
                style={{ backgroundColor: meta.hex }}
              />
              <span>{meta.label}</span>
            </button>
          );
        })}
      </div>

      {highlight.quote_text && (
        <div className="pl-hl-quote" title={highlight.quote_text}>
          {highlight.quote_text}
        </div>
      )}

      <div className="pl-hl-note-wrap">
        <textarea
          className="pl-hl-note-input"
          rows={3}
          value={noteDraft}
          onChange={(e) => setNoteDraft(e.target.value)}
          placeholder="写一句批注（Ctrl+Enter 保存）..."
          aria-label="高亮附注"
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              void handleSaveNote();
            }
          }}
        />
      </div>

      <div className="pl-hl-popover-actions">
        <div className="pl-hl-popover-left-ops">
          {onAppendToNote && (
            <button
              type="button"
              className="pl-hl-action-btn is-accent"
              onClick={handleAppend}
              title="将此高亮与附注一键追加到右侧精读笔记并保留双向跳转锚点"
            >
              <BookmarkPlus size={12} />
              记入笔记
            </button>
          )}
          {onUpdate && (
            <button
              type="button"
              className="pl-hl-action-btn"
              disabled={saving || (!isDirty && !savedFlash)}
              onClick={() => void handleSaveNote()}
            >
              {saving ? (
                <Loader2 size={12} className="spin" />
              ) : (
                <Check size={12} />
              )}
              {savedFlash ? '已保存' : '保存附注'}
            </button>
          )}
        </div>

        {onDelete && (
          <button
            type="button"
            className="pl-hl-action-btn is-danger"
            disabled={deleting}
            onClick={() => void handleDelete()}
            title="删除此条高亮"
            aria-label="删除高亮"
          >
            {deleting ? <Loader2 size={12} className="spin" /> : <Trash2 size={12} />}
            删除
          </button>
        )}
      </div>
    </div>,
    document.body,
  );
};
