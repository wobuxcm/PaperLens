import React from 'react';
import {
  Archive,
  ArrowLeftRight,
  BookOpen,
  BookOpenCheck,
  Check,
  ChevronDown,
  Columns2,
  FileSearch,
  Loader2,
  Maximize2,
  Minimize2,
  Moon,
  NotebookPen,
  MessageCircleQuestion,
  ScanLine,
  PanelLeft,
  Pin,
  Presentation,
  Search,
  Sigma,
  Sparkles,
  Sun,
  Tablet,
} from 'lucide-react';
import type { ActiveView, PaperSummary, ReadingTheme } from '../types/paper';

const THEME_OPTIONS: ReadonlyArray<{ value: ReadingTheme; label: string; desc: string }> = [
  { value: 'paper', label: '素纸', desc: '明亮学术白纸，高清晰度' },
  { value: 'warm', label: '暖纸', desc: '柔和护眼米黄，久读不累' },
  { value: 'dark', label: '暗夜', desc: '低眩光深色，夜间专注' },
];

const THEME_LABELS: Record<ReadingTheme, string> = {
  paper: '素纸',
  warm: '暖纸',
  dark: '暗夜',
};

export interface TopBarProps {
  paper: PaperSummary | null;
  activeView: ActiveView;
  sidebarOpen: boolean;
  notesOpen: boolean;
  onToggleSidebar: () => void;
  onToggleNotes: () => void;
  onAsk: () => void;
  onRecognize: () => void;
  onOpenSeminarBrief?: () => void;
  onOpenDigest?: () => void;
  onExportArchive?: () => void;
  isExportingArchive?: boolean;
  onJump: (page: number) => void;
  onViewChange: (view: ActiveView) => void;
  onOpenTranslationModal: () => void;
  onOpenIpadModal: () => void;
  currentPageNum?: number;
  searchOpen?: boolean;
  onToggleSearch?: () => void;
  pinnedCount?: number;
  pinnedDockOpen?: boolean;
  onTogglePinnedDock?: () => void;
  symbolsOpen?: boolean;
  onToggleSymbols?: () => void;
  zenMode?: boolean;
  onToggleZenMode?: () => void;
  onChromePointerEnter?: () => void;
  onChromePointerLeave?: () => void;
  readingTheme: ReadingTheme;
  darkPdfInvert: boolean;
  onChangeTheme: (theme: ReadingTheme) => void;
  onToggleDarkPdfInvert: () => void;
}

export const TopBar: React.FC<TopBarProps> = ({
  paper,
  activeView,
  sidebarOpen,
  notesOpen,
  onToggleSidebar,
  onToggleNotes,
  onAsk,
  onRecognize,
  onOpenSeminarBrief,
  onOpenDigest,
  onExportArchive,
  isExportingArchive = false,
  onJump,
  onViewChange,
  onOpenTranslationModal,
  onOpenIpadModal,
  currentPageNum,
  searchOpen = false,
  onToggleSearch,
  pinnedCount = 0,
  pinnedDockOpen = false,
  onTogglePinnedDock,
  symbolsOpen = false,
  onToggleSymbols,
  zenMode = false,
  onToggleZenMode,
  onChromePointerEnter,
  onChromePointerLeave,
  readingTheme,
  darkPdfInvert,
  onChangeTheme,
  onToggleDarkPdfInvert,
}) => {
  const [editingPage, setEditingPage] = React.useState(false);
  const [draftPage, setDraftPage] = React.useState('');
  const [studyMenuOpen, setStudyMenuOpen] = React.useState(false);
  const [themeMenuOpen, setThemeMenuOpen] = React.useState(false);
  const studyMenuRef = React.useRef<HTMLDivElement | null>(null);
  const themeMenuRef = React.useRef<HTMLDivElement | null>(null);

  React.useEffect(() => {
    if (!paper) {
      setStudyMenuOpen(false);
    }
  }, [paper]);

  React.useEffect(() => {
    if (!studyMenuOpen) {
      return;
    }
    const handlePointerDown = (e: PointerEvent): void => {
      const target = e.target;
      if (target instanceof Node && studyMenuRef.current?.contains(target)) {
        return;
      }
      setStudyMenuOpen(false);
    };
    const handleKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setStudyMenuOpen(false);
      }
    };
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [studyMenuOpen]);

  React.useEffect(() => {
    if (!themeMenuOpen) {
      return;
    }
    const handlePointerDown = (e: PointerEvent): void => {
      const target = e.target;
      if (target instanceof Node && themeMenuRef.current?.contains(target)) {
        return;
      }
      setThemeMenuOpen(false);
    };
    const handleKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setThemeMenuOpen(false);
      }
    };
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [themeMenuOpen]);

  const currentThemeLabel = THEME_LABELS[readingTheme];

  return (
    <header
      className="top-bar"
      onMouseEnter={onChromePointerEnter}
      onMouseLeave={onChromePointerLeave}
    >
      <div className="top-bar-row top-bar-primary">
        <div className="top-bar-left">
          <button
            type="button"
            className={`icon-toggle-btn ${sidebarOpen ? 'active' : ''}`}
            onClick={onToggleSidebar}
            title={sidebarOpen ? '收起论文库侧栏' : '展开论文库侧栏'}
            aria-label="切换论文库侧栏"
          >
            <PanelLeft size={16} />
          </button>

          <div className="brand-mark">
            <img src="/assets/app-icon.webp" alt="PaperLens" className="brand-icon" />
            <div className="brand-text">
              <span className="brand-name">PaperLens</span>
            </div>
          </div>

          {paper && (
            <div className="current-paper-crumb" title={paper.title}>
              <span className="crumb-divider">/</span>
              <span className="crumb-title">{paper.title}</span>
            </div>
          )}
        </div>

        {paper && currentPageNum && (editingPage ? (
          <form className="pl-page-go" onSubmit={e => {
            e.preventDefault();
            if (draftPage) onJump(Math.min(paper.page_count, Math.max(1, Number(draftPage))));
            setEditingPage(false);
          }}>
            <input autoFocus aria-label="跳转页码" type="number" min={1} max={paper.page_count}
              value={draftPage} onChange={e => setDraftPage(e.target.value)}
              onBlur={() => setEditingPage(false)} onFocus={e => e.currentTarget.select()}
              onKeyDown={e => {
                if (e.key === 'Escape') {
                  e.stopPropagation();
                  setEditingPage(false);
                }
              }}/>
          </form>
        ) : <button type="button" className="crumb-page-badge pl-page-go" aria-label="跳到指定页"
          title="点击输入页码回车跳转（快捷键 [ 上一页 / ] 下一页）" onClick={() => { setDraftPage(String(currentPageNum)); setEditingPage(true); }}>
          P.{currentPageNum} / {paper.page_count}
        </button>)}

        <div className="top-bar-right">
          {/* Active View Switcher: Original PDF <-> Bilingual */}
          <div className="view-switcher" role="tablist" aria-label="论文视图切换">
            <button
              type="button"
              role="tab"
              aria-selected={activeView === 'pdf'}
              className={`view-pill ${activeView === 'pdf' ? 'active' : ''}`}
              disabled={!paper}
              onClick={() => onViewChange('pdf')}
              title="原版 PDF 精读画布（高清原页、手写墨迹、高亮与速记）"
            >
              <FileSearch size={13} />
              <span>原版 PDF</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeView === 'bilingual'}
              className={`view-pill ${activeView === 'bilingual' ? 'active' : ''}`}
              disabled={!paper}
              onClick={() => onViewChange('bilingual')}
              title="左右双语对照阅读（原版 PDF 锚点同步译文 / 逐段逐句硬对齐 / 双 PDF 并排）"
            >
              <Columns2 size={13} />
              <span>双语对照</span>
            </button>
          </div>

          <span className="topbar-sep" aria-hidden="true" />

          {paper && (
            <div className="topbar-study-wrap" ref={studyMenuRef}>
              <button
                type="button"
                className={`icon-toggle-btn topbar-study-btn ${studyMenuOpen ? 'active' : ''}`}
                onClick={() => {
                  setThemeMenuOpen(false);
                  setStudyMenuOpen((prev) => !prev);
                }}
                aria-haspopup="menu"
                aria-expanded={studyMenuOpen}
                title="研读工具：30 秒速览卡 / 符号与缩写速查 / 问论文 / 高级解析 / 组会讲稿 / 导出精读归档"
              >
                <Sparkles size={14} />
                <span>研读</span>
                <ChevronDown size={12} className={`topbar-study-caret ${studyMenuOpen ? 'open' : ''}`} />
              </button>
              {studyMenuOpen && (
                <div className="topbar-study-menu" role="menu" aria-label="研读工具">
                  {onOpenDigest && (
                    <button
                      type="button"
                      role="menuitem"
                      className="topbar-study-item"
                      onClick={() => {
                        setStudyMenuOpen(false);
                        onOpenDigest();
                      }}
                    >
                      <BookOpenCheck size={14} />
                      <div className="topbar-study-item-copy">
                        <strong>30 秒速览卡</strong>
                        <span>痛点 / 方法 / 创新 / 指标 + 原文锚点</span>
                      </div>
                    </button>
                  )}
                  {onToggleSymbols && (
                    <button
                      type="button"
                      role="menuitem"
                      className={`topbar-study-item ${symbolsOpen ? 'active' : ''}`}
                      onClick={() => {
                        setStudyMenuOpen(false);
                        onToggleSymbols();
                      }}
                    >
                      <Sigma size={14} />
                      <div className="topbar-study-item-copy">
                        <strong>符号与缩写速查</strong>
                        <span>本文缩写与数学符号速查 (快捷键 G)</span>
                      </div>
                    </button>
                  )}
                  <button
                    type="button"
                    role="menuitem"
                    className="topbar-study-item"
                    onClick={() => {
                      setStudyMenuOpen(false);
                      onAsk();
                    }}
                  >
                    <MessageCircleQuestion size={14} />
                    <div className="topbar-study-item-copy">
                      <strong>问论文</strong>
                      <span>问答与符号首次定义检索</span>
                    </div>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="topbar-study-item"
                    onClick={() => {
                      setStudyMenuOpen(false);
                      onRecognize();
                    }}
                  >
                    <ScanLine size={14} />
                    <div className="topbar-study-item-copy">
                      <strong>高级解析</strong>
                      <span>按需识别扫描页、公式与表格</span>
                    </div>
                  </button>
                  {onOpenSeminarBrief && (
                    <button
                      type="button"
                      role="menuitem"
                      className="topbar-study-item"
                      onClick={() => {
                        setStudyMenuOpen(false);
                        onOpenSeminarBrief();
                      }}
                    >
                      <Presentation size={14} />
                      <div className="topbar-study-item-copy">
                        <strong>组会讲稿</strong>
                        <span>一键生成汇报大纲 / PPT 提纲</span>
                      </div>
                    </button>
                  )}
                  {onExportArchive && (
                    <button
                      type="button"
                      role="menuitem"
                      className="topbar-study-item"
                      disabled={isExportingArchive}
                      onClick={() => {
                        setStudyMenuOpen(false);
                        onExportArchive();
                      }}
                    >
                      {isExportingArchive ? (
                        <Loader2 size={14} className="spin" />
                      ) : (
                        <Archive size={14} />
                      )}
                      <div className="topbar-study-item-copy">
                        <strong>{isExportingArchive ? '正在打包归档…' : '导出精读归档'}</strong>
                        <span>一键导出 Obsidian Markdown (0 Token)</span>
                      </div>
                    </button>
                  )}
                </div>
              )}
            </div>
          )}

          <button
            type="button"
            className="topbar-relay-btn"
            disabled={!paper}
            onClick={onOpenTranslationModal}
            title="翻译论文（直连 API / 外部 AI 接力 / 挂载中文 PDF）"
          >
            <ArrowLeftRight size={13} />
            翻译
          </button>

          <button
            type="button"
            className="icon-toggle-btn ipad-btn"
            onClick={onOpenIpadModal}
            title="iPad 局域网扫码连入或导出离线单文件 HTML"
          >
            <Tablet size={15} />
            <span>iPad / 离线</span>
          </button>

          <span className="topbar-sep" aria-hidden="true" />

          <button
            type="button"
            className={`icon-toggle-btn topbar-search-btn ${searchOpen ? 'active' : ''}`}
            disabled={!paper || !onToggleSearch}
            onClick={() => onToggleSearch?.()}
            title="双语全文检索 (Ctrl+F)"
            aria-label="双语全文检索"
            aria-pressed={searchOpen}
          >
            <Search size={14} />
            <span className="topbar-btn-label">检索</span>
          </button>

          {onTogglePinnedDock && (
            <button
              type="button"
              className={`icon-toggle-btn topbar-pin-btn ${pinnedDockOpen ? 'active' : ''} ${
                pinnedCount > 0 ? 'has-pins' : ''
              }`}
              onClick={onTogglePinnedDock}
              title="已钉住对照的图表/公式"
              aria-label={`已钉住对照的图表与公式（${pinnedCount}）`}
              aria-pressed={pinnedDockOpen}
            >
              <Pin size={14} />
              <span className="topbar-btn-label">钉图</span>
              {pinnedCount > 0 && <span className="pin-count-badge">{pinnedCount}</span>}
            </button>
          )}

          <button
            type="button"
            className={`icon-toggle-btn notes-toggle ${notesOpen ? 'active' : ''}`}
            onClick={onToggleNotes}
            title={notesOpen ? '收起笔记面板 (快捷键 N)' : '展开 Markdown 笔记面板 (快捷键 N)'}
          >
            <NotebookPen size={15} />
            <span>笔记</span>
          </button>

          <span className="topbar-sep" aria-hidden="true" />

          <div className="topbar-theme-wrap" ref={themeMenuRef}>
            <button
              type="button"
              className={`icon-toggle-btn topbar-theme-btn ${themeMenuOpen ? 'active' : ''}`}
              onClick={() => {
                setStudyMenuOpen(false);
                setThemeMenuOpen((prev) => !prev);
              }}
              aria-haspopup="menu"
              aria-expanded={themeMenuOpen}
              aria-label={`外观主题：${currentThemeLabel}`}
              title="外观主题（素纸 / 暖纸 / 暗夜）"
            >
              {readingTheme === 'paper' ? (
                <Sun size={14} />
              ) : readingTheme === 'warm' ? (
                <BookOpen size={14} />
              ) : (
                <Moon size={14} />
              )}
              <span className="topbar-btn-label">{currentThemeLabel}</span>
            </button>
            {themeMenuOpen && (
              <div className="topbar-theme-menu" role="menu" aria-label="外观主题设置">
                <div className="topbar-theme-heading">阅读主题</div>
                {THEME_OPTIONS.map((opt) => {
                  const selected = readingTheme === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      role="menuitemradio"
                      aria-checked={selected}
                      className={`topbar-theme-item ${selected ? 'active' : ''}`}
                      onClick={() => {
                        const switchingIntoDark = opt.value === 'dark' && readingTheme !== 'dark';
                        onChangeTheme(opt.value);
                        if (!switchingIntoDark) {
                          setThemeMenuOpen(false);
                        }
                      }}
                    >
                      <span className={`theme-swatch theme-swatch-${opt.value}`} aria-hidden="true" />
                      <div className="topbar-theme-item-copy">
                        <strong>{opt.label}</strong>
                        <span>{opt.desc}</span>
                      </div>
                      {selected && <Check size={13} className="topbar-theme-check" aria-hidden="true" />}
                    </button>
                  );
                })}
                {readingTheme === 'dark' && (
                  <>
                    <div className="topbar-theme-divider" role="separator" />
                    <label className="topbar-theme-invert-row">
                      <div className="topbar-theme-invert-copy">
                        <strong>PDF 护眼反色</strong>
                        <span>关闭可查看彩图/光谱原色</span>
                      </div>
                      <input
                        type="checkbox"
                        className="topbar-theme-invert-checkbox"
                        checked={darkPdfInvert}
                        onChange={onToggleDarkPdfInvert}
                      />
                    </label>
                  </>
                )}
              </div>
            )}
          </div>

          {paper && onToggleZenMode && (
            <button
              type="button"
              className={`icon-toggle-btn topbar-zen-btn ${zenMode ? 'active' : ''}`}
              onClick={onToggleZenMode}
              title={zenMode ? '退出沉浸阅读模式 (快捷键 F 或 Esc)' : '进入沉浸阅读模式 (快捷键 F)'}
              aria-label={zenMode ? '退出沉浸阅读模式' : '进入沉浸阅读模式'}
              aria-pressed={zenMode}
            >
              {zenMode ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
              <span>{zenMode ? '退沉浸' : '沉浸'}</span>
            </button>
          )}
        </div>
      </div>
    </header>
  );
};
