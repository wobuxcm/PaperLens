import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Archive,
  BookOpenText,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  CloudUpload,
  CornerDownLeft,
  Download,
  Edit3,
  Eye,
  FilePlus2,
  Highlighter,
  LayoutList,
  Loader2,
  MapPin,
  NotebookPen,
  Pencil,
  Presentation,
  Save,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type { HighlightItem, ModelConfig } from '../research/api';
import { HIGHLIGHT_COLORS } from '../research/Highlights';
import { VoiceInputButton } from './VoiceInputButton';
import { insertTextAtCursor } from '../utils/voiceRecorder';
import type {
  NoteCategory,
  NoteItem,
  PaperDigestResponse,
  PaperSummary,
} from '../types/paper';
import { AcademicMarkdown, InlineRichText } from '../utils/markdown';
import {
  NOTE_CATEGORIES,
  deleteNoteBlockInMarkdown,
  formatQuickNoteMarkdown,
  getNoteCategoryLabel,
  parseMarkdownToNoteBlocks,
  updateNoteCardInMarkdown,
  type NoteCardBlock,
} from '../utils/noteCards';
import { PaperDigestTab, formatDigestForNotesMarkdown } from './PaperDigestTab';

export type NotesViewMode = 'digest' | 'cards' | 'highlights' | 'edit' | 'preview';

export interface NotesPanelProps {
  paper: PaperSummary | null;
  content: string;
  conflict?: NoteItem;
  onResolve: (choice: 'draft' | 'server' | 'combine') => void;
  onAppend: (entry: string) => void;
  saveState: 'saved' | 'saving' | 'dirty' | 'error';
  updatedAt: string | null;
  hasApiAvailable: boolean;
  isGeneratingPaperSummary: boolean;
  onChangeContent: (nextContent: string) => void;
  onSaveNow: (contentToSave?: string) => Promise<void>;
  onGeneratePaperSummary: () => Promise<void>;
  onJumpToPage: (pageNum: number) => void;
  onOpenZoteroSync: () => void;
  onClose: () => void;
  highlights?: HighlightItem[];
  onJumpToHighlight?: (highlight: HighlightItem) => void;
  onDeleteHighlight?: (id: string) => Promise<void>;
  onOpenSeminarBrief?: () => void;
  requestedTab?: NotesViewMode | null;
  requestedTabNonce?: number;
  digest?: PaperDigestResponse | null;
  isDigestLoading?: boolean;
  isDigestRefiningAi?: boolean;
  digestError?: string | null;
  onEnsureDigestLoaded?: () => void;
  onRefreshLocalDigest?: () => void;
  onRefineDigestWithAi?: () => void;
  onJumpToDigestAnchor?: (
    pageNum: number,
    seqId?: string | null,
    blockId?: string | null,
  ) => void;
  onExportArchive?: (mode: 'download' | 'copy') => void;
  isExportingArchive?: boolean;
  quickCaptureRightSlot?: React.ReactNode;
  voiceAuth?: ModelConfig | null;
}

function isStandaloneBlockSubItem(item: string): boolean {
  const trimmed = item.trim();
  return (
    (trimmed.startsWith('$$') && trimmed.endsWith('$$')) ||
    (trimmed.startsWith('\\[') && trimmed.endsWith('\\]')) ||
    /^!\[[^\]]*\]\([^)\s]+\)$/.test(trimmed)
  );
}

const PAPER_NOTE_TEMPLATE = `## 核心创新点
- 

## 研究方法与关键参数 / 实验设置
- 核心方法 / 结构 / 模型: 
- 实验条件 / 材料 / 数据集: 
- 关键指标与性能结果: 

## 关键理论与公式
- 

## 启发、局限与待验证疑问
- 
`;

export const NotesPanel: React.FC<NotesPanelProps> = ({
  paper,
  content,
  conflict,
  onResolve,
  onAppend,
  saveState,
  updatedAt,
  hasApiAvailable,
  isGeneratingPaperSummary,
  onChangeContent,
  onSaveNow,
  onGeneratePaperSummary,
  onJumpToPage,
  onOpenZoteroSync,
  onClose,
  highlights,
  onJumpToHighlight,
  onDeleteHighlight,
  onOpenSeminarBrief,
  requestedTab,
  requestedTabNonce,
  digest = null,
  isDigestLoading = false,
  isDigestRefiningAi = false,
  digestError = null,
  onEnsureDigestLoaded,
  onRefreshLocalDigest,
  onRefineDigestWithAi,
  onJumpToDigestAnchor,
  onExportArchive,
  isExportingArchive = false,
  quickCaptureRightSlot,
  voiceAuth = null,
}) => {
  const [viewMode, setViewMode] = useState<NotesViewMode>(() => requestedTab ?? 'cards');
  const [quickCategory, setQuickCategory] = useState<NoteCategory>('innovation');
  const [quickText, setQuickText] = useState('');
  const [editingCardId, setEditingCardId] = useState<string | null>(null);
  const [editCategory, setEditCategory] = useState<NoteCategory>('quote');
  const [editBody, setEditBody] = useState('');
  const [expandedQuotes, setExpandedQuotes] = useState<Set<string>>(new Set());
  const [lightboxImage, setLightboxImage] = useState<{ src: string; alt: string } | null>(null);

  const latestContentRef = useRef(content);
  latestContentRef.current = content;
  const quickInputRef = useRef<HTMLInputElement | null>(null);
  const editTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const ensureDigestRef = useRef(onEnsureDigestLoaded);
  ensureDigestRef.current = onEnsureDigestLoaded;

  useEffect(() => {
    setEditingCardId(null);
    setExpandedQuotes(new Set());
    setLightboxImage(null);
  }, [paper?.id]);

  useEffect(() => {
    if (!lightboxImage) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setLightboxImage(null);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [lightboxImage]);

  const handleOpenImage = (src: string, alt: string): void => {
    setLightboxImage({ src, alt });
  };

  useEffect(() => {
    if (requestedTab) {
      setViewMode(requestedTab);
    }
  }, [requestedTab, requestedTabNonce]);

  useEffect(() => {
    if (viewMode === 'digest' && paper?.id) {
      ensureDigestRef.current?.();
    }
  }, [viewMode, paper?.id]);

  const parsedBlocks = useMemo(() => parseMarkdownToNoteBlocks(content), [content]);
  const cardCount = useMemo(
    () => parsedBlocks.filter((b) => b.kind === 'card').length,
    [parsedBlocks],
  );
  const safeHighlights = highlights ?? [];
  useEffect(() => {
    if (viewMode === 'highlights' && safeHighlights.length === 0) {
      setViewMode('cards');
    }
  }, [viewMode, safeHighlights.length]);
  const highlightsById = useMemo(() => {
    const map = new Map<string, HighlightItem>();
    for (const hl of safeHighlights) {
      map.set(hl.id, hl);
    }
    return map;
  }, [safeHighlights]);
  const sortedHighlights = useMemo(
    () =>
      [...safeHighlights].sort((a, b) => {
        if (a.page_num !== b.page_num) {
          return a.page_num - b.page_num;
        }
        return a.created_at.localeCompare(b.created_at);
      }),
    [safeHighlights],
  );

  const commitImmediately = (next: string): void => {
    onChangeContent(next);
    void onSaveNow(next);
  };

  const handleTextChange = onChangeContent;
  const handleBlur = (): void => { if (saveState === 'dirty') void onSaveNow(); };

  const handleQuickCaptureSubmit = (): void => {
    const trimmed = quickText.trim();
    if (!trimmed) {
      return;
    }
    const entry = formatQuickNoteMarkdown({
      category: quickCategory,
      thought: trimmed,
    });
    setQuickText('');
    onAppend(entry);
  };

  const startEditCard = (card: NoteCardBlock): void => {
    setEditingCardId(card.id);
    setEditCategory(card.category);
    const combined = [card.body, ...card.subBullets].filter((s) => s.length > 0).join('\n');
    setEditBody(combined);
  };

  const commitEditCard = (card: NoteCardBlock): void => {
    const trimmed = editBody.trim();
    if (!trimmed) {
      return;
    }
    const next = updateNoteCardInMarkdown(latestContentRef.current, card, editCategory, trimmed);
    setEditingCardId(null);
    commitImmediately(next);
  };

  const handleDeleteCard = (card: NoteCardBlock): void => {
    const next = deleteNoteBlockInMarkdown(latestContentRef.current, card);
    if (editingCardId === card.id) {
      setEditingCardId(null);
    }
    commitImmediately(next);
  };

  const toggleQuoteExpand = (cardId: string): void => {
    setExpandedQuotes((prev) => {
      const next = new Set(prev);
      if (next.has(cardId)) {
        next.delete(cardId);
      } else {
        next.add(cardId);
      }
      return next;
    });
  };

  const handleInsertTemplate = (): void => {
    const next = content.trim()
      ? `${content.trimEnd()}\n\n${PAPER_NOTE_TEMPLATE}`
      : `# ${paper?.title ?? '论文精读笔记'}\n\n${PAPER_NOTE_TEMPLATE}`;
    commitImmediately(next);
    setViewMode('edit');
  };

  const handleExportMarkdown = (): void => {
    if (!paper) {
      return;
    }
    const safeTitle = paper.title.replace(/[\\/:*?"<>|]+/g, '_').slice(0, 64) || 'paper_notes';
    const blob = new Blob([content || `# ${paper.title}\n`], {
      type: 'text/markdown;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${safeTitle}_笔记.md`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };

  const handleAppendDigestToNote = (nextDigest: PaperDigestResponse): void => {
    const formatted = formatDigestForNotesMarkdown(nextDigest);
    if (!formatted.trim()) {
      return;
    }
    onAppend(formatted);
  };

  const handleJumpDigestAnchor = (
    pageNum: number,
    seqId?: string | null,
    blockId?: string | null,
  ): void => {
    if (onJumpToDigestAnchor) {
      onJumpToDigestAnchor(pageNum, seqId, blockId);
      return;
    }
    onJumpToPage(pageNum);
  };

  const handleExportArchiveAction = (mode: 'download' | 'copy'): void => {
    if (onExportArchive) {
      onExportArchive(mode);
      return;
    }
    if (mode === 'download') {
      handleExportMarkdown();
    }
  };

  return (
    <aside className="notes-panel" aria-label="精读笔记">
      <div className="notes-header">
        <div className="notes-title-row">
          <NotebookPen size={16} />
          <h3>精读笔记</h3>
          {paper && cardCount > 0 && <span className="notes-count-chip">{cardCount}</span>}
          <span className={`save-badge state-${saveState}`}>
            {saveState === 'saving' && (
              <>
                <Loader2 size={11} className="spin" />
                保存中
              </>
            )}
            {saveState === 'saved' && (
              <>
                <CheckCircle2 size={11} />
                已保存
              </>
            )}
            {saveState === 'dirty' && '待保存'}
            {saveState === 'error' && '保存失败'}
          </span>
        </div>

        <div className="notes-header-actions">
          {paper && onExportArchive && (
            <button
              type="button"
              className="mini-action-btn notes-archive-btn"
              disabled={isExportingArchive}
              onClick={() => onExportArchive('download')}
              title="一键导出 Obsidian / Markdown 精读归档（含速览、高亮、笔记、图表与符号表，0 Token）"
            >
              {isExportingArchive ? (
                <Loader2 size={12} className="spin" />
              ) : (
                <Archive size={12} />
              )}
              精读归档
            </button>
          )}
          <button
            type="button"
            className="icon-close-sm"
            onClick={onClose}
            aria-label="收起笔记面板"
          >
            <X size={15} />
          </button>
        </div>
      </div>

      {conflict ? <div className="pl-conflict" role="alert">
        <strong>另一窗口已修改笔记</strong>
        <p>本窗口草稿保留在下方。请先核对已同步版本，也可导出草稿后再选择。</p>
        <details><summary>查看已同步版本</summary><pre>{conflict.content_md || '（空白笔记）'}</pre></details>
        <div className="pl-inline">
          <button className="pl-small" onClick={handleExportMarkdown}>导出草稿</button>
          <button className="pl-small" onClick={() => onResolve('combine')}>两版都保留</button>
          <button className="pl-link" onClick={() => { if (window.confirm('放弃本窗口草稿，使用已同步版本？')) onResolve('server'); }}>用已同步版本</button>
          <button className="pl-link" onClick={() => { if (window.confirm('用本窗口草稿覆盖已同步版本？')) onResolve('draft'); }}>用本窗口草稿</button>
        </div>
      </div> : saveState === 'error' && paper && <div className="pl-conflict" role="alert">
        尚未保存到电脑。<button className="pl-small" onClick={() => void onSaveNow()}>重试保存</button>
      </div>}
      {!paper ? (
        <div className="notes-empty">
          <p>请先在左侧选择或导入一篇论文，即可记录并自动保存与该论文绑定的精读笔记。</p>
        </div>
      ) : (
        <>
          <div className="notes-toolbar">
            <div className="notes-toolbar-row">
              <div className="notes-mode-tabs" role="tablist" aria-label="笔记视图模式">
                <button
                  type="button"
                  role="tab"
                  aria-selected={viewMode === 'digest'}
                  className={viewMode === 'digest' ? 'active' : ''}
                  onClick={() => setViewMode('digest')}
                  title="30 秒结构化论文速览卡（本地 0 Token 提取 + 原文锚点）"
                >
                  <BookOpenText size={11} />
                  <span>速览</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={viewMode === 'cards'}
                  className={viewMode === 'cards' ? 'active' : ''}
                  onClick={() => setViewMode('cards')}
                >
                  <LayoutList size={11} />
                  <span>卡片</span>
                </button>
                {safeHighlights.length > 0 && (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={viewMode === 'highlights'}
                    className={viewMode === 'highlights' ? 'active' : ''}
                    onClick={() => setViewMode('highlights')}
                  >
                    <Highlighter size={11} />
                    <span>高亮</span>
                    <span className="notes-tab-count">{safeHighlights.length}</span>
                  </button>
                )}
                <button
                  type="button"
                  role="tab"
                  aria-selected={viewMode === 'edit'}
                  className={viewMode === 'edit' ? 'active' : ''}
                  onClick={() => setViewMode('edit')}
                >
                  <Edit3 size={11} />
                  <span>编辑</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={viewMode === 'preview'}
                  className={viewMode === 'preview' ? 'active' : ''}
                  onClick={() => setViewMode('preview')}
                >
                  <Eye size={11} />
                  <span>预览</span>
                </button>
              </div>
            </div>

            {viewMode !== 'digest' && (
              <div className="notes-tool-actions">
                {hasApiAvailable && (
                  <button
                    type="button"
                    className="mini-action-btn ai-digest-btn"
                    disabled={isGeneratingPaperSummary}
                    onClick={() => void onGeneratePaperSummary()}
                    title="调用 AI 基于论文摘要、引言与结论一键生成结构化精读笔记"
                  >
                    {isGeneratingPaperSummary ? (
                      <Loader2 size={12} className="spin" />
                    ) : (
                      <Sparkles size={12} />
                    )}
                    {isGeneratingPaperSummary ? '提炼中...' : 'AI 提炼全文'}
                  </button>
                )}
                {onOpenSeminarBrief && (
                  <button
                    type="button"
                    className="mini-action-btn"
                    onClick={onOpenSeminarBrief}
                    title="基于本篇高亮、速记笔记与关键图生成组会汇报讲稿 / PPT 大纲"
                  >
                    <Presentation size={12} />
                    组会讲稿
                  </button>
                )}
                <button
                  type="button"
                  className="mini-action-btn"
                  onClick={handleInsertTemplate}
                  title="插入论文精读笔记结构模板"
                >
                  <FilePlus2 size={12} />
                  模板
                </button>
                <button
                  type="button"
                  className="mini-action-btn"
                  onClick={() => void onSaveNow(content)}
                  title="立即保存到 SQLite"
                >
                  <Save size={12} />
                  保存
                </button>
                <button
                  type="button"
                  className="mini-action-btn"
                  onClick={handleExportMarkdown}
                  title="导出纯笔记为本地 .md 文件"
                >
                  <Download size={12} />
                  导出
                </button>
                <button
                  type="button"
                  className="mini-action-btn accent"
                  onClick={onOpenZoteroSync}
                  title="同步到 Zotero 子笔记（一键复制或 Web API 直推）"
                >
                  <CloudUpload size={12} />
                  Zotero
                </button>
              </div>
            )}
          </div>

          <div className="notes-body">
            {viewMode === 'digest' && (
              <PaperDigestTab
                paper={paper}
                digest={digest}
                isLoading={isDigestLoading}
                isRefiningAi={isDigestRefiningAi}
                error={digestError}
                hasApiAvailable={hasApiAvailable}
                onRefreshLocal={() => onRefreshLocalDigest?.()}
                onRefineWithAi={() => onRefineDigestWithAi?.()}
                onJumpToAnchor={handleJumpDigestAnchor}
                onAppendDigestToNote={handleAppendDigestToNote}
                onExportArchive={handleExportArchiveAction}
                isExportingArchive={isExportingArchive}
              />
            )}

            {viewMode === 'cards' && (
              <div className="notes-cards-view">
                {/* Quick Capture Bar */}
                <div className="notes-quick-capture">
                  <div className="note-tag-row compact" role="radiogroup" aria-label="速记标签">
                    {NOTE_CATEGORIES.map((item) => (
                      <button
                        key={item.key}
                        type="button"
                        role="radio"
                        aria-checked={quickCategory === item.key}
                        className={`note-tag-pill cat-${item.key} ${quickCategory === item.key ? 'active' : ''}`}
                        onClick={() => setQuickCategory(item.key)}
                      >
                        {item.label}
                      </button>
                    ))}
                  </div>
                  <div className="notes-quick-input-row">
                    <input
                      ref={quickInputRef}
                      type="text"
                      className="notes-quick-input"
                      value={quickText}
                      onChange={(e) => setQuickText(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                          e.preventDefault();
                          handleQuickCaptureSubmit();
                        }
                      }}
                      placeholder="想到什么直接记一行，回车归档..."
                      aria-label="快速记录一条想法"
                    />
                    {quickCaptureRightSlot ?? (
                      <VoiceInputButton
                        size="sm"
                        auth={voiceAuth}
                        contextHint={paper.title}
                        ariaLabel="语音快速记录笔记"
                        onTranscribed={(spoken) => {
                          const { nextValue, nextCursor } = insertTextAtCursor(
                            quickInputRef.current,
                            quickText,
                            spoken,
                          );
                          setQuickText(nextValue);
                          window.requestAnimationFrame(() => {
                            const el = quickInputRef.current;
                            if (el) {
                              el.focus();
                              el.setSelectionRange(nextCursor, nextCursor);
                            }
                          });
                        }}
                      />
                    )}
                    <button
                      type="button"
                      className="notes-quick-send-btn"
                      disabled={!quickText.trim()}
                      onClick={handleQuickCaptureSubmit}
                      title="回车归档到速记卡片"
                      aria-label="保存速记"
                    >
                      <CornerDownLeft size={13} />
                    </button>
                  </div>
                </div>

                {/* Card Stream */}
                <div className="notes-card-stream">
                  {parsedBlocks.length === 0 ? (
                    <div className="notes-cards-empty">
                      <p className="notes-cards-empty-title">像聊天一样轻松记论文笔记</p>
                      <ul>
                        <li>
                          <strong>随手一行</strong>：在上方选个标签直接输入，按回车即归档
                        </li>
                        <li>
                          <strong>右键速记</strong>：在论文任意段落/句子上点右键，选标签或让 AI 提炼要点
                        </li>
                        <li>
                          <strong>页码回跳</strong>：每条速记自动附带页码，点一下立刻滚回原文位置
                        </li>
                      </ul>
                      <div className="notes-cards-empty-cta">
                        {hasApiAvailable && (
                          <button
                            type="button"
                            className="btn-primary-sm"
                            disabled={isGeneratingPaperSummary}
                            onClick={() => void onGeneratePaperSummary()}
                          >
                            {isGeneratingPaperSummary ? (
                              <Loader2 size={13} className="spin" />
                            ) : (
                              <Sparkles size={13} />
                            )}
                            {isGeneratingPaperSummary ? 'AI 正在提炼全文...' : 'AI 一键提炼全文笔记'}
                          </button>
                        )}
                      </div>
                    </div>
                  ) : (
                    parsedBlocks.map((block) => {
                      if (block.kind === 'heading') {
                        return (
                          <div
                            key={block.id}
                            className={`note-stream-heading level-${Math.min(block.level, 3)}`}
                          >
                            <InlineRichText text={block.text} onImageClick={handleOpenImage} />
                          </div>
                        );
                      }

                      const isEditing = editingCardId === block.id;
                      const quoteText = block.quotes.join('\n');
                      const isLongQuote = quoteText.length > 140 || block.quotes.length > 2;
                      const isQuoteExpanded = expandedQuotes.has(block.id);

                      return (
                        <article
                          key={block.id}
                          className={`note-card-item cat-${block.category}`}
                        >
                          <div className="note-card-meta">
                            <div className="note-card-badges">
                              <span className={`note-card-cat cat-${block.category}`}>
                                {getNoteCategoryLabel(block.category)}
                              </span>
                              {block.pageNum !== null && (
                                <button
                                  type="button"
                                  className="note-page-jump-btn"
                                  onClick={() => onJumpToPage(block.pageNum as number)}
                                  title={`点击跳转到论文第 ${block.pageNum} 页`}
                                >
                                  <MapPin size={10} />
                                  P.{block.pageNum}
                                </button>
                              )}
                              {block.highlightId && (() => {
                                const linkedHl = highlightsById.get(block.highlightId);
                                const dotColor = linkedHl
                                  ? HIGHLIGHT_COLORS[linkedHl.color]?.hex ?? '#facc15'
                                  : '#facc15';
                                return (
                                  <button
                                    type="button"
                                    className="pl-hl-card-jump-btn"
                                    onClick={() => {
                                      if (linkedHl && onJumpToHighlight) {
                                        onJumpToHighlight(linkedHl);
                                      } else if (block.pageNum !== null) {
                                        onJumpToPage(block.pageNum);
                                      }
                                    }}
                                    title={
                                      linkedHl
                                        ? `定位到第 ${linkedHl.page_num} 页的荧光高亮`
                                        : '对应高亮已删除，点击跳回页码'
                                    }
                                  >
                                    <span
                                      className="pl-hl-dot"
                                      style={{ backgroundColor: dotColor }}
                                      aria-hidden="true"
                                    />
                                    定位高亮
                                  </button>
                                );
                              })()}
                            </div>

                            {!isEditing && (
                              <div className="note-card-ops">
                                <button
                                  type="button"
                                  className="note-card-icon-btn"
                                  onClick={() => startEditCard(block)}
                                  title="编辑此条笔记"
                                  aria-label="编辑此条笔记"
                                >
                                  <Pencil size={12} />
                                </button>
                                <button
                                  type="button"
                                  className="note-card-icon-btn danger"
                                  onClick={() => handleDeleteCard(block)}
                                  title="删除此条笔记"
                                  aria-label="删除此条笔记"
                                >
                                  <Trash2 size={12} />
                                </button>
                              </div>
                            )}
                          </div>

                          {isEditing ? (
                            <div className="note-card-editor">
                              <div className="note-tag-row compact">
                                {NOTE_CATEGORIES.map((item) => (
                                  <button
                                    key={item.key}
                                    type="button"
                                    className={`note-tag-pill cat-${item.key} ${editCategory === item.key ? 'active' : ''}`}
                                    onClick={() => setEditCategory(item.key)}
                                  >
                                    {item.label}
                                  </button>
                                ))}
                              </div>
                              <textarea
                                ref={editTextareaRef}
                                className="note-card-edit-textarea"
                                rows={3}
                                value={editBody}
                                onChange={(e) => setEditBody(e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.key === 'Escape') {
                                    setEditingCardId(null);
                                  } else if (
                                    e.key === 'Enter' &&
                                    (e.ctrlKey || e.metaKey)
                                  ) {
                                    e.preventDefault();
                                    commitEditCard(block);
                                  }
                                }}
                                autoFocus
                              />
                              <div className="note-card-edit-actions">
                                <VoiceInputButton
                                  size="sm"
                                  auth={voiceAuth}
                                  contextHint={paper.title}
                                  ariaLabel="语音编辑此条笔记"
                                  onTranscribed={(spoken) => {
                                    const { nextValue, nextCursor } = insertTextAtCursor(
                                      editTextareaRef.current,
                                      editBody,
                                      spoken,
                                    );
                                    setEditBody(nextValue);
                                    window.requestAnimationFrame(() => {
                                      const el = editTextareaRef.current;
                                      if (el) {
                                        el.focus();
                                        el.setSelectionRange(nextCursor, nextCursor);
                                      }
                                    });
                                  }}
                                />
                                <button
                                  type="button"
                                  className="mini-action-btn"
                                  onClick={() => setEditingCardId(null)}
                                >
                                  取消
                                </button>
                                <button
                                  type="button"
                                  className="mini-action-btn accent"
                                  disabled={!editBody.trim()}
                                  onClick={() => commitEditCard(block)}
                                >
                                  <Check size={12} />
                                  保存
                                </button>
                              </div>
                            </div>
                          ) : (
                            <>
                              {block.body && (
                                <div className="note-card-body">
                                  <InlineRichText
                                    text={block.body}
                                    onImageClick={handleOpenImage}
                                  />
                                </div>
                              )}
                              {block.subBullets.length > 0 && (
                                <ul className="note-card-sublist">
                                  {block.subBullets.map((sub, idx) => (
                                    <li
                                      key={`${block.id}-sub-${idx}`}
                                      className={
                                        isStandaloneBlockSubItem(sub)
                                          ? 'note-card-subitem-block'
                                          : undefined
                                      }
                                    >
                                      <InlineRichText
                                        text={sub}
                                        onImageClick={handleOpenImage}
                                      />
                                    </li>
                                  ))}
                                </ul>
                              )}
                              {block.quotes.length > 0 && (
                                <div
                                  className={`note-card-quotes ${isLongQuote && !isQuoteExpanded ? 'is-clamped' : ''}`}
                                >
                                  {block.quotes.map((q, idx) => (
                                    <p key={`${block.id}-q-${idx}`}>
                                      <InlineRichText
                                        text={q}
                                        onImageClick={handleOpenImage}
                                      />
                                    </p>
                                  ))}
                                  {isLongQuote && (
                                    <button
                                      type="button"
                                      className="note-quote-toggle"
                                      onClick={() => toggleQuoteExpand(block.id)}
                                    >
                                      {isQuoteExpanded ? (
                                        <>
                                          <ChevronUp size={11} />
                                          收起原文
                                        </>
                                      ) : (
                                        <>
                                          <ChevronDown size={11} />
                                          展开原文
                                        </>
                                      )}
                                    </button>
                                  )}
                                </div>
                              )}
                            </>
                          )}
                        </article>
                      );
                    })
                  )}
                </div>
              </div>
            )}

            {viewMode === 'highlights' && (
              <div className="pl-hl-list">
                {sortedHighlights.length === 0 ? (
                  <div className="notes-cards-empty">
                    <p className="notes-cards-empty-title">暂无荧光高亮标注</p>
                    <ul>
                      <li>
                        在原版 PDF 或双语对照工具栏点击 <strong>「荧光高亮」</strong>，选择颜色后直接在 PDF 页面拖框标注
                      </li>
                      <li>
                        点击高亮块可补写附注、切换 4 种颜色，或一键<strong>「记入笔记」</strong>生成双向跳转卡片
                      </li>
                    </ul>
                  </div>
                ) : (
                  sortedHighlights.map((hl) => {
                    const meta = HIGHLIGHT_COLORS[hl.color] ?? HIGHLIGHT_COLORS.yellow;
                    return (
                      <article
                        key={hl.id}
                        className={`pl-hl-list-item pl-hl-border-${hl.color}`}
                        onClick={() => onJumpToHighlight?.(hl)}
                        role="button"
                        tabIndex={0}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            onJumpToHighlight?.(hl);
                          }
                        }}
                        title={`点击跳转到第 ${hl.page_num} 页并脉冲定位此高亮`}
                      >
                        <div className="pl-hl-list-head">
                          <div className="pl-hl-list-meta">
                            <span
                              className={`pl-hl-dot pl-hl-dot-${hl.color}`}
                              style={{ backgroundColor: meta.hex }}
                              aria-hidden="true"
                            />
                            <span className="pl-hl-list-label">{meta.label}</span>
                            <span className="pl-hl-page-chip">P.{hl.page_num}</span>
                          </div>
                          {onDeleteHighlight && (
                            <button
                              type="button"
                              className="note-card-icon-btn danger"
                              onClick={(e) => {
                                e.stopPropagation();
                                void onDeleteHighlight(hl.id);
                              }}
                              title="删除此条高亮"
                              aria-label="删除此条高亮"
                            >
                              <Trash2 size={12} />
                            </button>
                          )}
                        </div>
                        {hl.quote_text && (
                          <p className="pl-hl-list-quote">{hl.quote_text}</p>
                        )}
                        {hl.note_text && (
                          <p className="pl-hl-list-note">{hl.note_text}</p>
                        )}
                      </article>
                    );
                  })
                )}
              </div>
            )}

            {viewMode === 'edit' && (
              <textarea
                className="notes-textarea"
                value={content}
                onChange={(e) => handleTextChange(e.target.value)}
                onBlur={handleBlur}
                placeholder={`在此自由撰写或微调 Markdown 精读笔记...\n\n提示：切回「速记卡片」可体验一行回车归档、右键段落速记与 AI 全文提炼，底层均与此处 Markdown 实时双向同步。`}
                aria-label="论文 Markdown 笔记编辑器"
              />
            )}

            {viewMode === 'preview' && (
              <div className="notes-preview">
                {content.trim() ? (
                  <AcademicMarkdown content={content} onImageClick={handleOpenImage} />
                ) : (
                  <p className="notes-preview-empty">
                    暂无笔记内容，可在「速记卡片」或「Markdown」中开始记录。
                  </p>
                )}
              </div>
            )}
          </div>

          <div className="notes-footer">
            <span>卡片与 Markdown 实时双向同步至 SQLite</span>
            {updatedAt && <span>更新于 {updatedAt.replace('T', ' ').slice(0, 19)}</span>}
          </div>
        </>
      )}

      {lightboxImage &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className="note-img-lightbox"
            role="dialog"
            aria-modal="true"
            aria-label={lightboxImage.alt || '图片放大预览'}
            onClick={() => setLightboxImage(null)}
          >
            <div
              className="note-img-lightbox-dialog"
              onClick={(e) => e.stopPropagation()}
            >
              <button
                type="button"
                className="note-img-lightbox-close"
                onClick={() => setLightboxImage(null)}
                aria-label="关闭大图预览"
                title="关闭 (Esc)"
              >
                <X size={18} />
              </button>
              <img
                src={lightboxImage.src}
                alt={lightboxImage.alt}
                className="note-img-lightbox-img"
              />
              {lightboxImage.alt && (
                <div className="note-img-lightbox-caption">{lightboxImage.alt}</div>
              )}
            </div>
          </div>,
          document.body,
        )}
    </aside>
  );
};
