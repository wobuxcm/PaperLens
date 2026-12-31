import React from 'react';
import {
  AlertTriangle,
  BookmarkPlus,
  BookOpen,
  ChevronDown,
  ChevronRight,
  Languages,
  Pencil,
} from 'lucide-react';
import type {
  BilingualGranularity,
  BilingualPrefs,
  EquationRefItem,
  PageSize,
  PaperReferencesResponse,
  PinnedReferenceItem,
  QuickNoteDraft,
  SentenceItem,
  WordGlossToken,
} from '../../types/paper';
import type { FlowEntry } from '../../utils/reflowLayout';
import { WordGlossBar } from '../WordGlossBar';
import {
  FigureOrEquationCard,
  formatPageStatsLabel,
  InlineSentenceEditor,
  NoiseToggleBtn,
  TranslatePageAction,
} from './BilingualCardParts';
import {
  buildPageDisplayPlan,
  formatConfidencePercent,
  getSentenceDisplayText,
  needsSpaceBetweenInlineSentences,
} from './bilingualLayoutPlan';
import type { BilingualLongPressPayload, PageSentenceStats } from './bilingualTypes';

export interface RowAlignedModeProps {
  stageRef: React.RefObject<HTMLDivElement | null>;
  rowScrollRef: React.RefObject<HTMLDivElement | null>;
  splitRatio: number;
  swapSides: boolean;
  granularity: BilingualGranularity;
  updatePrefs: (patch: Partial<BilingualPrefs>) => void;
  onStartResize: (e: React.PointerEvent<HTMLDivElement>) => void;
  onRowScroll: () => void;
  onClearOnBlankClick: (e: React.MouseEvent<HTMLDivElement>) => void;
  currentVisiblePage: number;
  currentPageMissingCount: number;
  isTranslationBusy: boolean;
  hasApiAvailable: boolean;
  onTranslatePages: (pageNums: number[] | null) => Promise<void>;
  onOpenTranslationModal: () => void;
  hasAnyNoise: boolean;
  foldNoise: boolean;
  totalNoiseCount: number;
  onToggleFoldNoise: () => void;
  expandedNoisePages: Set<number>;
  togglePageNoiseExpanded: (pageNum: number) => void;
  referencesExpanded: boolean;
  setReferencesExpanded: React.Dispatch<React.SetStateAction<boolean>>;
  headerFooterSeqIds?: ReadonlySet<string>;
  referenceSeqIds?: ReadonlySet<string>;
  pagesData: Array<{ pageNum: number; entries: FlowEntry[] }>;
  pageSentenceStats: Map<number, PageSentenceStats>;
  rowPageElsRef: React.MutableRefObject<Map<number, HTMLDivElement>>;
  rowBlockElsRef: React.MutableRefObject<Map<string, HTMLElement>>;
  rowSeqElsRef: React.MutableRefObject<Map<string, HTMLElement>>;
  hoveredSeqId: string | null;
  activeSeqId: string | null;
  pulsingBlockId: string | null;
  pulsingSeqId: string | null;
  onHoverSentence: (seqId: string | null) => void;
  onSelectSentence: (seqId: string, blockId: string, pageNum?: number) => void;
  clearActiveHighlight: () => void;
  editingSeqId: string | null;
  draftTranslation: string;
  isSavingTranslation: boolean;
  onChangeDraftTranslation: (value: string) => void;
  onCancelEditSentence: () => void;
  onStartEditSentence: (sentence: SentenceItem) => void;
  onCommitEditSentence: (seqId: string) => void;
  expandedGlossSeqIds: Set<string>;
  loadingGlossSeqIds: Set<string>;
  onRequestGloss: (seqIds: string[]) => Promise<void>;
  onCloseGloss: (seqId: string) => void;
  onSaveGlossTokens: (seqId: string, tokens: WordGlossToken[]) => Promise<void>;
  onRefreshGloss: (seqId: string) => Promise<void>;
  onAddToNotes: (sentence: SentenceItem, includeGloss: boolean) => void;
  onOpenQuickNote: (draft: QuickNoteDraft) => void;
  openQuickNoteForBlock: (
    e: React.MouseEvent,
    pageNum: number,
    blockId: string,
    blockSentences: SentenceItem[],
    fallbackSource: string,
  ) => void;
  onStartLongPress: (
    e: React.PointerEvent<HTMLElement>,
    payload: BilingualLongPressPayload,
  ) => void;
  renderLinkedText: (text: string) => React.ReactNode;
  pinnedIds?: Set<string>;
  pageSizes: Record<string, PageSize>;
  references: PaperReferencesResponse | null;
  onTogglePinReference?: (item: PinnedReferenceItem) => void;
  onAskEquation: (equation: EquationRefItem) => void;
}

export const RowAlignedMode: React.FC<RowAlignedModeProps> = ({
  stageRef,
  rowScrollRef,
  splitRatio,
  swapSides,
  granularity,
  updatePrefs,
  onStartResize,
  onRowScroll,
  onClearOnBlankClick,
  currentVisiblePage,
  currentPageMissingCount,
  isTranslationBusy,
  hasApiAvailable,
  onTranslatePages,
  onOpenTranslationModal,
  hasAnyNoise,
  foldNoise,
  totalNoiseCount,
  onToggleFoldNoise,
  expandedNoisePages,
  togglePageNoiseExpanded,
  referencesExpanded,
  setReferencesExpanded,
  headerFooterSeqIds,
  referenceSeqIds,
  pagesData,
  pageSentenceStats,
  rowPageElsRef,
  rowBlockElsRef,
  rowSeqElsRef,
  hoveredSeqId,
  activeSeqId,
  pulsingBlockId,
  pulsingSeqId,
  onHoverSentence,
  onSelectSentence,
  clearActiveHighlight,
  editingSeqId,
  draftTranslation,
  isSavingTranslation,
  onChangeDraftTranslation,
  onCancelEditSentence,
  onStartEditSentence,
  onCommitEditSentence,
  expandedGlossSeqIds,
  loadingGlossSeqIds,
  onRequestGloss,
  onCloseGloss,
  onSaveGlossTokens,
  onRefreshGloss,
  onAddToNotes,
  onOpenQuickNote,
  openQuickNoteForBlock,
  onStartLongPress,
  renderLinkedText,
  pinnedIds,
  pageSizes,
  references,
  onTogglePinReference,
  onAskEquation,
}) => {
  const leftPct = `${(splitRatio * 100).toFixed(2)}%`;
  const rightPct = `${((1 - splitRatio) * 100).toFixed(2)}%`;
  const gridStyle = {
    '--bi-col-left': leftPct,
    '--bi-col-right': rightPct,
  } as React.CSSProperties;

  const enHeader = <span className="bi-pane-lang-tag en">EN · 英文原文</span>;
  const zhHeader = (
    <div className="bi-row-header-zh">
      <span className="bi-pane-lang-tag zh">ZH · 中文译文</span>
      <div className="bi-pane-header-right">
        <NoiseToggleBtn
          hasAnyNoise={hasAnyNoise}
          foldNoise={foldNoise}
          totalNoiseCount={totalNoiseCount}
          onToggle={onToggleFoldNoise}
        />
        <TranslatePageAction
          pageNum={currentVisiblePage}
          missingCount={currentPageMissingCount}
          isTranslationBusy={isTranslationBusy}
          hasApiAvailable={hasApiAvailable}
          onTranslatePages={onTranslatePages}
          onOpenTranslationModal={onOpenTranslationModal}
        />
      </div>
    </div>
  );

  return (
    <div ref={stageRef} className="bi-row-root" style={gridStyle}>
      <div className="bi-row-sticky-header-bar">
        <div className="bi-row-sticky-header">
          <div className="bi-row-header-cell">{swapSides ? zhHeader : enHeader}</div>
          <div
            className="bi-row-header-resizer"
            role="separator"
            aria-orientation="vertical"
            aria-label="拖动调整左右栏比例"
            title="左右拖动调整比例，双击复位 50:50"
            onPointerDown={onStartResize}
            onDoubleClick={() => updatePrefs({ splitRatio: 0.5 })}
          />
          <div className="bi-row-header-cell">{swapSides ? enHeader : zhHeader}</div>
        </div>
      </div>

      <div
        ref={rowScrollRef}
        className="bi-row-scroll"
        onScroll={onRowScroll}
        onClick={onClearOnBlankClick}
      >
        <div className="bi-row-sheet">
          {pagesData.map(({ pageNum, entries }) => {
            const pStats = pageSentenceStats.get(pageNum) ?? { total: 0, translated: 0 };
            const pMissing = Math.max(0, pStats.total - pStats.translated);
            const isHeaderFolded = foldNoise && !expandedNoisePages.has(pageNum);
            const isRefsFolded = foldNoise && !referencesExpanded;
            const { chunks, hfCount, refCount } = buildPageDisplayPlan(
              entries,
              pageNum,
              foldNoise,
              isHeaderFolded,
              isRefsFolded,
              headerFooterSeqIds,
              referenceSeqIds,
            );
            let shownHfCollapseBar = false;
            let shownRefsCollapseBar = false;

            return (
              <section
                key={`bi-row-page-${pageNum}`}
                ref={(el) => {
                  if (el) rowPageElsRef.current.set(pageNum, el as HTMLDivElement);
                  else rowPageElsRef.current.delete(pageNum);
                }}
                className="bi-row-page-section"
                data-bi-row-page={pageNum}
              >
                <div className="bi-page-divider bi-row-fullspan">
                  <span className="bi-page-divider-label">PAGE {pageNum}</span>
                  <span className="bi-page-divider-stats">
                    {formatPageStatsLabel(pStats, hfCount, refCount, foldNoise)}
                  </span>
                  <TranslatePageAction
                    pageNum={pageNum}
                    missingCount={pMissing}
                    isTranslationBusy={isTranslationBusy}
                    hasApiAvailable={hasApiAvailable}
                    onTranslatePages={onTranslatePages}
                    onOpenTranslationModal={onOpenTranslationModal}
                  />
                </div>

                {chunks.map((chunk) => {
                  if (chunk.kind === 'media') {
                    return (
                      <FigureOrEquationCard
                        key={`bi-row-media-${chunk.entry.block.id}`}
                        entry={chunk.entry}
                        pageNum={pageNum}
                        fullWidthSpan={true}
                        pinnedIds={pinnedIds}
                        pageSizes={pageSizes}
                        references={references}
                        onTogglePinReference={onTogglePinReference}
                        onAskEquation={onAskEquation}
                        onOpenQuickNote={onOpenQuickNote}
                        onStartLongPress={onStartLongPress}
                        registerBlockEl={(id, el) => {
                          if (el) rowBlockElsRef.current.set(id, el);
                          else rowBlockElsRef.current.delete(id);
                        }}
                      />
                    );
                  }
                  if (chunk.kind === 'heading_plain') {
                    const hBlock = chunk.entry.block;
                    return (
                      <h3
                        key={`bi-row-hdg-${hBlock.id}`}
                        ref={(el) => {
                          if (el) rowBlockElsRef.current.set(hBlock.id, el);
                          else rowBlockElsRef.current.delete(hBlock.id);
                        }}
                        className="bi-zh-standalone-heading bi-row-standalone-heading bi-row-fullspan"
                        data-bi-row-block={hBlock.id}
                      >
                        {hBlock.source_text.trim()}
                      </h3>
                    );
                  }
                  if (chunk.kind === 'folded_hf') {
                    return (
                      <button
                        key={chunk.key}
                        type="button"
                        className="bi-noise-fold-chip bi-row-fullspan"
                        aria-expanded={false}
                        onClick={() => togglePageNoiseExpanded(pageNum)}
                      >
                        <ChevronRight size={12} />
                        <span>已折叠 {chunk.count} 条页眉/版权信息 · 展开</span>
                      </button>
                    );
                  }
                  if (chunk.kind === 'folded_refs') {
                    return (
                      <button
                        key={chunk.key}
                        type="button"
                        className="bi-noise-fold-card bi-row-fullspan"
                        aria-expanded={false}
                        onClick={() => setReferencesExpanded(true)}
                      >
                        <BookOpen size={13} />
                        <span>
                          已折叠参考文献区（本页 {chunk.count} 条，翻译默认跳过）· 展开查看
                        </span>
                        <ChevronRight size={13} className="bi-noise-fold-caret" />
                      </button>
                    );
                  }

                  const {
                    entry,
                    sentences: chunkSentences,
                    noiseKind,
                    chunkIndex,
                    isFirstChunkForBlock,
                  } = chunk;
                  const blockId = entry.block.id;
                  const isHeading = entry.block.block_type === 'heading';
                  const isPulsing = pulsingBlockId === blockId;
                  const showHfCollapse =
                    foldNoise &&
                    noiseKind === 'header_footer' &&
                    !shownHfCollapseBar &&
                    hfCount > 0;
                  if (showHfCollapse) {
                    shownHfCollapseBar = true;
                  }
                  const showRefsCollapse =
                    foldNoise &&
                    noiseKind === 'reference' &&
                    !shownRefsCollapseBar &&
                    refCount > 0;
                  if (showRefsCollapse) {
                    shownRefsCollapseBar = true;
                  }

                  const collapseBars = (
                    <>
                      {showHfCollapse && (
                        <button
                          type="button"
                          className="bi-noise-fold-chip is-expanded bi-row-fullspan"
                          aria-expanded={true}
                          onClick={() => togglePageNoiseExpanded(pageNum)}
                        >
                          <ChevronDown size={12} />
                          <span>已展开 {hfCount} 条页眉/版权信息 · 收起</span>
                        </button>
                      )}
                      {showRefsCollapse && (
                        <button
                          type="button"
                          className="bi-noise-fold-card is-expanded bi-row-fullspan"
                          aria-expanded={true}
                          onClick={() => setReferencesExpanded(false)}
                        >
                          <BookOpen size={13} />
                          <span>已展开参考文献区（本页 {refCount} 条）· 收起</span>
                          <ChevronDown size={13} className="bi-noise-fold-caret" />
                        </button>
                      )}
                    </>
                  );

                  if (granularity === 'sentence') {
                    return (
                      <React.Fragment key={`bi-sent-grp-${blockId}-${chunkIndex}`}>
                        {collapseBars}
                        <div
                          ref={
                            isFirstChunkForBlock
                              ? (el) => {
                                  if (el) rowBlockElsRef.current.set(blockId, el);
                                  else rowBlockElsRef.current.delete(blockId);
                                }
                              : undefined
                          }
                          className={['bi-sentence-group', noiseKind ? 'is-noise-expanded' : '']
                            .filter(Boolean)
                            .join(' ')}
                        >
                          {chunkSentences.map((sentence) => {
                            const hasZh = Boolean(sentence.translated_text?.trim());
                            const isEditing = editingSeqId === sentence.seq_id;
                            const isGlossOpen = expandedGlossSeqIds.has(sentence.seq_id);
                            const isRowHover = hoveredSeqId === sentence.seq_id;
                            const isRowActive = activeSeqId === sentence.seq_id;
                            const isRowPulsing = pulsingSeqId === sentence.seq_id || isPulsing;
                            const conf = formatConfidencePercent(sentence.alignment_confidence);

                            const enCell = (
                              <div className={`bi-row-cell bi-cell-en ${isHeading ? 'is-heading' : ''}`}>
                                <span className="bi-seq-pill bi-seq-badge">{sentence.seq_id}</span>
                                <span className="bi-en-text">
                                  {renderLinkedText(sentence.source_text)}
                                </span>
                              </div>
                            );

                            const zhCell = (
                              <div className={`bi-row-cell bi-cell-zh ${isHeading ? 'is-heading' : ''}`}>
                                {isEditing ? (
                                  <InlineSentenceEditor
                                    sentence={sentence}
                                    draftTranslation={draftTranslation}
                                    isSavingTranslation={isSavingTranslation}
                                    onChangeDraft={onChangeDraftTranslation}
                                    onCancel={onCancelEditSentence}
                                    onCommit={onCommitEditSentence}
                                  />
                                ) : (
                                  <>
                                    <div className="bi-cell-zh-body">
                                      {sentence.low_confidence && (
                                        <button
                                          type="button"
                                          className="low-confidence-badge bi-low-conf"
                                          onClick={() => onStartEditSentence(sentence)}
                                        >
                                          <AlertTriangle size={10} />
                                          待校对{conf !== null ? ` ${conf}%` : ''}
                                        </button>
                                      )}
                                      {hasZh ? (
                                        <span className="bi-zh-text bi-row-zh-text">
                                          {renderLinkedText(sentence.translated_text ?? '')}
                                        </span>
                                      ) : (
                                        <span className="bi-untranslated-placeholder">
                                          尚未翻译 · 点击上方「翻译本页」或右侧铅笔录入
                                        </span>
                                      )}
                                    </div>
                                    <div className="bi-sentence-tools">
                                      <button
                                        type="button"
                                        className="sentence-icon-btn"
                                        title="模式 3：逐词直注"
                                        onClick={() => void onRequestGloss([sentence.seq_id])}
                                      >
                                        <Languages size={12} />
                                      </button>
                                      <button
                                        type="button"
                                        className="sentence-icon-btn"
                                        title="编辑中文译文"
                                        onClick={() => onStartEditSentence(sentence)}
                                      >
                                        <Pencil size={12} />
                                      </button>
                                      <button
                                        type="button"
                                        className="sentence-icon-btn"
                                        title="速记到笔记"
                                        onClick={(e) =>
                                          onOpenQuickNote({
                                            x: e.clientX,
                                            y: e.clientY,
                                            pageNum: sentence.page_num,
                                            blockId,
                                            sourceText: sentence.source_text,
                                            translatedText: sentence.translated_text ?? undefined,
                                            seqId: sentence.seq_id,
                                          })
                                        }
                                      >
                                        <BookmarkPlus size={12} />
                                      </button>
                                    </div>
                                  </>
                                )}
                              </div>
                            );

                            return (
                              <div
                                key={`bi-srow-${sentence.seq_id}`}
                                ref={(el) => {
                                  if (el) rowSeqElsRef.current.set(sentence.seq_id, el);
                                  else rowSeqElsRef.current.delete(sentence.seq_id);
                                }}
                                className={[
                                  'bi-aligned-row',
                                  'bi-sentence-row',
                                  'pl-longpress-surface',
                                  isRowHover ? 'is-row-hover' : '',
                                  isRowActive ? 'is-row-active is-cross-active' : '',
                                  isRowPulsing ? 'is-locate-pulse' : '',
                                ]
                                  .filter(Boolean)
                                  .join(' ')}
                                data-seq-id={sentence.seq_id}
                                onMouseEnter={() => onHoverSentence(sentence.seq_id)}
                                onMouseLeave={() => onHoverSentence(null)}
                                onPointerDown={(e) => {
                                  if (
                                    e.target instanceof Element &&
                                    e.target.closest('button, .bi-gloss-wrap')
                                  ) {
                                    return;
                                  }
                                  onStartLongPress(e, {
                                    kind: 'block',
                                    pageNum,
                                    blockId,
                                    sentences: [sentence],
                                    fallbackSource: sentence.source_text,
                                  });
                                }}
                                onClick={(e) => {
                                  if (!isEditing) {
                                    if (window.getSelection()?.toString().trim()) {
                                      return;
                                    }
                                    if (e.detail === 1 && activeSeqId === sentence.seq_id) {
                                      clearActiveHighlight();
                                      return;
                                    }
                                    onSelectSentence(sentence.seq_id, blockId, pageNum);
                                  }
                                }}
                                onContextMenu={(e) =>
                                  openQuickNoteForBlock(
                                    e,
                                    pageNum,
                                    blockId,
                                    [sentence],
                                    sentence.source_text,
                                  )
                                }
                              >
                                <div className="bi-aligned-grid">
                                  {swapSides ? zhCell : enCell}
                                  <div className="bi-grid-col-divider" aria-hidden="true" />
                                  {swapSides ? enCell : zhCell}
                                </div>
                                {isGlossOpen && (
                                  <div className="bi-gloss-wrap bi-gloss-row-span">
                                    <WordGlossBar
                                      sentence={sentence}
                                      isLoading={loadingGlossSeqIds.has(sentence.seq_id)}
                                      onSaveTokens={onSaveGlossTokens}
                                      onRefreshGloss={onRefreshGloss}
                                      onAddToNotes={onAddToNotes}
                                      onClose={onCloseGloss}
                                    />
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </React.Fragment>
                    );
                  }

                  // Paragraph-locked horizontal alignment (with per-sentence cross-hover!)
                  const openGlossSentences = chunkSentences.filter((s) =>
                    expandedGlossSeqIds.has(s.seq_id),
                  );
                  const editingSentence = chunkSentences.find((s) => s.seq_id === editingSeqId);

                  const enParaCell = (
                    <div className={`bi-row-cell bi-cell-en ${isHeading ? 'is-heading' : ''}`}>
                      <p className="bi-para-flow">
                        {chunkSentences.map((s) => (
                          <span
                            key={`en-${s.seq_id}`}
                            ref={(el) => {
                              if (el) rowSeqElsRef.current.set(s.seq_id, el);
                              else rowSeqElsRef.current.delete(s.seq_id);
                            }}
                            className={[
                              'bi-para-span',
                              'bi-en-text',
                              hoveredSeqId === s.seq_id ? 'is-seq-hover' : '',
                              activeSeqId === s.seq_id ? 'is-seq-active is-cross-active' : '',
                              pulsingSeqId === s.seq_id ? 'is-locate-pulse' : '',
                            ]
                              .filter(Boolean)
                              .join(' ')}
                            data-seq-id={s.seq_id}
                            onMouseEnter={() => onHoverSentence(s.seq_id)}
                            onMouseLeave={() => onHoverSentence(null)}
                            onClick={() => {
                              onSelectSentence(s.seq_id, blockId);
                              void onRequestGloss([s.seq_id]);
                            }}
                          >
                            {renderLinkedText(s.source_text)}{' '}
                          </span>
                        ))}
                      </p>
                    </div>
                  );

                  const zhParaCell = (
                    <div className={`bi-row-cell bi-cell-zh ${isHeading ? 'is-heading' : ''}`}>
                      {editingSentence ? (
                        <InlineSentenceEditor
                          sentence={editingSentence}
                          draftTranslation={draftTranslation}
                          isSavingTranslation={isSavingTranslation}
                          onChangeDraft={onChangeDraftTranslation}
                          onCancel={onCancelEditSentence}
                          onCommit={onCommitEditSentence}
                        />
                      ) : (
                        <div className="bi-para-zh-wrap">
                          <p className="bi-para-flow">
                            {chunkSentences.map((s, idx) => {
                              const hasZh = Boolean(s.translated_text?.trim());
                              const nextSentence = chunkSentences[idx + 1];
                              const trailingSpace =
                                nextSentence &&
                                needsSpaceBetweenInlineSentences(
                                  getSentenceDisplayText(s),
                                  getSentenceDisplayText(nextSentence),
                                )
                                  ? ' '
                                  : '';
                              return (
                                <React.Fragment key={`zh-${s.seq_id}`}>
                                  <span
                                    className={[
                                      'bi-para-span',
                                      hasZh ? 'bi-zh-text bi-row-zh-text' : 'bi-untranslated-inline',
                                      hoveredSeqId === s.seq_id ? 'is-seq-hover' : '',
                                      activeSeqId === s.seq_id ? 'is-seq-active is-cross-active' : '',
                                      pulsingSeqId === s.seq_id ? 'is-locate-pulse' : '',
                                    ]
                                      .filter(Boolean)
                                      .join(' ')}
                                    onMouseEnter={() => onHoverSentence(s.seq_id)}
                                    onMouseLeave={() => onHoverSentence(null)}
                                    onClick={(e) => {
                                      if (window.getSelection()?.toString().trim()) {
                                        return;
                                      }
                                      if (e.detail >= 2) {
                                        return;
                                      }
                                      if (activeSeqId === s.seq_id) {
                                        clearActiveHighlight();
                                        return;
                                      }
                                      onSelectSentence(s.seq_id, blockId);
                                    }}
                                    onDoubleClick={() => onStartEditSentence(s)}
                                  >
                                    {hasZh
                                      ? renderLinkedText(s.translated_text ?? '')
                                      : `[${s.seq_id} 待译]`}
                                  </span>
                                  {trailingSpace}
                                </React.Fragment>
                              );
                            })}
                          </p>
                          <div className="bi-para-actions">
                            <button
                              type="button"
                              className="sentence-icon-btn"
                              title="逐词直注（本段首句）"
                              onClick={() => {
                                const first = chunkSentences[0];
                                if (first) void onRequestGloss([first.seq_id]);
                              }}
                            >
                              <Languages size={12} />
                            </button>
                            <button
                              type="button"
                              className="sentence-icon-btn"
                              title="修订译文（双击任意句也可编辑）"
                              onClick={() => {
                                const target =
                                  chunkSentences.find((s) => s.seq_id === hoveredSeqId) ??
                                  chunkSentences[0];
                                if (target) onStartEditSentence(target);
                              }}
                            >
                              <Pencil size={12} />
                            </button>
                            <button
                              type="button"
                              className="sentence-icon-btn"
                              title="本段速记到笔记"
                              onClick={(e) =>
                                openQuickNoteForBlock(
                                  e,
                                  pageNum,
                                  blockId,
                                  chunkSentences,
                                  entry.block.source_text,
                                )
                              }
                            >
                              <BookmarkPlus size={12} />
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );

                  return (
                    <React.Fragment key={`bi-prow-${blockId}-${chunkIndex}`}>
                      {collapseBars}
                      <div
                        ref={
                          isFirstChunkForBlock
                            ? (el) => {
                                if (el) rowBlockElsRef.current.set(blockId, el);
                                else rowBlockElsRef.current.delete(blockId);
                              }
                            : undefined
                        }
                        className={[
                          'bi-aligned-row',
                          'bi-para-row',
                          'pl-longpress-surface',
                          isPulsing ? 'is-locate-pulse' : '',
                          noiseKind ? 'is-noise-expanded' : '',
                        ]
                          .filter(Boolean)
                          .join(' ')}
                        data-bi-row-block={blockId}
                        onPointerDown={(e) => {
                          if (
                            e.target instanceof Element &&
                            e.target.closest('button, .bi-gloss-wrap')
                          ) {
                            return;
                          }
                          onStartLongPress(e, {
                            kind: 'block',
                            pageNum,
                            blockId,
                            sentences: chunkSentences,
                            fallbackSource: entry.block.source_text,
                          });
                        }}
                        onContextMenu={(e) =>
                          openQuickNoteForBlock(
                            e,
                            pageNum,
                            blockId,
                            chunkSentences,
                            entry.block.source_text,
                          )
                        }
                      >
                        <div className="bi-aligned-grid">
                          {swapSides ? zhParaCell : enParaCell}
                          <div className="bi-grid-col-divider" aria-hidden="true" />
                          {swapSides ? enParaCell : zhParaCell}
                        </div>

                        {openGlossSentences.map((gs) => (
                          <div
                            key={`bi-pgloss-${gs.seq_id}`}
                            className="bi-gloss-wrap bi-gloss-row-span"
                          >
                            <WordGlossBar
                              sentence={gs}
                              isLoading={loadingGlossSeqIds.has(gs.seq_id)}
                              onSaveTokens={onSaveGlossTokens}
                              onRefreshGloss={onRefreshGloss}
                              onAddToNotes={onAddToNotes}
                              onClose={onCloseGloss}
                            />
                          </div>
                        ))}
                      </div>
                    </React.Fragment>
                  );
                })}
              </section>
            );
          })}
        </div>
      </div>
    </div>
  );
};
