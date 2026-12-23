import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  BookOpenText,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Image as ImageIcon,
  Maximize2,
  Pin,
  Sigma,
  Table2,
  Trash2,
  X,
} from 'lucide-react';
import type { PinnedReferenceItem, ReferenceKind } from '../types/paper';

export interface PinnedFiguresDockProps {
  items: PinnedReferenceItem[];
  isOpen: boolean;
  onClose: () => void;
  onRemoveItem: (id: string) => void;
  onClearAll: () => void;
  onJumpToPage: (pageNum: number) => void;
}

function getKindIcon(kind: ReferenceKind, size = 12): React.ReactNode {
  switch (kind) {
    case 'figure':
      return <ImageIcon size={size} />;
    case 'table':
      return <Table2 size={size} />;
    case 'equation':
      return <Sigma size={size} />;
    case 'citation':
      return <BookOpenText size={size} />;
  }
}

function pickDockImageUrl(
  item: PinnedReferenceItem,
  failedUrls: Set<string>,
): string | null {
  if (item.cropUrl && !failedUrls.has(item.cropUrl)) {
    return item.cropUrl;
  }
  if (item.imageUrl && !failedUrls.has(item.imageUrl)) {
    return item.imageUrl;
  }
  return null;
}

export const PinnedFiguresDock: React.FC<PinnedFiguresDockProps> = ({
  items,
  isOpen,
  onClose,
  onRemoveItem,
  onClearAll,
  onJumpToPage,
}) => {
  const [isMinimized, setIsMinimized] = useState(false);
  const [activeId, setActiveId] = useState<string>('');
  const [failedMap, setFailedMap] = useState<Record<string, string[]>>({});
  const [lightboxItem, setLightboxItem] = useState<{
    url: string;
    title: string;
    caption: string;
  } | null>(null);
  const prevIdsRef = useRef<string[]>([]);

  useEffect(() => {
    const currentIds = items.map((item) => item.id);
    const prevIds = prevIdsRef.current;
    const newlyAddedId = [...currentIds].reverse().find((id) => !prevIds.includes(id));

    if (newlyAddedId) {
      setActiveId(newlyAddedId);
      setIsMinimized(false);
    } else if (!currentIds.includes(activeId)) {
      setActiveId(currentIds[0] ?? '');
    }
    prevIdsRef.current = currentIds;
  }, [items, activeId]);

  useEffect(() => {
    if (!lightboxItem) {
      return;
    }
    const handleKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setLightboxItem(null);
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [lightboxItem]);

  useEffect(() => {
    if (!isOpen) {
      setLightboxItem(null);
    }
  }, [isOpen]);

  const activeItem = useMemo(() => {
    if (items.length === 0) {
      return null;
    }
    return items.find((item) => item.id === activeId) ?? items[0] ?? null;
  }, [items, activeId]);

  const activeImageUrl = useMemo(() => {
    if (!activeItem) {
      return null;
    }
    const failedUrls = new Set(failedMap[activeItem.id] ?? []);
    return pickDockImageUrl(activeItem, failedUrls);
  }, [activeItem, failedMap]);

  if (!isOpen) {
    return null;
  }

  const stopAll = (e: React.SyntheticEvent): void => {
    e.stopPropagation();
  };

  const handleImageError = (itemId: string, badUrl: string): void => {
    setFailedMap((prev) => {
      const existing = prev[itemId] ?? [];
      if (existing.includes(badUrl)) {
        return prev;
      }
      return { ...prev, [itemId]: [...existing, badUrl] };
    });
  };

  return (
    <>
      <aside
        className={`pinned-figures-dock ${isMinimized ? 'is-minimized' : ''}`}
        aria-label="钉住对照窗"
        data-no-canvas-pointer="true"
        onPointerDown={stopAll}
        onPointerMove={stopAll}
        onPointerUp={stopAll}
        onClick={stopAll}
        onDoubleClick={stopAll}
      >
        <div className="pinned-dock-header">
          <div className="pinned-dock-title-group">
            <span className="pinned-dock-icon">
              <Pin size={13} />
            </span>
            <span className="pinned-dock-title">图表对照窗</span>
            <span className="pinned-dock-count">{items.length}</span>
            {isMinimized && activeItem && (
              <span className="pinned-dock-min-label">· {activeItem.displayLabel}</span>
            )}
          </div>

          <div className="pinned-dock-header-actions">
            {items.length > 1 && !isMinimized && (
              <button
                type="button"
                className="pinned-dock-text-btn"
                title="清空全部钉住项"
                onClick={onClearAll}
              >
                <Trash2 size={12} />
                清空
              </button>
            )}
            <button
              type="button"
              className="pinned-dock-icon-btn"
              title={isMinimized ? '展开对照窗' : '最小化对照窗'}
              aria-label={isMinimized ? '展开对照窗' : '最小化对照窗'}
              onClick={() => setIsMinimized((prev) => !prev)}
            >
              {isMinimized ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
            </button>
            <button
              type="button"
              className="pinned-dock-icon-btn"
              title="关闭对照窗"
              aria-label="关闭对照窗"
              onClick={onClose}
            >
              <X size={14} />
            </button>
          </div>
        </div>

        {!isMinimized && (
          <>
            {items.length === 0 ? (
              <div className="pinned-dock-empty">
                <p>暂未钉住任何图表或公式</p>
                <span>悬停或点击正文引用（如 Fig. 2、Eq. (4)、[12]），即可点击「钉住对照」固定于此。</span>
              </div>
            ) : (
              <>
                <div className="pinned-dock-tabs" role="tablist" aria-label="已钉住项目">
                  {items.map((item) => {
                    const isActive = activeItem?.id === item.id;
                    return (
                      <div
                        key={item.id}
                        className={`pinned-dock-tab kind-${item.kind} ${isActive ? 'is-active' : ''}`}
                      >
                        <button
                          type="button"
                          role="tab"
                          aria-selected={isActive}
                          className="pinned-dock-tab-btn"
                          onClick={() => setActiveId(item.id)}
                          title={`${item.displayLabel} (P.${item.pageNum})`}
                        >
                          {getKindIcon(item.kind, 11)}
                          <span className="pinned-dock-tab-label">{item.displayLabel}</span>
                        </button>
                        <button
                          type="button"
                          className="pinned-dock-tab-close"
                          aria-label={`移除 ${item.displayLabel}`}
                          title={`移除 ${item.displayLabel}`}
                          onClick={() => onRemoveItem(item.id)}
                        >
                          <X size={10} />
                        </button>
                      </div>
                    );
                  })}
                </div>

                {activeItem && (
                  <div className="pinned-dock-body">
                    {activeImageUrl && (
                      <div
                        className={`pinned-dock-media ${
                          activeItem.kind === 'equation' ? 'is-equation' : ''
                        }`}
                        role="button"
                        tabIndex={0}
                        title="点击放大全屏对照"
                        onClick={() =>
                          setLightboxItem({
                            url: activeImageUrl,
                            title: `${activeItem.displayLabel} · P.${activeItem.pageNum}`,
                            caption: activeItem.captionOrText,
                          })
                        }
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            setLightboxItem({
                              url: activeImageUrl,
                              title: `${activeItem.displayLabel} · P.${activeItem.pageNum}`,
                              caption: activeItem.captionOrText,
                            });
                          }
                        }}
                      >
                        <img
                          src={activeImageUrl}
                          alt={activeItem.displayLabel}
                          onError={() => handleImageError(activeItem.id, activeImageUrl)}
                        />
                        <span className="ref-media-zoom-hint" aria-hidden="true">
                          <Maximize2 size={12} />
                          放大
                        </span>
                      </div>
                    )}

                    <div
                      className={`pinned-dock-caption-wrap ${
                        activeItem.kind === 'citation' ? 'is-citation' : ''
                      }`}
                    >
                      {activeItem.captionOrText ? (
                        <p
                          className={
                            activeItem.kind === 'equation'
                              ? 'pinned-dock-equation-text'
                              : 'pinned-dock-caption'
                          }
                        >
                          {activeItem.captionOrText}
                        </p>
                      ) : (
                        <p className="pinned-dock-caption is-muted">暂无文字说明</p>
                      )}
                    </div>

                    <div className="pinned-dock-footer">
                      <button
                        type="button"
                        className="ref-action-btn ref-jump-btn"
                        onClick={() => onJumpToPage(activeItem.pageNum)}
                      >
                        <ExternalLink size={12} />
                        跳回 P.{activeItem.pageNum}
                      </button>
                      <button
                        type="button"
                        className="ref-action-btn ref-remove-btn"
                        onClick={() => onRemoveItem(activeItem.id)}
                      >
                        <Trash2 size={12} />
                        移除
                      </button>
                    </div>
                  </div>
                )}
              </>
            )}
          </>
        )}
      </aside>

      {lightboxItem &&
        createPortal(
          <div
            className="ref-lightbox-backdrop"
            data-no-canvas-pointer="true"
            onPointerDown={stopAll}
            onPointerMove={stopAll}
            onPointerUp={stopAll}
            onClick={() => setLightboxItem(null)}
          >
            <div className="ref-lightbox-dialog" onClick={stopAll}>
              <div className="ref-lightbox-header">
                <span className="ref-lightbox-title">{lightboxItem.title}</span>
                <button
                  type="button"
                  className="ref-lightbox-close"
                  aria-label="关闭放大视图"
                  onClick={() => setLightboxItem(null)}
                >
                  <X size={18} />
                </button>
              </div>
              <div className="ref-lightbox-stage">
                <img src={lightboxItem.url} alt={lightboxItem.title} />
              </div>
              {lightboxItem.caption && (
                <p className="ref-lightbox-caption">{lightboxItem.caption}</p>
              )}
            </div>
          </div>,
          document.body,
        )}
    </>
  );
};
