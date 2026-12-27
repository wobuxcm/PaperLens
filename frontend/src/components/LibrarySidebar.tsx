import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookMarked,
  BookOpenCheck,
  Check,
  FileText,
  Columns3,
  NotebookTabs,
  Tags,
  FolderInput,
  ListTree,
  Loader2,
  Search,
  Settings2,
  Sparkles,
  Trash2,
  UploadCloud,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { emptyFilter, filterPapers, FilterBar } from '../research/LibraryTools';
import { statusNames } from '../research/Shared';
import type { ToolTarget } from '../research/api';
import type {
  HealthResponse,
  OutlineItem,
  PaperSourceOrigin,
  PaperSummary,
  ServerLlmStatus,
  ZoteroStatusResponse,
} from '../types/paper';

export interface LibrarySidebarProps {
  papers: PaperSummary[];
  selectedPaperId: string | null;
  health: HealthResponse | null;
  llmStatus: ServerLlmStatus | null;
  zoteroStatus: ZoteroStatusResponse | null;
  isUploading: boolean;
  isSampleLoading: boolean;
  isZoteroImporting: boolean;
  fileInputRef: React.RefObject<HTMLInputElement | null>;
  onSelectPaper: (paperId: string) => void;
  onUploadFile: (file: File) => Promise<void>;
  onLoadSample: () => Promise<void>;
  onImportZotero: () => Promise<void>;
  onDeletePaper: (paperId: string) => Promise<void>;
  onOpenGlossary: () => void;
  onTools: (target: ToolTarget) => void;
  onEditLibrary: (paper: PaperSummary) => void;
  onOpenApiSettings: () => void;
  onOpenZoteroGuide: () => void;
  onCloseMobileDrawer: () => void;
  outlineItems?: OutlineItem[];
  isOutlineLoading?: boolean;
  currentPageNum?: number;
  onJumpToOutline?: (item: OutlineItem) => void;
}

function getOriginMeta(origin: PaperSourceOrigin | undefined): { label: string; cls: string } {
  switch (origin) {
    case 'zotero':
      return { label: 'Zotero', cls: 'origin-zotero' };
    case 'sample':
      return { label: '示例', cls: 'origin-sample' };
    case 'local_path':
      return { label: '本地联动', cls: 'origin-local' };
    default:
      return { label: '本地', cls: 'origin-local' };
  }
}

export const LibrarySidebar: React.FC<LibrarySidebarProps> = ({
  papers,
  selectedPaperId,
  health,
  llmStatus,
  zoteroStatus,
  isUploading,
  isSampleLoading,
  isZoteroImporting,
  fileInputRef,
  onSelectPaper,
  onUploadFile,
  onLoadSample,
  onImportZotero,
  onDeletePaper,
  onOpenGlossary,
  onTools,
  onEditLibrary,
  onOpenApiSettings,
  onOpenZoteroGuide,
  onCloseMobileDrawer,
  outlineItems = [],
  isOutlineLoading = false,
  currentPageNum,
  onJumpToOutline,
}) => {
  const [isDragOver, setIsDragOver] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<'library' | 'outline'>('library');
  const [filters, setFilters] = useState(emptyFilter);
  const visible = useMemo(() => filterPapers(papers, filters), [papers, filters]);
  const [outlineFilter, setOutlineFilter] = useState('');
  const confirmTimerRef = useRef<number | null>(null);

  const effectiveTab: 'library' | 'outline' = selectedPaperId ? activeTab : 'library';

  useEffect(() => {
    setOutlineFilter('');
  }, [selectedPaperId]);

  const activeOutlineId = useMemo(() => {
    if (typeof currentPageNum !== 'number' || currentPageNum < 1 || outlineItems.length === 0) {
      return null;
    }
    let activeId: string | null = null;
    for (const item of outlineItems) {
      if (item.page_num <= currentPageNum) {
        activeId = item.id;
      }
    }
    return activeId;
  }, [outlineItems, currentPageNum]);

  const filteredOutlineItems = useMemo(() => {
    const trimmed = outlineFilter.trim().toLowerCase();
    if (!trimmed) {
      return outlineItems;
    }
    const pageNeedle = trimmed.replace(/^p\.?\s*/i, '');
    return outlineItems.filter(
      (item) =>
        item.title.toLowerCase().includes(trimmed) ||
        `p.${item.page_num}`.includes(trimmed) ||
        (pageNeedle.length > 0 && String(item.page_num) === pageNeedle),
    );
  }, [outlineItems, outlineFilter]);

  const outlineSourceLabel = useMemo(() => {
    if (outlineItems.length === 0) {
      return null;
    }
    const hasPdfToc = outlineItems.some((item) => item.source === 'pdf_toc');
    return hasPdfToc ? 'PDF 书签' : '自动识别章节';
  }, [outlineItems]);

  const handleFiles = async (files: FileList | null): Promise<void> => {
    const file = files?.[0];
    if (!file) {
      return;
    }
    await onUploadFile(file);
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>): void => {
    e.preventDefault();
    setIsDragOver(false);
    void handleFiles(e.dataTransfer.files);
  };

  const handleDeleteClick = (e: React.MouseEvent, paperId: string): void => {
    e.stopPropagation();
    if (confirmDeleteId === paperId) {
      if (confirmTimerRef.current !== null) {
        window.clearTimeout(confirmTimerRef.current);
      }
      setConfirmDeleteId(null);
      void onDeletePaper(paperId);
      return;
    }
    setConfirmDeleteId(paperId);
    if (confirmTimerRef.current !== null) {
      window.clearTimeout(confirmTimerRef.current);
    }
    confirmTimerRef.current = window.setTimeout(() => {
      setConfirmDeleteId(null);
    }, 3500);
  };

  const isServerMode = Boolean(health?.server_mode);
  const showLocalZotero = health
    ? (health.local_zotero_available ?? !health.server_mode)
    : false;
  const unimportedZoteroCount = zoteroStatus
    ? Math.max(0, zoteroStatus.pdf_count - zoteroStatus.imported_count)
    : 0;

  return (
    <aside className="library-sidebar" aria-label="论文库与工具配置">
      <div className="sidebar-mobile-head">
        <span>{isServerMode ? '云端论文库' : '本地论文库'}</span>
        <button
          type="button"
          className="icon-close-sm"
          onClick={onCloseMobileDrawer}
          aria-label="关闭论文库抽屉"
        >
          <X size={16} />
        </button>
      </div>

      <div className="sidebar-section">
        <div
          className={`upload-dropzone ${isDragOver ? 'drag-over' : ''} ${isUploading ? 'uploading' : ''}`}
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragOver(true);
          }}
          onDragLeave={() => setIsDragOver(false)}
          onDrop={handleDrop}
          onClick={() => fileInputRef.current?.click()}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              fileInputRef.current?.click();
            }
          }}
        >
          <input
            ref={fileInputRef}
            type="file"
            accept=".pdf,application/pdf"
            className="hidden-file-input"
            onChange={(e) => {
              void handleFiles(e.target.files);
              e.target.value = '';
            }}
          />
          <UploadCloud size={21} className="upload-icon" />
          <div className="upload-copy">
            <strong>{isUploading ? '正在解析双栏 PDF...' : '拖拽或点击导入 PDF'}</strong>
            <span>自动识别双栏顺序、去连字符、提取插图</span>
          </div>
        </div>

        <div className="sidebar-quick-actions">
          {showLocalZotero && (
            <button
              type="button"
              className="zotero-import-btn"
              onClick={() => void onImportZotero()}
              disabled={isZoteroImporting}
              title={
                zoteroStatus?.installed
                  ? `只读扫描 ${zoteroStatus.storage_dir}（共 ${zoteroStatus.pdf_count} 篇，已导入 ${zoteroStatus.imported_count} 篇）`
                  : '从本地 Zotero 文献库只读导入 PDF'
              }
            >
              {isZoteroImporting ? <Loader2 size={14} className="spin" /> : <FolderInput size={14} />}
              <span>{isZoteroImporting ? '正在只读导入...' : '从 Zotero 导入'}</span>
              {unimportedZoteroCount > 0 ? (
                <span className="zotero-badge-pending">+{unimportedZoteroCount}</span>
              ) : zoteroStatus && zoteroStatus.imported_count > 0 ? (
                <span className="zotero-badge-synced">{zoteroStatus.imported_count}</span>
              ) : null}
            </button>
          )}

          <button
            type="button"
            className="sample-paper-btn"
            onClick={() => void onLoadSample()}
            disabled={isSampleLoading}
          >
            <Sparkles size={14} />
            {isSampleLoading ? '加载示例论文中...' : '加载示例论文'}
          </button>
        </div>
      </div>

      {selectedPaperId ? (
        <div className="sidebar-tabs" role="tablist" aria-label="侧栏视图切换">
          <button
            type="button"
            role="tab"
            aria-selected={effectiveTab === 'library'}
            className={`sidebar-tab-btn ${effectiveTab === 'library' ? 'active' : ''}`}
            onClick={() => setActiveTab('library')}
          >
            <span>论文库</span>
            <span className="count-pill">{papers.length}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={effectiveTab === 'outline'}
            className={`sidebar-tab-btn ${effectiveTab === 'outline' ? 'active' : ''}`}
            onClick={() => setActiveTab('outline')}
          >
            <ListTree size={12} aria-hidden="true" />
            <span>章节目录</span>
            <span className="count-pill">
              {isOutlineLoading ? <Loader2 size={10} className="spin" /> : outlineItems.length}
            </span>
          </button>
        </div>
      ) : (
        <div className="sidebar-list-header">
          <span>本地论文库</span>
          <span className="count-pill">{papers.length}</span>
        </div>
      )}

      {effectiveTab === 'outline' ? (
        <div className="outline-panel" role="tabpanel" aria-label="章节大纲目录">
          {(outlineItems.length > 0 || outlineSourceLabel) && (
            <div className="outline-toolbar">
              <div className="outline-filter-box">
                <Search size={12} className="outline-filter-icon" aria-hidden="true" />
                <input
                  type="text"
                  className="outline-filter-input"
                  value={outlineFilter}
                  onChange={(e) => setOutlineFilter(e.target.value)}
                  placeholder="过滤章节标题或页码..."
                  aria-label="过滤章节目录"
                />
                {outlineFilter && (
                  <button
                    type="button"
                    className="outline-filter-clear"
                    onClick={() => setOutlineFilter('')}
                    aria-label="清空目录过滤"
                  >
                    <X size={11} />
                  </button>
                )}
              </div>
              {outlineSourceLabel && (
                <div className="outline-source-row">
                  <span className="outline-source-badge">{outlineSourceLabel}</span>
                  {outlineFilter.trim() && (
                    <span className="outline-filter-count">
                      {filteredOutlineItems.length} / {outlineItems.length}
                    </span>
                  )}
                </div>
              )}
            </div>
          )}

          <div className="outline-list">
            {isOutlineLoading ? (
              <div className="outline-empty">
                <Loader2 size={20} className="spin" />
                <p>正在解析章节目录...</p>
                <span>正在读取 PDF 内嵌书签与章节标题。</span>
              </div>
            ) : outlineItems.length === 0 ? (
              <div className="outline-empty">
                <ListTree size={22} />
                <p>未检测到章节目录</p>
                <span>当前 PDF 不含内嵌书签，也未识别到明显章节标题。</span>
              </div>
            ) : filteredOutlineItems.length === 0 ? (
              <div className="outline-empty">
                <Search size={20} />
                <p>没有匹配的章节</p>
                <button
                  type="button"
                  className="outline-reset-btn"
                  onClick={() => setOutlineFilter('')}
                >
                  清空过滤条件
                </button>
              </div>
            ) : (
              filteredOutlineItems.map((item) => {
                const level = Math.min(3, Math.max(1, Math.round(item.level || 1)));
                const isActive = item.id === activeOutlineId;
                return (
                  <button
                    key={item.id}
                    type="button"
                    className={`outline-item outline-level-${level} ${isActive ? 'active' : ''}`}
                    aria-current={isActive ? 'location' : undefined}
                    title={`${item.title}（第 ${item.page_num} 页）`}
                    onClick={() => {
                      onJumpToOutline?.(item);
                      onCloseMobileDrawer();
                    }}
                  >
                    <span className="outline-item-title">{item.title}</span>
                    <span className="outline-page-pill">P.{item.page_num}</span>
                  </button>
                );
              })
            )}
          </div>
        </div>
      ) : (
        <>
        {papers.length > 0 && <FilterBar papers={papers} filters={filters} onChange={setFilters} />}
        <div className="paper-list">
        {visible.length === 0 && papers.length > 0 ? (
          <div className="paper-list-empty"><p>没有符合条件的论文</p>
            <button className="pl-link" onClick={() => setFilters(emptyFilter)}>清空筛选</button></div>
        ) : papers.length === 0 ? (
          <div className="paper-list-empty">
            <FileText size={24} />
            <p>论文库为空</p>
            <span>点击「从 Zotero 导入」、加载示例论文，或拖入本地英文 PDF 文献。</span>
          </div>
        ) : (
          visible.map((paper) => {
            const isSelected = paper.id === selectedPaperId;
            const ratio =
              paper.total_sentences > 0
                ? Math.round((paper.translated_sentences / paper.total_sentences) * 100)
                : 0;
            const isConfirming = confirmDeleteId === paper.id;
            const originMeta = getOriginMeta(paper.source_origin);

            return (
              <div
                key={paper.id}
                className={`paper-card ${isSelected ? 'selected' : ''}`}
                onClick={() => {
                  onSelectPaper(paper.id);
                  onCloseMobileDrawer();
                }}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    if (e.target === e.currentTarget) { onSelectPaper(paper.id); onCloseMobileDrawer(); }
                  }
                }}
              >
                <div className="paper-card-top">
                  <h4 className="paper-card-title" title={paper.title}>
                    {paper.title}
                  </h4>
                  <button
                    type="button"
                    className={`paper-delete-btn ${isConfirming ? 'confirm' : ''}`}
                    onClick={(e) => handleDeleteClick(e, paper.id)}
                    title={isConfirming ? '再次点击确认删除' : '删除此论文'}
                    aria-label={`删除 ${paper.title}`}
                  >
                    {isConfirming ? <Check size={13} /> : <Trash2 size={13} />}
                  </button>
                </div>

                <div className="pl-paper-details">
                  <button className="pl-edit-paper" type="button" title="编辑标签、分组与阅读状态"
                    aria-label={`整理 ${paper.title}`} onKeyDown={e => e.stopPropagation()}
                    onClick={e => { e.stopPropagation(); onEditLibrary(paper); }}>
                    <Tags size={12}/><span className={`pl-status ${paper.reading_status}`}>{statusNames[paper.reading_status]}</span>
                    {paper.group_name && <b>{paper.group_name}</b>}
                    {!paper.tags.length && !paper.group_name && <span>整理</span>}
                  </button>
                  {paper.tags.slice(0, 2).map(tag => <button className="pl-paper-tag" key={tag} type="button"
                    title={`筛选「${tag}」`} onKeyDown={e => e.stopPropagation()}
                    onClick={e => { e.stopPropagation(); setFilters({ ...filters, tag }); }}>{tag}</button>)}
                  {paper.tags.length > 2 && <small>+{paper.tags.length-2}</small>}
                </div>
                <div className="paper-card-meta">
                  <span className={`origin-badge ${originMeta.cls}`}>{originMeta.label}</span>
                  <span>{paper.last_read_at ? `P.${paper.last_page_num} / ${paper.page_count}` : `${paper.page_count} 页`}</span>
                  <span>·</span>
                  <span>
                    已译 {paper.translated_sentences}/{paper.total_sentences}
                  </span>
                  {paper.revealed_sentences > 0 && (
                    <>
                      <span>·</span>
                      <span className="meta-revealed">刮开 {paper.revealed_sentences}</span>
                    </>
                  )}
                </div>

                <div className="progress-track" aria-label={`翻译进度 ${ratio}%`}>
                  <div
                    className={`progress-fill ${ratio === 100 ? 'complete' : ''}`}
                    style={{ width: `${ratio}%` }}
                  />
                </div>
              </div>
            );
          })
        )}
      </div>
        </>
      )}

      <div className="sidebar-footer">
        <button
          type="button"
          className="sidebar-tool-btn pl-tool-link pl-gsearch-sidebar-btn"
          title="跨全部论文与笔记检索 (Ctrl+Shift+F)"
          onClick={() => {
            onTools({ panel: 'search' });
            onCloseMobileDrawer();
          }}
        >
          <Search size={14} />
          <span>跨库检索</span>
          <kbd className="pl-gsearch-kbd">Ctrl+Shift+F</kbd>
        </button>
        <div className="sidebar-tool-row">
          <button type="button" className="sidebar-tool-btn pl-tool-link" onClick={() => onTools({ panel: 'vocabulary' })}>
            <NotebookTabs size={14}/>生词本</button>
          <button type="button" className="sidebar-tool-btn pl-tool-link" onClick={() => onTools({ panel: 'compare' })}>
            <Columns3 size={14}/>多篇对比</button>
        </div>
        <div className="sidebar-tool-row">
          <button type="button" className="sidebar-tool-btn" onClick={onOpenGlossary}>
            <BookMarked size={13} />
            术语词表
          </button>
          <button type="button" className="sidebar-tool-btn" onClick={onOpenApiSettings}>
            <Settings2 size={13} />
            API 设置
          </button>
        </div>

        {showLocalZotero && (
          <button type="button" className="sidebar-guide-btn" onClick={onOpenZoteroGuide}>
            <BookOpenCheck size={13} />
            Zotero 双击联动指南
          </button>
        )}

        <div
          className={`service-status ${health ? 'online' : 'offline'}`}
          title={
            health
              ? `PaperLens v${health.version}${
                  isServerMode
                    ? ' · 云端服务器模式'
                    : health.lan_mode
                      ? ' · 局域网(iPad)'
                      : ' · 仅本机'
                }${
                  llmStatus?.configured
                    ? ` · ${llmStatus.provider_label} (${llmStatus.default_model})`
                    : ''
                }`
              : '未检测到后端服务'
          }
        >
          {health ? <Wifi size={12} /> : <WifiOff size={12} />}
          <span className="service-status-text">
            {health
              ? llmStatus?.configured
                ? `${isServerMode ? '云端' : '本地'}在线 · 阿里云百炼已接通`
                : `${isServerMode ? '云端' : '本地'}服务在线 v${health.version}${!isServerMode && health.lan_mode ? ' · 局域网' : ''}`
              : '未检测到后端服务'}
          </span>
        </div>
      </div>
    </aside>
  );
};
