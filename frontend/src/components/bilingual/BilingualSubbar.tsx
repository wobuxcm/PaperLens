import React from 'react';
import {
  ArrowLeftRight,
  Columns2,
  Crop,
  FileText,
  Link2,
  Link2Off,
  Loader2,
  Rows3,
  Scan,
  Square,
  Wand2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type {
  BilingualGranularity,
  BilingualLayoutMode,
  BilingualPrefs,
  StreamingTranslateState,
} from '../../types/paper';
import { clampZhFontSize, MAX_ZH_FONT_SIZE, MIN_ZH_FONT_SIZE } from '../../utils/storage';

export interface BilingualSubbarProps {
  effectiveLayout: BilingualLayoutMode;
  hasMountedPdf: boolean;
  prefs: BilingualPrefs;
  updatePrefs: (patch: Partial<BilingualPrefs>) => void;
  isStreamingThisPaper: boolean;
  streamingTranslate: StreamingTranslateState | null;
  onStopStreamingTranslate?: () => void;
  currentVisiblePage: number;
  currentPageMissingCount: number;
  paperMissingCount: number;
  paperTranslatedForDisplay: number;
  paperTotalForDisplay: number;
  isTranslationBusy: boolean;
  hasApiAvailable: boolean;
  onTranslatePages: (pageNums: number[] | null) => Promise<void>;
  onOpenTranslationModal: () => void;
  zhFontSize: number;
  zoomPercent: number;
  fitWidth: boolean;
  onSetFitWidth: () => void;
  onAdjustZoom: (delta: number) => void;
  effectiveCropMargins: boolean;
  isCropActive: boolean;
  cropButtonTitle: string;
  onToggleCropMargins: () => void;
}

export const BilingualSubbar: React.FC<BilingualSubbarProps> = ({
  effectiveLayout,
  hasMountedPdf,
  prefs,
  updatePrefs,
  isStreamingThisPaper,
  streamingTranslate,
  onStopStreamingTranslate,
  currentVisiblePage,
  currentPageMissingCount,
  paperMissingCount,
  paperTranslatedForDisplay,
  paperTotalForDisplay,
  isTranslationBusy,
  hasApiAvailable,
  onTranslatePages,
  onOpenTranslationModal,
  zhFontSize,
  zoomPercent,
  fitWidth,
  onSetFitWidth,
  onAdjustZoom,
  effectiveCropMargins,
  isCropActive,
  cropButtonTitle,
  onToggleCropMargins,
}) => (
  <div className="pdf-subbar bi-subbar" data-no-canvas-pointer="true">
    <div className="pdf-subbar-left">
      <div className="bi-mode-pills bi-layout-switch" role="tablist" aria-label="双语对照布局">
        <button
          type="button"
          role="tab"
          aria-selected={effectiveLayout === 'pdf_split'}
          className={`bi-mode-pill ${effectiveLayout === 'pdf_split' ? 'active' : ''}`}
          onClick={() => updatePrefs({ layout: 'pdf_split' })}
          title="原版 PDF（保图保公式）与中文译文左右对照，锚点同步滚动 + 双向点击高亮"
        >
          <Columns2 size={12} />
          原版 PDF ⇄ 译文
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={effectiveLayout === 'row_aligned'}
          className={`bi-mode-pill ${effectiveLayout === 'row_aligned' ? 'active' : ''}`}
          onClick={() => updatePrefs({ layout: 'row_aligned' })}
          title="左右严格同一水平行硬对齐，绝不漂移"
        >
          <Rows3 size={12} />
          逐段·逐句硬对齐
        </button>
        {hasMountedPdf && (
          <button
            type="button"
            role="tab"
            aria-selected={effectiveLayout === 'dual_pdf'}
            className={`bi-mode-pill ${effectiveLayout === 'dual_pdf' ? 'active' : ''}`}
            onClick={() => updatePrefs({ layout: 'dual_pdf' })}
            title="原版英文 PDF 与已挂载的成品中文 PDF（如 pdf2zh/BabelDOC）左右同页并排"
          >
            <FileText size={12} />
            双 PDF 并排
          </button>
        )}
      </div>

      {effectiveLayout === 'row_aligned' && (
        <>
          <span className="bi-subbar-sep" aria-hidden="true" />
          <div className="bi-granularity-group" role="group" aria-label="硬对齐粒度">
            <button
              type="button"
              className={`mini-action-btn ${prefs.granularity === 'paragraph' ? 'accent active' : ''}`}
              onClick={() => updatePrefs({ granularity: 'paragraph' as BilingualGranularity })}
            >
              按段
            </button>
            <button
              type="button"
              className={`mini-action-btn ${prefs.granularity === 'sentence' ? 'accent active' : ''}`}
              onClick={() => updatePrefs({ granularity: 'sentence' as BilingualGranularity })}
            >
              按句
            </button>
          </div>
        </>
      )}

      <span className="bi-subbar-sep" aria-hidden="true" />

      <button
        type="button"
        className="mini-action-btn bi-swap-btn"
        onClick={() => updatePrefs({ swapSides: !prefs.swapSides })}
        title="一键互换左右语言栏位置"
      >
        <ArrowLeftRight size={12} />
        {prefs.swapSides ? '中左 · 英右' : '英左 · 中右'}
      </button>

      {effectiveLayout !== 'row_aligned' && (
        <button
          type="button"
          className={`mini-action-btn bi-sync-btn ${prefs.syncScroll ? 'accent active' : ''}`}
          aria-pressed={prefs.syncScroll}
          onClick={() => updatePrefs({ syncScroll: !prefs.syncScroll })}
          title="按段落锚点同步左右滚动（关闭后可自由独立翻阅）"
        >
          {prefs.syncScroll ? <Link2 size={12} /> : <Link2Off size={12} />}
          {prefs.syncScroll ? '同步滚动：开' : '同步滚动：关'}
        </button>
      )}

      <span className="bi-subbar-sep" aria-hidden="true" />

      {isStreamingThisPaper && streamingTranslate ? (
        <div
          className="bi-stream-status"
          role="status"
          aria-live="polite"
          title={
            streamingTranslate.skippedNoise > 0
              ? `实时流式翻译中 · 已自动跳过 ${streamingTranslate.skippedNoise} 条页眉/页脚/参考文献噪音`
              : '实时流式翻译中 · 已完成的页面会自动保存'
          }
        >
          <Loader2 size={12} className="spin bi-stream-spinner" />
          <span className="bi-stream-label">
            {streamingTranslate.total > 0
              ? `P.${streamingTranslate.currentPage ?? currentVisiblePage} · ${streamingTranslate.completed}/${streamingTranslate.total} 句`
              : `P.${streamingTranslate.currentPage ?? currentVisiblePage} · 翻译中...`}
          </span>
          {onStopStreamingTranslate && (
            <button
              type="button"
              className="bi-stream-stop-btn"
              onClick={onStopStreamingTranslate}
              title="暂停翻译（已完成的译文会自动保存）"
            >
              <Square size={9} />
              暂停
            </button>
          )}
        </div>
      ) : (
        <>
          {currentPageMissingCount > 0 ? (
            <button
              type="button"
              className="mini-action-btn ai-digest-btn"
              disabled={isTranslationBusy}
              onClick={() => {
                if (hasApiAvailable) {
                  void onTranslatePages([currentVisiblePage]);
                } else {
                  onOpenTranslationModal();
                }
              }}
              title={
                hasApiAvailable
                  ? `使用已配置大模型即时翻译第 ${currentVisiblePage} 页（仅 ${currentPageMissingCount} 句）`
                  : '前往翻译面板配置 API 或外部 AI 接力'
              }
            >
              {isTranslationBusy ? <Loader2 size={12} className="spin" /> : <Wand2 size={12} />}
              {isTranslationBusy
                ? `正在翻译 P.${currentVisiblePage}...`
                : `翻译本页 (P.${currentVisiblePage})`}
            </button>
          ) : (
            <span
              className="bi-page-status-chip is-ready"
              title={`第 ${currentVisiblePage} 页译文已就绪`}
            >
              <span className="bi-status-dot" aria-hidden="true" />
              P.{currentVisiblePage} 译文已就绪
            </span>
          )}

          {paperMissingCount > 0 && hasApiAvailable && (
            <button
              type="button"
              className="mini-action-btn"
              disabled={isTranslationBusy}
              onClick={() => void onTranslatePages(null)}
              title={`翻译全篇剩余 ${paperMissingCount} 句`}
            >
              翻译全文 ({paperMissingCount}句)
            </button>
          )}
        </>
      )}
    </div>

    <div className="pdf-subbar-right">
      <span className="pdf-page-counter">
        已译 {paperTranslatedForDisplay}/{paperTotalForDisplay} 句
      </span>
      {effectiveLayout !== 'dual_pdf' && (
        <>
          <span className="bi-subbar-sep" aria-hidden="true" />
          <div
            className="bi-font-group"
            role="group"
            aria-label="调节中文译文字号"
            title="调节中文译文字号"
          >
            <button
              type="button"
              className="bi-font-btn"
              disabled={zhFontSize <= MIN_ZH_FONT_SIZE}
              onClick={() => updatePrefs({ zhFontSize: clampZhFontSize(zhFontSize - 1) })}
              title="缩小中文译文字号"
              aria-label="缩小中文译文字号"
            >
              A-
            </button>
            <span
              className="bi-font-size-val"
              aria-live="polite"
              title={`当前中文译文字号 ${zhFontSize}px`}
            >
              {zhFontSize}
            </span>
            <button
              type="button"
              className="bi-font-btn"
              disabled={zhFontSize >= MAX_ZH_FONT_SIZE}
              onClick={() => updatePrefs({ zhFontSize: clampZhFontSize(zhFontSize + 1) })}
              title="增大中文译文字号"
              aria-label="增大中文译文字号"
            >
              A+
            </button>
          </div>
        </>
      )}
      {effectiveLayout !== 'row_aligned' && (
        <>
          <span className="bi-subbar-sep" aria-hidden="true" />
          <div className="pdf-zoom-group">
            <button
              type="button"
              className="mini-action-btn"
              onClick={() => onAdjustZoom(-0.12)}
              disabled={zoomPercent <= 50}
              title="缩小 PDF"
              aria-label="缩小 PDF"
            >
              <ZoomOut size={13} />
            </button>
            <span className="pdf-zoom-value">{zoomPercent}%</span>
            <button
              type="button"
              className="mini-action-btn"
              onClick={() => onAdjustZoom(0.12)}
              disabled={zoomPercent >= 280}
              title="放大 PDF"
              aria-label="放大 PDF"
            >
              <ZoomIn size={13} />
            </button>
            <button
              type="button"
              className={`mini-action-btn ${fitWidth ? 'accent active' : ''}`}
              onClick={onSetFitWidth}
              title="自适应分屏宽度"
            >
              <Scan size={12} />
              适应
            </button>
            <button
              type="button"
              className={`mini-action-btn bi-crop-btn ${effectiveCropMargins ? 'accent active' : ''}`}
              aria-pressed={effectiveCropMargins}
              data-crop-active={isCropActive ? 'true' : 'false'}
              onClick={onToggleCropMargins}
              title={cropButtonTitle}
            >
              <Crop size={12} />
              去白边
            </button>
          </div>
        </>
      )}
    </div>
  </div>
);
