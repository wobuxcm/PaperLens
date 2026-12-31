import React from 'react';
import {
  AlertTriangle,
  BookmarkPlus,
  BookOpen,
  ChevronDown,
  ChevronRight,
  Languages,
  NotebookPen,
  Pencil,
} from 'lucide-react';
import type { InkLayer, InkStrokeCreateInput, InkStrokeItem } from '../../research/api';
import type {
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
import type { InkInputMode } from '../InkPageOverlay';
import type { InkWidthPreset } from '../InkFloatingToolbar';
import { PageScratchpadPanel } from '../PageScratchpadPanel';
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
  classifyProseParagraphKind,
  formatConfidencePercent,
  getSentenceDisplayText,
  needsSpaceBetweenInlineSentences,
} from './bilingualLayoutPlan';
import type { BilingualLongPressPayload, PageSentenceStats } from './bilingualTypes';

export interface ChineseStreamPaneProps {
  paperId: string;
  flexGrow: number;
  zhFlowMode: BilingualPrefs['zhFlowMode'];
  updatePrefs: (patch: Partial<BilingualPrefs>) => void;
  scratchpadOpen: boolean;
  onSetScratchpadOpen?: (open: boolean) => void;
  currentVisiblePage: number;
  currentPageScratchpadStrokeCount: number;
  currentPageStats: PageSentenceStats;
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
  inkStrokes: InkStrokeItem[];
  inkInputMode: InkInputMode;
  penScrollHold: boolean;
  inkPenColor: string;
  inkHighlighterColor: string;
  inkWidthPreset: InkWidthPreset;
  inkStraightenHighlighter: boolean;
  canUndoInk: boolean;
  canRedoInk: boolean;
  onCommitInkStroke?: (stroke: InkStrokeCreateInput) => void;
  onDeleteInkStroke?: (strokeId: string) => void;
  onUpdateInkStrokes?: (nextStrokes: InkStrokeItem[], prevStrokes: InkStrokeItem[]) => void;
  onDeleteInkStrokes?: (strokeIds: string[]) => void;
  onClearInkPage?: (pageNum: number, layer: InkLayer) => void;
  onUndoInk?: () => void;
  onRedoInk?: () => void;
  onInkInputModeChange?: (mode: InkInputMode) => void;
  onPenScrollGesture?: () => void;
  onAskScratchpad?: (pageNum: number, dataUrl: string) => void;
  onSaveScratchpadToNote?: (pageNum: number, dataUrl: string) => void;
  zhScrollRef: React.RefObject<HTMLDivElement | null>;
  onScroll: () => void;
  onClearOnBlankClick: (e: React.MouseEvent<HTMLDivElement>) => void;
  pagesData: Array<{ pageNum: number; entries: FlowEntry[] }>;
  pageSentenceStats: Map<number, PageSentenceStats>;
  zhPageElsRef: React.MutableRefObject<Map<number, HTMLDivElement>>;
  zhBlockElsRef: React.MutableRefObject<Map<string, HTMLElement>>;
  zhSeqElsRef: React.MutableRefObject<Map<string, HTMLElement>>;
  hoveredBlockId: string | null;
  activeBlockId: string | null;
  pulsingBlockId: string | null;
  hoveredSeqId: string | null;
  activeSeqId: string | null;
  pulsingSeqId: string | null;
  onHoverBlock: (blockId: string | null) => void;
  onHoverSentence: (seqId: string | null) => void;
  onClickZhBlock: (blockId: string, pageNum: number) => void;
  onClickZhSentence: (seqId: string, blockId: string, pageNum: number, clickDetail?: number) => void;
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

export const ChineseStreamPane: React.FC<ChineseStreamPaneProps> = ({
  paperId,
  flexGrow,
  zhFlowMode,
  updatePrefs,
  scratchpadOpen,
  onSetScratchpadOpen,
  currentVisiblePage,
  currentPageScratchpadStrokeCount,
  currentPageStats,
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
  inkStrokes,
  inkInputMode,
  penScrollHold,
  inkPenColor,
  inkHighlighterColor,
  inkWidthPreset,
  inkStraightenHighlighter,
  canUndoInk,
  canRedoInk,
  onCommitInkStroke,
  onDeleteInkStroke,
  onUpdateInkStrokes,
  onDeleteInkStrokes,
  onClearInkPage,
  onUndoInk,
  onRedoInk,
  onInkInputModeChange,
  onPenScrollGesture,
  onAskScratchpad,
  onSaveScratchpadToNote,
  zhScrollRef,
  onScroll,
  onClearOnBlankClick,
  pagesData,
  pageSentenceStats,
  zhPageElsRef,
  zhBlockElsRef,
  zhSeqElsRef,
  hoveredBlockId,
  activeBlockId,
  pulsingBlockId,
  hoveredSeqId,
  activeSeqId,
  pulsingSeqId,
  onHoverBlock,
  onHoverSentence,
  onClickZhBlock,
  onClickZhSentence,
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
  const isProseMode = zhFlowMode === 'prose';
  const showEmbeddedScratchpad = scratchpadOpen && Boolean(onCommitInkStroke && onDeleteInkStroke);

  return (
    <div
      className={`bi-pane bi-pane-zh ${isProseMode ? 'is-prose-mode' : 'is-sentence-mode'}`}
      style={{ flexGrow }}
    >
      <div className="bi-pane-header">
        <div className="bi-zh-flow-switch" role="tablist" aria-label="右栏内容切换">
          <button
            type="button"
            role="tab"
            aria-selected={!showEmbeddedScratchpad}
            className={`bi-zh-flow-btn ${!showEmbeddedScratchpad ? 'active' : ''}`}
            onClick={() => onSetScratchpadOpen?.(false)}
            title="查看中文对照译文"
          >
            中文译文
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={showEmbeddedScratchpad}
            className={`bi-zh-flow-btn ${showEmbeddedScratchpad ? 'active' : ''}`}
            onClick={() => onSetScratchpadOpen?.(true)}
            title={`切换到第 ${currentVisiblePage} 页推公式草稿纸`}
          >
            <NotebookPen size={11} style={{ marginRight: 3, verticalAlign: '-1px' }} />
            推公式草稿纸
            {currentPageScratchpadStrokeCount > 0 && (
              <span className="pl-ink-badge" style={{ marginLeft: 4 }}>
                {currentPageScratchpadStrokeCount}
              </span>
            )}
          </button>
        </div>
        {!showEmbeddedScratchpad && (
          <div className="bi-pane-header-right">
            <div className="bi-zh-flow-switch" role="group" aria-label="译文排版方式">
              <button
                type="button"
                className={`bi-zh-flow-btn ${isProseMode ? 'active' : ''}`}
                aria-pressed={isProseMode}
                onClick={() => updatePrefs({ zhFlowMode: 'prose' })}
                title="连贯成文排版（像直接翻译的论文一样阅读，点击任意句可词注/编辑/速记，双击改译文，右键或长按速记）"
              >
                成文
              </button>
              <button
                type="button"
                className={`bi-zh-flow-btn ${!isProseMode ? 'active' : ''}`}
                aria-pressed={!isProseMode}
                onClick={() => updatePrefs({ zhFlowMode: 'sentence' })}
                title="逐句卡片模式（显示 S001 句号与每句独立按钮，适合逐句精校）"
              >
                逐句
              </button>
            </div>
            <NoiseToggleBtn
              hasAnyNoise={hasAnyNoise}
              foldNoise={foldNoise}
              totalNoiseCount={totalNoiseCount}
              onToggle={onToggleFoldNoise}
            />
            <span className="bi-pane-meta">
              本页 {currentPageStats.translated}/{currentPageStats.total} 句
            </span>
            <TranslatePageAction
              pageNum={currentVisiblePage}
              missingCount={currentPageMissingCount}
              isTranslationBusy={isTranslationBusy}
              hasApiAvailable={hasApiAvailable}
              onTranslatePages={onTranslatePages}
              onOpenTranslationModal={onOpenTranslationModal}
            />
          </div>
        )}
      </div>

      {showEmbeddedScratchpad && onCommitInkStroke && onDeleteInkStroke && (
        <PageScratchpadPanel
          variant="embedded"
          paperId={paperId}
          pageNum={currentVisiblePage}
          strokes={inkStrokes}
          inputMode={inkInputMode}
          penScrollHold={penScrollHold}
          penColor={inkPenColor}
          highlighterColor={inkHighlighterColor}
          widthPreset={inkWidthPreset}
          straightenHighlighter={inkStraightenHighlighter}
          canUndo={canUndoInk}
          canRedo={canRedoInk}
          onCommitStroke={onCommitInkStroke}
          onDeleteStroke={onDeleteInkStroke}
          onUpdateStrokes={onUpdateInkStrokes}
          onDeleteStrokes={onDeleteInkStrokes}
          onClearPage={(p) => onClearInkPage?.(p, 'scratchpad')}
          onUndo={onUndoInk}
          onRedo={onRedoInk}
          onInputModeChange={onInkInputModeChange}
          onPenScrollGesture={onPenScrollGesture}
          onAskScratchpad={(p, dataUrl) => onAskScratchpad?.(p, dataUrl)}
          onSaveScratchpadToNote={(p, dataUrl) => onSaveScratchpadToNote?.(p, dataUrl)}
          onClose={() => onSetScratchpadOpen?.(false)}
        />
      )}

      <div
        ref={zhScrollRef}
        className="bi-pane-scroll bi-zh-scroll"
        style={showEmbeddedScratchpad ? { display: 'none' } : undefined}
        onScroll={onScroll}
        onClick={onClearOnBlankClick}
      >
        <div className={`bi-zh-sheet ${isProseMode ? 'is-prose' : 'is-sentence-list'}`}>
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
                key={`bi-zh-page-${pageNum}`}
                ref={(el) => {
                  if (el) zhPageElsRef.current.set(pageNum, el as HTMLDivElement);
                  else zhPageElsRef.current.delete(pageNum);
                }}
                className="bi-zh-page-section"
                data-bi-zh-page={pageNum}
              >
                <div className="bi-page-divider">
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
                        key={`bi-media-${chunk.entry.block.id}`}
                        entry={chunk.entry}
                        pageNum={pageNum}
                        fullWidthSpan={false}
                        pinnedIds={pinnedIds}
                        pageSizes={pageSizes}
                        references={references}
                        onTogglePinReference={onTogglePinReference}
                        onAskEquation={onAskEquation}
                        onOpenQuickNote={onOpenQuickNote}
                        onStartLongPress={onStartLongPress}
                        registerBlockEl={(id, el) => {
                          if (el) zhBlockElsRef.current.set(id, el);
                          else zhBlockElsRef.current.delete(id);
                        }}
                      />
                    );
                  }
                  if (chunk.kind === 'heading_plain') {
                    const hBlock = chunk.entry.block;
                    const isHovered = hoveredBlockId === hBlock.id;
                    const isActive = activeBlockId === hBlock.id;
                    const isPulsing = pulsingBlockId === hBlock.id;
                    return (
                      <h3
                        key={`bi-zh-hdg-${hBlock.id}`}
                        ref={(el) => {
                          if (el) zhBlockElsRef.current.set(hBlock.id, el);
                          else zhBlockElsRef.current.delete(hBlock.id);
                        }}
                        className={[
                          'bi-zh-standalone-heading',
                          isHovered ? 'is-cross-hover' : '',
                          isActive ? 'is-cross-active' : '',
                          isPulsing ? 'is-locate-pulse' : '',
                        ]
                          .filter(Boolean)
                          .join(' ')}
                        data-bi-zh-block={hBlock.id}
                        onMouseEnter={() => onHoverBlock(hBlock.id)}
                        onMouseLeave={() => onHoverBlock(null)}
                        onClick={() => onClickZhBlock(hBlock.id, pageNum)}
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
                        className="bi-noise-fold-chip"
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
                        className="bi-noise-fold-card"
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

                  const collapseControls = (
                    <>
                      {showHfCollapse && (
                        <button
                          type="button"
                          className="bi-noise-fold-chip is-expanded"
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
                          className="bi-noise-fold-card is-expanded"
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

                  if (isProseMode) {
                    const paraKind = classifyProseParagraphKind(entry, chunkSentences);
                    const editingSentence =
                      chunkSentences.find((s) => s.seq_id === editingSeqId) ?? null;
                    const openGlossSentences = chunkSentences.filter((s) =>
                      expandedGlossSeqIds.has(s.seq_id),
                    );
                    const blockHasActiveSentence = chunkSentences.some(
                      (s) => s.seq_id === activeSeqId,
                    );

                    return (
                      <React.Fragment key={`bi-zh-blk-${blockId}-${chunkIndex}`}>
                        {collapseControls}
                        <div
                          ref={
                            isFirstChunkForBlock
                              ? (el) => {
                                  if (el) zhBlockElsRef.current.set(blockId, el);
                                  else zhBlockElsRef.current.delete(blockId);
                                }
                              : undefined
                          }
                          className={[
                            'bi-zh-block',
                            'is-prose-block',
                            `is-kind-${paraKind}`,
                            isHeading ? 'is-heading' : '',
                            blockHasActiveSentence ? 'has-active-sentence' : '',
                            noiseKind ? 'is-noise-expanded' : '',
                          ]
                            .filter(Boolean)
                            .join(' ')}
                          data-bi-zh-block={blockId}
                        >
                          <p className={`bi-zh-prose-para is-kind-${paraKind}`}>
                            {chunkSentences.map((sentence, idx) => {
                              const hasZh = Boolean(sentence.translated_text?.trim());
                              const isSentenceHovered = hoveredSeqId === sentence.seq_id;
                              const isSentenceActive = activeSeqId === sentence.seq_id;
                              const isSentencePulsing = pulsingSeqId === sentence.seq_id;
                              const isSentenceEditing = editingSeqId === sentence.seq_id;
                              const conf = formatConfidencePercent(sentence.alignment_confidence);
                              const nextSentence = chunkSentences[idx + 1];
                              const trailingSpace =
                                nextSentence &&
                                needsSpaceBetweenInlineSentences(
                                  getSentenceDisplayText(sentence),
                                  getSentenceDisplayText(nextSentence),
                                )
                                  ? ' '
                                  : '';

                              return (
                                <React.Fragment key={sentence.seq_id}>
                                  <span
                                    ref={(el) => {
                                      if (el) zhSeqElsRef.current.set(sentence.seq_id, el);
                                      else zhSeqElsRef.current.delete(sentence.seq_id);
                                    }}
                                    className={[
                                      'bi-zh-prose-sent',
                                      'pl-longpress-surface',
                                      hasZh ? 'bi-zh-text' : 'bi-prose-untranslated',
                                      sentence.low_confidence ? 'is-low-confidence' : '',
                                      isSentenceHovered ? 'is-cross-hover' : '',
                                      isSentenceActive || isSentenceEditing
                                        ? 'is-cross-active'
                                        : '',
                                      isSentencePulsing ? 'is-locate-pulse' : '',
                                    ]
                                      .filter(Boolean)
                                      .join(' ')}
                                    data-seq-id={sentence.seq_id}
                                    title={
                                      sentence.low_confidence
                                        ? `${sentence.seq_id} · 自动对齐置信度偏低${conf !== null ? ` (${conf}%)` : ''}，点击操作或双击修订`
                                        : undefined
                                    }
                                    onMouseEnter={() => onHoverSentence(sentence.seq_id)}
                                    onMouseLeave={() => onHoverSentence(null)}
                                    onPointerDown={(e) =>
                                      onStartLongPress(e, {
                                        kind: 'block',
                                        pageNum,
                                        blockId,
                                        sentences: [sentence],
                                        fallbackSource: sentence.source_text,
                                      })
                                    }
                                    onClick={(e) =>
                                      onClickZhSentence(sentence.seq_id, blockId, pageNum, e.detail)
                                    }
                                    onDoubleClick={(e) => {
                                      e.stopPropagation();
                                      onStartEditSentence(sentence);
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
                                    {hasZh
                                      ? renderLinkedText(sentence.translated_text ?? '')
                                      : sentence.source_text}
                                  </span>
                                  {trailingSpace}
                                </React.Fragment>
                              );
                            })}
                          </p>

                          {editingSentence && (
                            <div className="bi-prose-inline-panel">
                              <InlineSentenceEditor
                                sentence={editingSentence}
                                draftTranslation={draftTranslation}
                                isSavingTranslation={isSavingTranslation}
                                onChangeDraft={onChangeDraftTranslation}
                                onCancel={onCancelEditSentence}
                                onCommit={onCommitEditSentence}
                              />
                            </div>
                          )}

                          {openGlossSentences.map((gs) => (
                            <div
                              key={`bi-prose-gloss-${gs.seq_id}`}
                              className="bi-gloss-wrap bi-prose-gloss-wrap"
                              onClick={(e) => e.stopPropagation()}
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
                  }

                  return (
                    <React.Fragment key={`bi-zh-blk-${blockId}-${chunkIndex}`}>
                      {collapseControls}
                      <div
                        ref={
                          isFirstChunkForBlock
                            ? (el) => {
                                if (el) zhBlockElsRef.current.set(blockId, el);
                                else zhBlockElsRef.current.delete(blockId);
                              }
                            : undefined
                        }
                        className={[
                          'bi-zh-block',
                          isHeading ? 'is-heading' : '',
                          noiseKind ? 'is-noise-expanded' : '',
                        ]
                          .filter(Boolean)
                          .join(' ')}
                        data-bi-zh-block={blockId}
                      >
                        <div className="bi-zh-block-sentences">
                          {chunkSentences.map((sentence) => {
                            const hasZh = Boolean(sentence.translated_text?.trim());
                            const isEditing = editingSeqId === sentence.seq_id;
                            const isGlossOpen = expandedGlossSeqIds.has(sentence.seq_id);
                            const isSentenceHovered = hoveredSeqId === sentence.seq_id;
                            const isSentenceActive = activeSeqId === sentence.seq_id;
                            const isSentencePulsing = pulsingSeqId === sentence.seq_id;
                            const conf = formatConfidencePercent(sentence.alignment_confidence);

                            if (isEditing) {
                              return (
                                <InlineSentenceEditor
                                  key={sentence.seq_id}
                                  sentence={sentence}
                                  draftTranslation={draftTranslation}
                                  isSavingTranslation={isSavingTranslation}
                                  onChangeDraft={onChangeDraftTranslation}
                                  onCancel={onCancelEditSentence}
                                  onCommit={onCommitEditSentence}
                                />
                              );
                            }

                            return (
                              <div
                                key={sentence.seq_id}
                                ref={(el) => {
                                  if (el) zhSeqElsRef.current.set(sentence.seq_id, el);
                                  else zhSeqElsRef.current.delete(sentence.seq_id);
                                }}
                                className={[
                                  'bi-zh-sentence-item',
                                  'bi-zh-sentence-card',
                                  'pl-longpress-surface',
                                  sentence.low_confidence ? 'is-low-confidence' : '',
                                  !hasZh ? 'is-untranslated' : '',
                                  isSentenceHovered ? 'is-cross-hover' : '',
                                  isSentenceActive ? 'is-cross-active' : '',
                                  isSentencePulsing ? 'is-locate-pulse' : '',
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
                                onClick={(e) =>
                                  onClickZhSentence(sentence.seq_id, blockId, pageNum, e.detail)
                                }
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
                                <div className="bi-zh-sentence-row">
                                  <span className="bi-seq-pill bi-seq-badge">
                                    {sentence.seq_id}
                                  </span>
                                  <div className="bi-zh-sentence-content">
                                    {sentence.low_confidence && (
                                      <button
                                        type="button"
                                        className="low-confidence-badge bi-low-conf"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          onStartEditSentence(sentence);
                                        }}
                                        title="自动对齐置信度偏低，点击修订"
                                      >
                                        <AlertTriangle size={10} />
                                        待校对{conf !== null ? ` ${conf}%` : ''}
                                      </button>
                                    )}
                                    {hasZh ? (
                                      <span className="bi-zh-text">
                                        {renderLinkedText(sentence.translated_text ?? '')}
                                      </span>
                                    ) : (
                                      <span className="bi-untranslated-placeholder">
                                        [待译] {sentence.source_text}
                                      </span>
                                    )}
                                  </div>
                                  <div
                                    className="bi-sentence-tools"
                                    onClick={(e) => e.stopPropagation()}
                                  >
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
                                </div>

                                {isGlossOpen && (
                                  <div
                                    className="bi-gloss-wrap"
                                    onClick={(e) => e.stopPropagation()}
                                  >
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
