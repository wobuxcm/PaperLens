import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  BookOpen,
  BookOpenText,
  ExternalLink,
  Image as ImageIcon,
  Maximize2,
  Pin,
  PinOff,
  Sigma,
  Table2,
  X,
} from 'lucide-react';
import type {
  EquationRefItem,
  PaperReferencesResponse,
  PinnedReferenceItem,
  ReferenceHoverPayload,
  ReferenceKind,
} from '../types/paper';
import { resolveReferenceMatch, toPinnedReferenceItem } from '../utils/referenceLinks';

export interface ReferencePreviewPopoverProps {
  activeRef: ReferenceHoverPayload | null;
  references: PaperReferencesResponse | null;
  pinnedIds: Set<string>;
  onMouseEnterPopover: () => void;
  onMouseLeavePopover: () => void;
  onClose: () => void;
  onJumpToPage: (pageNum: number, blockId?: string | null) => void;
  onTogglePin: (item: PinnedReferenceItem) => void;
  onAskEquation: (item: EquationRefItem) => void;
  onOpenPaper?: (paperId: string) => void;
}

const VIEWPORT_MARGIN = 12;
const ANCHOR_GAP = 10;

function getKindMeta(kind: ReferenceKind): { label: string; icon: React.ReactNode } {
  switch (kind) {
    case 'figure':
      return { label: '图', icon: <ImageIcon size={12} /> };
    case 'table':
      return { label: '表', icon: <Table2 size={12} /> };
    case 'equation':
      return { label: '公式', icon: <Sigma size={12} /> };
    case 'citation':
      return { label: '文献', icon: <BookOpenText size={12} /> };
  }
}

function pickNextImageUrl(
  cropUrl: string | null,
  imageUrl: string | null,
  failedUrls: Set<string>,
): string | null {
  if (cropUrl && !failedUrls.has(cropUrl)) {
    return cropUrl;
  }
  if (imageUrl && !failedUrls.has(imageUrl)) {
    return imageUrl;
  }
  return null;
}

export const ReferencePreviewPopover: React.FC<ReferencePreviewPopoverProps> = ({
  activeRef,
  references,
  pinnedIds,
  onMouseEnterPopover,
  onMouseLeavePopover,
  onClose,
  onJumpToPage,
  onTogglePin,
  onAskEquation,
  onOpenPaper,
}) => {
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const [failedState, setFailedState] = useState<{ itemId: string; urls: string[] }>({
    itemId: '',
    urls: [],
  });
  const [lightboxState, setLightboxState] = useState<{
    url: string;
    title: string;
    caption: string;
  } | null>(null);
  const [position, setPosition] = useState<{
    left: number;
    top: number;
    placement: 'above' | 'below';
    ready: boolean;
  }>({ left: VIEWPORT_MARGIN, top: VIEWPORT_MARGIN, placement: 'below', ready: false });

  const resolved = useMemo(() => {
    if (!activeRef || !references) {
      return null;
    }
    return resolveReferenceMatch(references, activeRef.kind, activeRef.label);
  }, [activeRef, references]);

  const itemId = resolved?.item.id ?? '';

  const failedUrls = useMemo(() => {
    if (failedState.itemId !== itemId) {
      return new Set<string>();
    }
    return new Set(failedState.urls);
  }, [failedState, itemId]);

  const previewUrl = useMemo(() => {
    if (!resolved) {
      return null;
    }
    if (resolved.kind === 'figure' || resolved.kind === 'table') {
      return pickNextImageUrl(resolved.item.crop_url, resolved.item.image_url, failedUrls);
    }
    if (resolved.kind === 'equation') {
      return pickNextImageUrl(resolved.item.crop_url, null, failedUrls);
    }
    return null;
  }, [resolved, failedUrls]);

  const resolvedKind = resolved?.kind ?? null;
  const anchorX = activeRef?.anchorX ?? 0;
  const anchorY = activeRef?.anchorY ?? 0;
  const hasActiveRef = Boolean(activeRef);

  const updatePosition = useCallback((): void => {
    if (!hasActiveRef) {
      return;
    }
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const el = popoverRef.current;
    const fallbackWidth = resolvedKind === 'citation' ? 380 : 390;
    const fallbackHeight = resolvedKind === 'citation' ? 230 : 280;
    const rect = el?.getBoundingClientRect();
    const width =
      rect && rect.width > 0 ? rect.width : Math.min(fallbackWidth, vw - VIEWPORT_MARGIN * 2);
    const height =
      rect && rect.height > 0 ? rect.height : Math.min(fallbackHeight, vh - VIEWPORT_MARGIN * 2);

    const spaceBelow = vh - anchorY - ANCHOR_GAP - VIEWPORT_MARGIN;
    const spaceAbove = anchorY - ANCHOR_GAP - VIEWPORT_MARGIN;
    const placeAbove = spaceBelow < height && spaceAbove >= Math.min(height, 140);

    let top = placeAbove ? anchorY - height - ANCHOR_GAP : anchorY + ANCHOR_GAP;
    if (top < VIEWPORT_MARGIN) {
      top = VIEWPORT_MARGIN;
    }
    if (top + height > vh - VIEWPORT_MARGIN) {
      top = Math.max(VIEWPORT_MARGIN, vh - height - VIEWPORT_MARGIN);
    }

    let left = anchorX - width / 2;
    if (left < VIEWPORT_MARGIN) {
      left = VIEWPORT_MARGIN;
    }
    if (left + width > vw - VIEWPORT_MARGIN) {
      left = Math.max(VIEWPORT_MARGIN, vw - width - VIEWPORT_MARGIN);
    }

    setPosition({
      left: Math.round(left),
      top: Math.round(top),
      placement: placeAbove ? 'above' : 'below',
      ready: true,
    });
  }, [hasActiveRef, resolvedKind, anchorX, anchorY]);

  useLayoutEffect(() => {
    if (!hasActiveRef || !resolved) {
      return;
    }
    updatePosition();
  }, [hasActiveRef, resolved, itemId, previewUrl, updatePosition]);

  useEffect(() => {
    if (!hasActiveRef || !resolved) {
      return;
    }
    const handleResize = (): void => updatePosition();
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, [hasActiveRef, resolved, updatePosition]);

  useEffect(() => {
    if (!lightboxState) {
      return;
    }
    const handleKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setLightboxState(null);
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [lightboxState]);

  useEffect(() => {
    if (!activeRef) {
      setLightboxState(null);
    }
  }, [activeRef]);

  if (!activeRef || !resolved) {
    return null;
  }

  const pinnedCandidate = toPinnedReferenceItem(resolved);
  const isPinned = pinnedIds.has(resolved.item.id);
  const meta = getKindMeta(resolved.kind);
  const stopAll = (e: React.SyntheticEvent): void => {
    e.stopPropagation();
  };

  const handleImgError = (badUrl: string): void => {
    setFailedState((prev) => {
      if (prev.itemId !== itemId) {
        return { itemId, urls: [badUrl] };
      }
      if (prev.urls.includes(badUrl)) {
        return prev;
      }
      return { itemId, urls: [...prev.urls, badUrl] };
    });
  };

  const isFigureOrTable = resolved.kind === 'figure' || resolved.kind === 'table';
  const bodyText = isFigureOrTable ? resolved.item.caption : resolved.item.text;
  const displayLabel = resolved.item.display_label;
  const pageNum = resolved.item.page_num;
  const blockId = resolved.item.block_id;

  return (
    <>
      <div
        ref={popoverRef}
        className={`ref-preview-popover ref-kind-${resolved.kind} placement-${position.placement} ${
          activeRef.pinnedByClick ? 'is-locked' : ''
        } ${position.ready ? 'is-positioned' : ''}`}
        style={{ left: `${position.left}px`, top: `${position.top}px` }}
        role="dialog"
        aria-label={`${displayLabel} 预览`}
        data-no-canvas-pointer="true"
        onMouseEnter={onMouseEnterPopover}
        onMouseLeave={onMouseLeavePopover}
        onPointerDown={stopAll}
        onPointerMove={stopAll}
        onPointerUp={stopAll}
        onClick={stopAll}
        onDoubleClick={stopAll}
      >
        <div className="ref-preview-header">
          <div className="ref-preview-title-group">
            <span className={`ref-kind-badge kind-${resolved.kind}`}>
              {meta.icon}
              <span>{meta.label}</span>
            </span>
            <strong className="ref-preview-label">{displayLabel}</strong>
            <span className="ref-page-chip">P.{pageNum}</span>
          </div>
          <button
            type="button"
            className="ref-icon-close-btn"
            aria-label="关闭预览"
            title="关闭预览 (Esc)"
            onClick={onClose}
          >
            <X size={14} />
          </button>
        </div>

        <div className="ref-preview-body">
          {previewUrl && (
            <div
              className={`ref-preview-media ${resolved.kind === 'equation' ? 'is-equation' : ''}`}
              role="button"
              tabIndex={0}
              title="点击放大查看"
              onClick={() =>
                setLightboxState({
                  url: previewUrl,
                  title: `${displayLabel} · P.${pageNum}`,
                  caption: bodyText,
                })
              }
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  setLightboxState({
                    url: previewUrl,
                    title: `${displayLabel} · P.${pageNum}`,
                    caption: bodyText,
                  });
                }
              }}
            >
              <img
                src={previewUrl}
                alt={displayLabel}
                className="ref-preview-img"
                onLoad={updatePosition}
                onError={() => handleImgError(previewUrl)}
              />
              <span className="ref-media-zoom-hint" aria-hidden="true">
                <Maximize2 size={12} />
                放大
              </span>
            </div>
          )}

          {resolved.kind === 'citation' ? (
            (() => {
              const citation = resolved.item;
              const cleanTitle = citation.title?.trim() ?? '';
              const cleanAuthors = citation.authors?.trim() ?? '';
              const cleanVenue = citation.venue?.trim() ?? '';
              const cleanYear = citation.year?.trim() ?? '';
              const cleanDoi = citation.doi?.trim() ?? '';
              const cleanArxiv = citation.arxiv_id?.trim() ?? '';
              const matchedPaperId = citation.matched_paper_id?.trim() ?? '';
              const matchedPaperTitle = citation.matched_paper_title?.trim() ?? '';
              const metaLine = [cleanAuthors, cleanVenue, cleanYear].filter(Boolean).join(' · ');
              const doiUrl = cleanDoi
                ? `https://doi.org/${encodeURIComponent(cleanDoi).replace(/%2F/gi, '/')}`
                : null;
              const arxivIdNormalized = cleanArxiv.replace(/^arXiv:\s*/i, '').trim();
              const arxivUrl =
                !doiUrl && arxivIdNormalized
                  ? `https://arxiv.org/abs/${encodeURIComponent(arxivIdNormalized)}`
                  : null;
              const scholarQuery = (cleanTitle || bodyText.slice(0, 140) || displayLabel).trim();
              const scholarUrl = `https://scholar.google.com/scholar?q=${encodeURIComponent(scholarQuery)}`;

              return (
                <div className="ref-citation-card">
                  {cleanTitle ? (
                    <>
                      <div className="ref-citation-title">{cleanTitle}</div>
                      {metaLine && <div className="ref-citation-meta">{metaLine}</div>}
                      {bodyText && <p className="ref-citation-raw">{bodyText}</p>}
                    </>
                  ) : (
                    <>
                      {metaLine && <div className="ref-citation-meta">{metaLine}</div>}
                      <p className="ref-citation-text">
                        {bodyText || '（未提取到该参考文献正文摘要）'}
                      </p>
                    </>
                  )}

                  <div className="ref-citation-actions">
                    {matchedPaperId && onOpenPaper && (
                      <button
                        type="button"
                        className="ref-citation-library-btn"
                        title={
                          matchedPaperTitle
                            ? `在本地论文库打开：${matchedPaperTitle}`
                            : '在本地论文库打开对应论文'
                        }
                        onClick={() => {
                          onOpenPaper(matchedPaperId);
                          onClose();
                        }}
                      >
                        <BookOpen size={12} />
                        <span>打开库内原文</span>
                      </button>
                    )}
                    {doiUrl && (
                      <a
                        href={doiUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="ref-citation-ext-link"
                      >
                        <ExternalLink size={11} />
                        <span>DOI 原文</span>
                      </a>
                    )}
                    {arxivUrl && (
                      <a
                        href={arxivUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="ref-citation-ext-link"
                      >
                        <ExternalLink size={11} />
                        <span>arXiv</span>
                      </a>
                    )}
                    <a
                      href={scholarUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="ref-citation-ext-link"
                    >
                      <ExternalLink size={11} />
                      <span>Google Scholar</span>
                    </a>
                  </div>
                </div>
              );
            })()
          ) : (
            <div className={`ref-caption-block ${!previewUrl ? 'is-only-text' : ''}`}>
              {!previewUrl && isFigureOrTable && (
                <div className="ref-media-fallback-note">当前仅提取到文字说明，可跳转原页查看</div>
              )}
              {bodyText ? (
                <p
                  className={
                    resolved.kind === 'equation' ? 'ref-equation-text-summary' : 'ref-caption-text'
                  }
                >
                  {bodyText}
                </p>
              ) : (
                !previewUrl && <p className="ref-caption-text is-muted">暂无附加文字说明</p>
              )}
            </div>
          )}
        </div>

        <div className="ref-preview-footer">
          {resolved.kind === 'equation' &&
            <button type="button" className="ref-action-btn ref-jump-btn" onClick={() => onAskEquation(resolved.item)}>
              问公式
            </button>}
          <button
            type="button"
            className="ref-action-btn ref-jump-btn"
            onClick={() => {
              onJumpToPage(pageNum, blockId);
              onClose();
            }}
          >
            <ExternalLink size={12} />
            跳至 P.{pageNum}
          </button>
          <button
            type="button"
            className={`ref-action-btn ref-pin-btn ${isPinned ? 'is-pinned' : ''}`}
            onClick={() => onTogglePin(pinnedCandidate)}
          >
            {isPinned ? <PinOff size={12} /> : <Pin size={12} />}
            {isPinned ? '已钉住' : '钉住对照'}
          </button>
        </div>
      </div>

      {lightboxState &&
        createPortal(
          <div
            className="ref-lightbox-backdrop"
            data-no-canvas-pointer="true"
            onPointerDown={stopAll}
            onPointerMove={stopAll}
            onPointerUp={stopAll}
            onClick={() => setLightboxState(null)}
          >
            <div className="ref-lightbox-dialog" onClick={stopAll}>
              <div className="ref-lightbox-header">
                <span className="ref-lightbox-title">{lightboxState.title}</span>
                <button
                  type="button"
                  className="ref-lightbox-close"
                  aria-label="关闭放大视图"
                  onClick={() => setLightboxState(null)}
                >
                  <X size={18} />
                </button>
              </div>
              <div className="ref-lightbox-stage">
                <img src={lightboxState.url} alt={lightboxState.title} />
              </div>
              {lightboxState.caption && (
                <p className="ref-lightbox-caption">{lightboxState.caption}</p>
              )}
            </div>
          </div>,
          document.body,
        )}
    </>
  );
};
