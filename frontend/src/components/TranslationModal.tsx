import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRightLeft,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ClipboardCheck,
  Copy,
  Crosshair,
  Download,
  Eye,
  EyeOff,
  FileCheck2,
  FileUp,
  FolderSync,
  Layers,
  Loader2,
  Pause,
  Radio,
  ShieldCheck,
  Sparkles,
  Trash2,
  Wand2,
  X,
  Zap,
} from 'lucide-react';
import {
  applySampleTranslation,
  exportTranslationPack,
  getExchangeStatus,
  importTranslation,
  importTranslationFile,
  mountTranslatedPdf,
  translateWithApi,
  unmountTranslatedPdf,
} from '../api/client';
import type {
  ApiSettings,
  ExchangeStatusResponse,
  ExportTranslationPackResponse,
  ImportTranslationResponse,
  PaperSummary,
  ServerLlmStatus,
  StreamingTranslateState,
  TranslateApiResponse,
} from '../types/paper';

type RelayTab = 'external_ai' | 'mount_pdf' | 'sample' | 'api';

function formatExchangeSummaryText(
  rawSummary: ExchangeStatusResponse['last_import_summary'] | undefined,
): string {
  if (!rawSummary) {
    return '';
  }
  if (typeof rawSummary === 'string') {
    return rawSummary;
  }
  const count = typeof rawSummary.updated_count === 'number' ? rawSummary.updated_count : undefined;
  const total = typeof rawSummary.total_sentences === 'number' ? rawSummary.total_sentences : undefined;
  const fname = typeof rawSummary.filename === 'string' ? rawSummary.filename : undefined;
  const isHeuristic = rawSummary.alignment_mode === 'heuristic';
  const lowConfidenceCount = Array.isArray(rawSummary.low_confidence_seq_ids)
    ? rawSummary.low_confidence_seq_ids.length
    : 0;
  const parts: string[] = [];
  if (fname) parts.push(fname);
  if (count !== undefined && total !== undefined) parts.push(`${count}/${total} 句`);
  if (isHeuristic) parts.push('智能对齐');
  if (lowConfidenceCount > 0) parts.push(`${lowConfidenceCount} 句待校对`);
  return parts.join(' · ') || '已自动导入';
}

interface TranslationModalProps {
  paper: PaperSummary;
  apiSettings: ApiSettings;
  llmStatus: ServerLlmStatus | null;
  selectedServerModel: string;
  currentPageNum?: number;
  streamingTranslate?: StreamingTranslateState | null;
  onSelectServerModel: (model: string) => void;
  onUpdateApiSettings: (next: ApiSettings) => void;
  onPaperUpdated: () => Promise<void>;
  onStreamTranslateApi?: (opts: {
    useServerDefault: boolean;
    onlyMissing: boolean;
    pageNums?: number[];
    skipNoise?: boolean;
    priorityPage?: number;
    maxSentences?: number | null;
  }) => Promise<TranslateApiResponse | null>;
  onStopStreamingTranslate?: () => void;
  onSwitchToPdfView: () => void;
  onClose: () => void;
  onNotify: (kind: 'success' | 'error' | 'info' | 'warning', title: string, detail?: string) => void;
}

export const TranslationModal: React.FC<TranslationModalProps> = ({
  paper,
  apiSettings,
  llmStatus,
  selectedServerModel,
  currentPageNum = 1,
  streamingTranslate = null,
  onSelectServerModel,
  onUpdateApiSettings,
  onPaperUpdated,
  onStreamTranslateApi,
  onStopStreamingTranslate,
  onSwitchToPdfView,
  onClose,
  onNotify,
}) => {
  const [activeTab, setActiveTab] = useState<RelayTab>(() =>
    llmStatus?.configured ? 'api' : 'external_ai',
  );

  // External AI tab state
  const [exportInfo, setExportInfo] = useState<ExportTranslationPackResponse | null>(null);
  const [isExporting, setIsExporting] = useState(false);
  const [copiedInstruction, setCopiedInstruction] = useState(false);
  const [pasteContent, setPasteContent] = useState('');
  const [isImporting, setIsImporting] = useState(false);
  const [isDragOverFile, setIsDragOverFile] = useState(false);
  const [importReport, setImportReport] = useState<ImportTranslationResponse | null>(null);
  const [exchangeStatus, setExchangeStatus] = useState<ExchangeStatusResponse | null>(null);
  const lastSeenAutoImportRef = useRef<string | null>(null);
  const importFileRef = useRef<HTMLInputElement | null>(null);

  // Sample tab state
  const [isApplyingSample, setIsApplyingSample] = useState(false);

  // API tab state
  const [showApiKey, setShowApiKey] = useState(false);
  const [onlyMissing, setOnlyMissing] = useState(true);
  const [skipNoise, setSkipNoise] = useState(true);
  const [streamFromCurrentPage, setStreamFromCurrentPage] = useState(true);
  const [translatingScope, setTranslatingScope] = useState<'none' | 'preview20' | 'all' | 'custom'>('none');
  const [apiFailedIds, setApiFailedIds] = useState<string[]>([]);
  const [showCustomApiOverride, setShowCustomApiOverride] = useState(false);

  // Mount Translated PDF tab state
  const [isMountingPdf, setIsMountingPdf] = useState(false);
  const [isUnmountingPdf, setIsUnmountingPdf] = useState(false);
  const [isDragOverPdf, setIsDragOverPdf] = useState(false);
  const mountPdfInputRef = useRef<HTMLInputElement | null>(null);

  const isStreamingThisPaper = Boolean(
    streamingTranslate?.active && streamingTranslate.paperId === paper.id,
  );
  const isApiTranslating = translatingScope !== 'none' || isStreamingThisPaper;
  const activePriorityPage = currentPageNum >= 1 ? currentPageNum : 1;
  const serverConfigured = Boolean(llmStatus?.configured);
  const serverModels =
    llmStatus?.available_models && llmStatus.available_models.length > 0
      ? llmStatus.available_models
      : llmStatus?.default_model
        ? [llmStatus.default_model]
        : [];
  const activeServerModel = selectedServerModel || llmStatus?.default_model || '';

  // Poll exchange-status every 3s while modal is open
  useEffect(() => {
    let active = true;

    const pollStatus = async (): Promise<void> => {
      try {
        const status = await getExchangeStatus(paper.id);
        if (!active) {
          return;
        }
        setExchangeStatus(status);

        if (
          status.last_auto_imported_at &&
          lastSeenAutoImportRef.current !== null &&
          status.last_auto_imported_at !== lastSeenAutoImportRef.current
        ) {
          lastSeenAutoImportRef.current = status.last_auto_imported_at;
          await onPaperUpdated();
          const summaryText = formatExchangeSummaryText(status.last_import_summary);
          onNotify(
            'success',
            '已自动监听并导入外部 AI 译文',
            summaryText
              ? `时间：${status.last_auto_imported_at} · ${summaryText}`
              : `时间：${status.last_auto_imported_at}`,
          );
        } else if (lastSeenAutoImportRef.current === null) {
          lastSeenAutoImportRef.current = status.last_auto_imported_at ?? '';
        }
      } catch {
        // Non-blocking background poll
      }
    };

    void pollStatus();
    const timer = window.setInterval(() => {
      void pollStatus();
    }, 3000);

    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [paper.id, onPaperUpdated, onNotify]);

  const resolvedInstruction =
    exportInfo?.ai_instruction ||
    exportInfo?.workbuddy_instruction ||
    (exportInfo
      ? `请使用任意外部 AI 工具（ChatGPT、DeepSeek、Claude、Kimi、WorkBuddy 等）翻译文件 ${exportInfo.file_path}，严格保留每行开头的 [S001] 编号，完成后将译文保存到 workspace_exchange/translated/ 目录或直接粘贴回 PaperLens。`
      : '');

  const handleExportPack = async (): Promise<void> => {
    setIsExporting(true);
    try {
      const result = await exportTranslationPack(paper.id);
      setExportInfo(result);
      onNotify(
        'success',
        '待翻译包已导出到中转目录',
        `共 ${result.sentence_count} 句 · ${result.filename}`,
      );
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : '导出失败';
      onNotify('error', '导出待翻译包失败', msg);
    } finally {
      setIsExporting(false);
    }
  };

  const handleCopyInstruction = async (): Promise<void> => {
    if (!resolvedInstruction) {
      return;
    }
    try {
      await navigator.clipboard.writeText(resolvedInstruction);
      setCopiedInstruction(true);
      window.setTimeout(() => setCopiedInstruction(false), 2200);
      onNotify('success', '已复制发给外部 AI 的提示词');
    } catch {
      onNotify('warning', '浏览器未授予剪贴板权限', '请手动复制下方提示词文本框内容。');
    }
  };

  const notifyImportResult = (
    result: ImportTranslationResponse,
    fileName?: string,
  ): void => {
    const lowConfidenceIds = result.low_confidence_seq_ids ?? [];
    const isHeuristic = result.alignment_mode === 'heuristic';
    const hasMissing = result.missing_seq_ids.length > 0;
    const hasLowConfidence = lowConfidenceIds.length > 0;
    const modePrefix = isHeuristic ? '智能段落/句子对齐 · ' : '';

    if (hasMissing && hasLowConfidence) {
      onNotify(
        'warning',
        fileName
          ? `文件「${fileName}」导入完成：${result.updated_count}/${result.total_sentences} 句`
          : `已导入 ${result.updated_count}/${result.total_sentences} 句`,
        `${modePrefix}缺失 ${result.missing_seq_ids.length} 句，另有 ${lowConfidenceIds.length} 句置信度偏低待校对。`,
      );
      return;
    }

    if (hasMissing) {
      onNotify(
        'warning',
        fileName
          ? `文件「${fileName}」导入完成：${result.updated_count}/${result.total_sentences} 句`
          : `已导入 ${result.updated_count}/${result.total_sentences} 句`,
        `${modePrefix}另有 ${result.missing_seq_ids.length} 句缺失，请查看下方提示编号。`,
      );
      return;
    }

    if (hasLowConfidence) {
      onNotify(
        'warning',
        fileName
          ? `文件「${fileName}」已通过智能对齐导入 ${result.updated_count} 句`
          : `已通过智能对齐导入 ${result.updated_count} 句`,
        `其中 ${lowConfidenceIds.length} 句置信度偏低，已在视图 B 标黄，点击下方编号可定位微调。`,
      );
      return;
    }

    if (isHeuristic) {
      onNotify(
        'success',
        fileName
          ? `文件「${fileName}」已智能对齐导入 ${result.updated_count} 句`
          : `全部 ${result.updated_count} 句译文已通过智能对齐导入`,
        '未检测到低置信度句，视图 A 与视图 B 已同步就绪。',
      );
      return;
    }

    onNotify(
      'success',
      fileName
        ? `文件「${fileName}」译文全部精确导入`
        : `全部 ${result.updated_count} 句译文已精确导入`,
    );
  };

  const handleLocateSentence = (seqId: string): void => {
    onClose();
    window.setTimeout(() => {
      const escapedId =
        typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
          ? CSS.escape(seqId)
          : seqId.replace(/["\\]/g, '\\$&');
      const target = document.querySelector<HTMLElement>(`[data-seq-id="${escapedId}"]`);
      if (!target || target.getClientRects().length === 0) {
        onNotify(
          'info',
          `请切至视图 B 查看标黄句子（${seqId}）`,
          '当前未处于「句句精读视图 B」，切至视图 B 后可直接点击琥珀色「低置信度 · 待校对」徽章微调。',
        );
        return;
      }
      target.scrollIntoView({ behavior: 'smooth', block: 'center' });
      target.classList.remove('is-locate-pulse');
      void target.offsetWidth;
      target.classList.add('is-locate-pulse');
      window.setTimeout(() => {
        target.classList.remove('is-locate-pulse');
      }, 2000);
    }, 80);
  };

  const handlePasteImport = async (): Promise<void> => {
    if (!pasteContent.trim()) {
      onNotify('warning', '请先粘贴中文译文（支持 [S001] 编号或无编号整段译文）');
      return;
    }
    setIsImporting(true);
    try {
      const result = await importTranslation(paper.id, pasteContent, 'external_ai');
      setImportReport(result);
      await onPaperUpdated();
      notifyImportResult(result);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : '导入失败';
      onNotify('error', '粘贴导入译文失败', msg);
    } finally {
      setIsImporting(false);
    }
  };

  const handleFileImport = async (file: File | undefined): Promise<void> => {
    if (!file) {
      return;
    }
    setIsImporting(true);
    try {
      const result = await importTranslationFile(paper.id, file);
      setImportReport(result);
      await onPaperUpdated();
      notifyImportResult(result, file.name);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : '文件导入失败';
      onNotify('error', '译文文件导入失败', msg);
    } finally {
      setIsImporting(false);
    }
  };

  const handleApplySample = async (): Promise<void> => {
    setIsApplyingSample(true);
    try {
      const result = await applySampleTranslation(paper.id);
      await onPaperUpdated();
      onNotify(
        'success',
        '示例中文译文已应用',
        `成功填充 ${result.updated_count}/${result.total_sentences} 句，视图 A 与视图 B 已同步就绪！`,
      );
      onClose();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : '应用示例译文失败';
      onNotify('error', '无法应用示例译文', msg);
    } finally {
      setIsApplyingSample(false);
    }
  };

  const handleServerApiTranslate = async (maxSentences: number | null): Promise<void> => {
    setTranslatingScope(maxSentences === 20 ? 'preview20' : 'all');
    setApiFailedIds([]);
    try {
      if (streamFromCurrentPage && onStreamTranslateApi) {
        const res = await onStreamTranslateApi({
          useServerDefault: true,
          onlyMissing,
          skipNoise,
          priorityPage: activePriorityPage,
          maxSentences,
        });
        if (res) {
          setApiFailedIds(res.failed_seq_ids);
        }
        return;
      }
      const res = await translateWithApi(paper.id, {
        use_server_default: true,
        model: activeServerModel || undefined,
        only_missing: onlyMissing,
        max_sentences: maxSentences,
        skip_noise: skipNoise,
        priority_page: streamFromCurrentPage ? activePriorityPage : undefined,
      });
      setApiFailedIds(res.failed_seq_ids);
      await onPaperUpdated();
      if (res.failed_seq_ids.length > 0) {
        onNotify(
          'warning',
          `百炼 API 翻译完成：本次更新 ${res.updated_count} 句`,
          `有 ${res.failed_seq_ids.length} 句翻译失败，可保持“仅翻译未译句子”重试。`,
        );
      } else {
        onNotify(
          'success',
          maxSentences ? `试翻完成：已更新 ${res.updated_count} 句` : `翻译完成：已更新 ${res.updated_count} 句`,
          `模型：${activeServerModel || llmStatus?.default_model || '默认模型'} · 视图 A 与视图 B 已同步就绪`,
        );
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : '调用后端默认大模型失败';
      onNotify('error', '直连阿里云百炼翻译失败', msg);
    } finally {
      setTranslatingScope('none');
    }
  };

  const handleCustomApiTranslate = async (): Promise<void> => {
    if (!apiSettings.baseUrl.trim() || !apiSettings.apiKey.trim() || !apiSettings.model.trim()) {
      onNotify('warning', '请完整填写自定义接口的 Base URL、Model 与 API Key');
      return;
    }
    setTranslatingScope('custom');
    setApiFailedIds([]);
    try {
      if (streamFromCurrentPage && onStreamTranslateApi) {
        const res = await onStreamTranslateApi({
          useServerDefault: false,
          onlyMissing,
          skipNoise,
          priorityPage: activePriorityPage,
        });
        if (res) {
          setApiFailedIds(res.failed_seq_ids);
        }
        return;
      }
      const res = await translateWithApi(paper.id, {
        use_server_default: false,
        base_url: apiSettings.baseUrl.trim(),
        api_key: apiSettings.apiKey.trim(),
        model: apiSettings.model.trim(),
        only_missing: onlyMissing,
        skip_noise: skipNoise,
        priority_page: streamFromCurrentPage ? activePriorityPage : undefined,
      });
      setApiFailedIds(res.failed_seq_ids);
      await onPaperUpdated();
      if (res.failed_seq_ids.length > 0) {
        onNotify(
          'warning',
          `API 翻译完成：${res.updated_count}/${res.total_sentences} 句`,
          `有 ${res.failed_seq_ids.length} 句翻译失败，可勾选“仅翻译缺失句”重试。`,
        );
      } else {
        onNotify('success', `自定义 API 翻译成功：共更新 ${res.updated_count} 句`);
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'API 翻译调用失败';
      onNotify('error', '直连大模型 API 翻译失败', msg);
    } finally {
      setTranslatingScope('none');
    }
  };

  const handleMountPdf = async (file: File | undefined): Promise<void> => {
    if (!file) {
      return;
    }
    if (!file.name.toLowerCase().endsWith('.pdf')) {
      onNotify('warning', '请上传 PDF 格式的成品中文译文文件');
      return;
    }
    setIsMountingPdf(true);
    try {
      await mountTranslatedPdf(paper.id, file);
      await onPaperUpdated();
      onNotify(
        'success',
        '成品中文 PDF 已挂载为视图 A 底层',
        `文件「${file.name}」已绑定，可在「原版 PDF 透视视图 A」中使用聚光灯或刮刮乐直接透视！`,
      );
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : '挂载中文 PDF 失败';
      onNotify('error', '挂载成品中文 PDF 失败', msg);
    } finally {
      setIsMountingPdf(false);
    }
  };

  const handleUnmountPdf = async (): Promise<void> => {
    setIsUnmountingPdf(true);
    try {
      await unmountTranslatedPdf(paper.id);
      await onPaperUpdated();
      onNotify('info', '已移除挂载的成品中文 PDF', '视图 A 将继续使用统一坐标译文叠加层。');
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : '移除挂载 PDF 失败';
      onNotify('error', '移除失败', msg);
    } finally {
      setIsUnmountingPdf(false);
    }
  };

  const formatAutoSummary = (): string =>
    formatExchangeSummaryText(exchangeStatus?.last_import_summary);

  const reportLowConfidenceIds = importReport?.low_confidence_seq_ids ?? [];
  const reportHasMissing = Boolean(importReport && importReport.missing_seq_ids.length > 0);
  const reportHasLowConfidence = reportLowConfidenceIds.length > 0;
  const reportHasAttention = reportHasMissing || reportHasLowConfidence;
  const reportAlignmentMode = importReport?.alignment_mode ?? 'indexed';

  const untranslatedCount = Math.max(0, paper.total_sentences - paper.translated_sentences);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-dialog translation-modal"
        role="dialog"
        aria-modal="true"
        aria-label="论文翻译与译文管理"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <div className="modal-title-group">
            <div className="modal-icon-badge teal">
              <ArrowRightLeft size={18} />
            </div>
            <div>
              <h2>翻译</h2>
              <p>
                当前论文：{paper.title}（已译 {paper.translated_sentences}/{paper.total_sentences}{' '}
                句 · 视图 A/B 共享同一份译文）
              </p>
            </div>
          </div>
          <button type="button" className="modal-close-btn" onClick={onClose} aria-label="关闭">
            <X size={18} />
          </button>
        </div>

        <div className="modal-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'api'}
            className={`modal-tab ${activeTab === 'api' ? 'active' : ''}`}
            onClick={() => setActiveTab('api')}
          >
            <Wand2 size={14} />
            API 翻译
            {serverConfigured && <span className="tab-dot-active" title="后端默认 API 已接通" />}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'external_ai'}
            className={`modal-tab ${activeTab === 'external_ai' ? 'active' : ''}`}
            onClick={() => setActiveTab('external_ai')}
          >
            <FolderSync size={14} />
            外部 AI 接力（0元）
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'mount_pdf'}
            className={`modal-tab ${activeTab === 'mount_pdf' ? 'active' : ''}`}
            onClick={() => setActiveTab('mount_pdf')}
          >
            <Layers size={14} />
            挂载成品中文 PDF
            {paper.translated_pdf_url && <span className="tab-dot-active" />}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'sample'}
            className={`modal-tab ${activeTab === 'sample' ? 'active' : ''}`}
            onClick={() => setActiveTab('sample')}
          >
            <Sparkles size={14} />
            一键示例译文
          </button>
        </div>

        <div className="modal-body">
          {activeTab === 'external_ai' && (
            <div className="relay-stack">
              <div className="watch-status-bar">
                <div className="watch-indicator">
                  <span className="pulse-dot" />
                  <Radio size={14} />
                  <strong>支持任意外部 AI 工具（ChatGPT、DeepSeek、Claude、Kimi、WorkBuddy 等）</strong>
                  <span>
                    将译文保存到 <code>workspace_exchange/translated/</code> 后自动监听入库，也可直接粘贴或拖入
                  </span>
                </div>
                {exchangeStatus?.last_auto_imported_at && (
                  <div className="watch-last-import">
                    <CheckCircle2 size={13} />
                    <span>
                      最近自动导入：{exchangeStatus.last_auto_imported_at}
                      {formatAutoSummary() ? ` (${formatAutoSummary()})` : ''}
                    </span>
                  </div>
                )}
              </div>

              <section className="relay-card">
                <div className="relay-card-head">
                  <span className="step-num">1</span>
                  <div>
                    <h3>导出待翻译包（附带当前专业术语表）</h3>
                    <p>生成带 [S001] 编号与术语提示词的通用 Markdown 文件到中转目录，不绑定任何工具</p>
                  </div>
                  <button
                    type="button"
                    className="btn-primary-sm"
                    onClick={() => void handleExportPack()}
                    disabled={isExporting}
                  >
                    <Download size={14} />
                    {isExporting ? '正在导出...' : '导出待翻译包到中转目录'}
                  </button>
                </div>

                {exportInfo && (
                  <div className="export-result-box">
                    <div className="export-path-row">
                      <span className="export-label">已导出路径</span>
                      <code className="export-path">{exportInfo.file_path}</code>
                    </div>
                    <div className="export-prompt-box">
                      <div className="export-prompt-head">
                        <span>发给任意外部 AI 的一键指令（共 {exportInfo.sentence_count} 句）</span>
                        <button
                          type="button"
                          className="btn-secondary-sm"
                          onClick={() => void handleCopyInstruction()}
                        >
                          {copiedInstruction ? <ClipboardCheck size={13} /> : <Copy size={13} />}
                          {copiedInstruction ? '已复制提示词' : '复制发给外部 AI 的提示词'}
                        </button>
                      </div>
                      <pre className="export-prompt-pre">{resolvedInstruction}</pre>
                    </div>
                  </div>
                )}
              </section>

              <section className="relay-card">
                <div className="relay-card-head">
                  <span className="step-num">2</span>
                  <div>
                    <h3>手动粘贴或拖入译文（支持 [S001] 编号或无编号纯中文自动对齐）</h3>
                    <p>
                      同时支持带 [S001] 编号译文与无编号整段纯中文自动对齐（忘记留编号也可直接粘贴或拖入
                      .md/.txt，系统将按段落/句子智能映射并标注待核对句）
                    </p>
                  </div>
                </div>

                <div className="import-split-grid">
                  <div className="paste-import-pane">
                    <textarea
                      className="relay-textarea"
                      rows={6}
                      value={pasteContent}
                      onChange={(e) => setPasteContent(e.target.value)}
                      placeholder={`在此粘贴外部 AI 返回的中文译文（Ctrl+V）：\n• 带编号（推荐，精确 1:1 对齐）：\n[S001] 本研究提出了一种面向复杂场景的高效建模方法。\n• 无编号整段纯中文（忘记留 [S001] 编号也可直接粘贴，系统自动按段落/句子智能对齐）`}
                    />
                    <div className="paste-actions">
                      <button
                        type="button"
                        className="btn-primary-sm"
                        disabled={isImporting || !pasteContent.trim()}
                        onClick={() => void handlePasteImport()}
                      >
                        {isImporting ? '正在对齐入库...' : '解析并导入粘贴译文'}
                      </button>
                    </div>
                  </div>

                  <div
                    className={`file-import-drop ${isDragOverFile ? 'drag-over' : ''}`}
                    onDragOver={(e) => {
                      e.preventDefault();
                      setIsDragOverFile(true);
                    }}
                    onDragLeave={() => setIsDragOverFile(false)}
                    onDrop={(e) => {
                      e.preventDefault();
                      setIsDragOverFile(false);
                      void handleFileImport(e.dataTransfer.files?.[0]);
                    }}
                    onClick={() => importFileRef.current?.click()}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        importFileRef.current?.click();
                      }
                    }}
                  >
                    <input
                      ref={importFileRef}
                      type="file"
                      accept=".md,.txt,text/markdown,text/plain"
                      className="hidden-file-input"
                      onChange={(e) => {
                        void handleFileImport(e.target.files?.[0]);
                        e.target.value = '';
                      }}
                    />
                    <FileUp size={24} />
                    <strong>拖入译文 .md / .txt 文件</strong>
                    <span>支持带 [S001] 编号或无编号纯中文译文</span>
                  </div>
                </div>

                {importReport && (
                  <div
                    className={`import-report-box ${reportHasAttention ? 'has-warnings' : 'clean'}`}
                  >
                    <div className="import-report-summary">
                      {reportHasAttention ? (
                        <AlertTriangle size={16} />
                      ) : (
                        <CheckCircle2 size={16} />
                      )}
                      <span>
                        已成功对齐 <strong>{importReport.updated_count}</strong> /{' '}
                        {importReport.total_sentences} 句
                      </span>
                      <span
                        className={`alignment-mode-badge ${reportAlignmentMode === 'heuristic' ? 'heuristic' : 'indexed'}`}
                      >
                        {reportAlignmentMode === 'heuristic' ? (
                          <>
                            <Sparkles size={12} />
                            智能段落/句子对齐
                          </>
                        ) : (
                          <>
                            <CheckCircle2 size={12} />
                            精确编号对齐
                          </>
                        )}
                      </span>
                    </div>

                    {reportHasLowConfidence && (
                      <div className="low-confidence-ids-wrap">
                        <div className="low-confidence-ids-head">
                          <span className="low-confidence-ids-title">
                            低置信度待人工微调（{reportLowConfidenceIds.length} 句）
                          </span>
                        </div>
                        <p className="low-confidence-ids-desc">
                          系统已自动启发式对齐，但以下句子句数/长度差异较大，已在视图 B 中标黄，点击编号可定位核对微调：
                        </p>
                        <div className="low-confidence-pill-list">
                          {reportLowConfidenceIds.map((id) => (
                            <button
                              key={id}
                              type="button"
                              className="low-confidence-id-pill"
                              onClick={() => handleLocateSentence(id)}
                              title={`关闭弹窗并定位到视图 B 中的 ${id} 核对微调`}
                            >
                              <span>{id}</span>
                              <Crosshair size={11} />
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    {reportHasMissing && (
                      <div className="missing-ids-wrap">
                        <span className="missing-label">
                          以下 {importReport.missing_seq_ids.length} 句未找到对应译文（可让外部 AI
                          补翻）：
                        </span>
                        <div className="missing-pill-list">
                          {importReport.missing_seq_ids.map((id) => (
                            <span key={id} className="missing-id-pill">
                              {id}
                            </span>
                          ))}
                        </div>
                      </div>
                    )}

                    {importReport.warnings.length > 0 && (
                      <ul className="import-warnings-list">
                        {importReport.warnings.map((w, idx) => (
                          <li key={idx}>{w}</li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </section>
            </div>
          )}

          {activeTab === 'api' && (
            <div className="relay-stack">
              {serverConfigured && llmStatus && (
                <section className="server-llm-card">
                  <div className="server-llm-head">
                    <div className="server-llm-title-row">
                      <span className="server-llm-badge">
                        <ShieldCheck size={14} />
                        已接入 {llmStatus.provider_label}
                      </span>
                      {llmStatus.key_masked && (
                        <code className="masked-key-pill">{llmStatus.key_masked}</code>
                      )}
                    </div>
                    <p className="server-llm-security-note">
                      密钥仅由本机后端安全读取，绝不进入浏览器或局域网
                    </p>
                  </div>

                  <div className="server-llm-controls">
                    <label className="form-field server-model-field">
                      <span>选择翻译模型</span>
                      <select
                        className="model-select"
                        value={activeServerModel}
                        onChange={(e) => onSelectServerModel(e.target.value)}
                        disabled={isApiTranslating}
                      >
                        {serverModels.map((modelName) => (
                          <option key={modelName} value={modelName}>
                            {modelName}
                            {modelName === llmStatus.default_model ? '（推荐 · 极速低价）' : ''}
                          </option>
                        ))}
                      </select>
                    </label>

                    <div className="server-llm-meta-pill">
                      <span>待翻句数</span>
                      <strong>
                        {untranslatedCount} / {paper.total_sentences} 句
                      </strong>
                    </div>
                  </div>

                  <div className="checkbox-stack">
                    <label className="checkbox-row">
                      <input
                        type="checkbox"
                        checked={onlyMissing}
                        onChange={(e) => setOnlyMissing(e.target.checked)}
                        disabled={isApiTranslating}
                      />
                      <span>仅翻译尚未有中文译文的句子（断点续翻，避免覆盖人工修订）</span>
                    </label>

                    <label className="checkbox-row">
                      <input
                        type="checkbox"
                        checked={skipNoise}
                        onChange={(e) => setSkipNoise(e.target.checked)}
                        disabled={isApiTranslating}
                      />
                      <span>跳过页眉/页脚与参考文献（省 20%–35% Token）</span>
                    </label>

                    {onStreamTranslateApi && (
                      <label className="checkbox-row">
                        <input
                          type="checkbox"
                          checked={streamFromCurrentPage}
                          onChange={(e) => setStreamFromCurrentPage(e.target.checked)}
                          disabled={isApiTranslating}
                        />
                        <span>
                          优先从当前页（P.{activePriorityPage}）开始，边翻边看（逐页实时入库）
                        </span>
                      </label>
                    )}
                  </div>

                  {isStreamingThisPaper && streamingTranslate && (
                    <div
                      className="stream-progress-box"
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '8px',
                        padding: '10px 12px',
                        borderRadius: '8px',
                        background: 'var(--bg-elevated)',
                        border: '1px solid var(--teal-border)',
                      }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: '10px',
                          flexWrap: 'wrap',
                        }}
                      >
                        <div
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '7px',
                            fontSize: '12.5px',
                            color: 'var(--ink-primary)',
                            fontWeight: 500,
                          }}
                        >
                          <Loader2 size={14} className="spin" style={{ color: 'var(--teal-primary)' }} />
                          <span>
                            正在翻译 P.{streamingTranslate.currentPage ?? activePriorityPage} · 已完成{' '}
                            {streamingTranslate.completed} / {streamingTranslate.total} 句
                            {streamingTranslate.skippedNoise > 0
                              ? ` · 已跳过 ${streamingTranslate.skippedNoise} 句噪音`
                              : ''}
                          </span>
                        </div>
                        {onStopStreamingTranslate && (
                          <button
                            type="button"
                            className="btn-secondary-sm"
                            onClick={onStopStreamingTranslate}
                          >
                            <Pause size={13} />
                            暂停翻译
                          </button>
                        )}
                      </div>
                      <div
                        style={{
                          height: '5px',
                          borderRadius: '999px',
                          background: 'var(--bg-muted)',
                          overflow: 'hidden',
                        }}
                      >
                        <div
                          style={{
                            height: '100%',
                            borderRadius: '999px',
                            background: 'var(--teal-primary)',
                            width: `${
                              streamingTranslate.total > 0
                                ? Math.min(
                                    100,
                                    Math.round(
                                      (streamingTranslate.completed / streamingTranslate.total) * 100,
                                    ),
                                  )
                                : 8
                            }%`,
                            transition: 'width 0.25s ease',
                          }}
                        />
                      </div>
                    </div>
                  )}

                  <div className="server-llm-action-row">
                    <button
                      type="button"
                      className="btn-preview-translate"
                      disabled={isApiTranslating}
                      onClick={() => void handleServerApiTranslate(20)}
                    >
                      {translatingScope === 'preview20' ? (
                        <Loader2 size={15} className="spin" />
                      ) : (
                        <Zap size={15} />
                      )}
                      {translatingScope === 'preview20'
                        ? '正在试翻前 20 句...'
                        : '先试翻前 20 句（约 3 秒体验）'}
                    </button>

                    <button
                      type="button"
                      className="btn-hero-primary"
                      disabled={isApiTranslating}
                      onClick={() => void handleServerApiTranslate(null)}
                    >
                      {translatingScope === 'all' || isStreamingThisPaper ? (
                        <Loader2 size={15} className="spin" />
                      ) : (
                        <Wand2 size={15} />
                      )}
                      {translatingScope === 'all' || isStreamingThisPaper
                        ? '正在逐页实时翻译（可关闭弹窗边看边翻）...'
                        : '一键翻译全部未译句子'}
                    </button>
                  </div>
                </section>
              )}

              {apiFailedIds.length > 0 && (
                <div className="import-report-box has-warnings">
                  <div className="import-report-summary">
                    <AlertTriangle size={15} />
                    <span>以下句子翻译失败（可保持“仅翻译未译句子”重试）：</span>
                  </div>
                  <div className="missing-pill-list">
                    {apiFailedIds.map((id) => (
                      <span key={id} className="missing-id-pill">
                        {id}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {serverConfigured ? (
                <div className="collapsible-override-wrap">
                  <button
                    type="button"
                    className="collapsible-override-toggle"
                    onClick={() => setShowCustomApiOverride((prev) => !prev)}
                  >
                    <span>或改用自定义外部 API</span>
                    {showCustomApiOverride ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
                  </button>

                  {showCustomApiOverride && (
                    <div className="api-tab-form custom-override-panel">
                      <p className="api-notice">
                        如需临时改用其他 OpenAI 兼容接口（DeepSeek、OpenAI、本地 Ollama 等），可在此覆盖。
                      </p>

                      <div className="form-grid">
                        <label className="form-field">
                          <span>接口 Base URL</span>
                          <input
                            type="url"
                            value={apiSettings.baseUrl}
                            onChange={(e) =>
                              onUpdateApiSettings({ ...apiSettings, baseUrl: e.target.value })
                            }
                            placeholder="https://api.deepseek.com/v1"
                          />
                        </label>

                        <label className="form-field">
                          <span>模型名称 (Model)</span>
                          <input
                            type="text"
                            value={apiSettings.model}
                            onChange={(e) =>
                              onUpdateApiSettings({ ...apiSettings, model: e.target.value })
                            }
                            placeholder="deepseek-chat"
                          />
                        </label>

                        <label className="form-field full-span">
                          <span>API Key</span>
                          <div className="password-input-wrap">
                            <input
                              type={showApiKey ? 'text' : 'password'}
                              value={apiSettings.apiKey}
                              onChange={(e) =>
                                onUpdateApiSettings({ ...apiSettings, apiKey: e.target.value })
                              }
                              placeholder="sk-..."
                              autoComplete="off"
                            />
                            <button
                              type="button"
                              className="eye-toggle-btn"
                              onClick={() => setShowApiKey((prev) => !prev)}
                              aria-label={showApiKey ? '隐藏 API Key' : '显示 API Key'}
                            >
                              {showApiKey ? <EyeOff size={15} /> : <Eye size={15} />}
                            </button>
                          </div>
                        </label>
                      </div>

                      <div className="checkbox-stack">
                        <label className="checkbox-row">
                          <input
                            type="checkbox"
                            checked={apiSettings.rememberInBrowser}
                            onChange={(e) =>
                              onUpdateApiSettings({
                                ...apiSettings,
                                rememberInBrowser: e.target.checked,
                              })
                            }
                          />
                          <span>记住接口地址和模型，密钥仅在本次窗口内使用</span>
                        </label>
                      </div>

                      <div className="api-form-footer">
                        <button
                          type="button"
                          className="btn-secondary-sm"
                          onClick={() => void handleCustomApiTranslate()}
                          disabled={isApiTranslating}
                        >
                          <Wand2 size={14} />
                          {translatingScope === 'custom'
                            ? '正在调用自定义 API...'
                            : '使用自定义 API 批量翻译'}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <div className="api-tab-form">
                  <p className="api-notice">
                    支持任何 OpenAI 兼容接口（阿里云百炼 DashScope、DeepSeek、OpenAI、本地 Ollama 等）。API
                    Key 仅在运行时发送给本地后端，默认不持久化。
                  </p>

                  <div className="form-grid">
                    <label className="form-field">
                      <span>接口 Base URL</span>
                      <input
                        type="url"
                        value={apiSettings.baseUrl}
                        onChange={(e) =>
                          onUpdateApiSettings({ ...apiSettings, baseUrl: e.target.value })
                        }
                        placeholder="https://api.deepseek.com/v1"
                      />
                    </label>

                    <label className="form-field">
                      <span>模型名称 (Model)</span>
                      <input
                        type="text"
                        value={apiSettings.model}
                        onChange={(e) =>
                          onUpdateApiSettings({ ...apiSettings, model: e.target.value })
                        }
                        placeholder="deepseek-chat"
                      />
                    </label>

                    <label className="form-field full-span">
                      <span>API Key</span>
                      <div className="password-input-wrap">
                        <input
                          type={showApiKey ? 'text' : 'password'}
                          value={apiSettings.apiKey}
                          onChange={(e) =>
                            onUpdateApiSettings({ ...apiSettings, apiKey: e.target.value })
                          }
                          placeholder="sk-..."
                          autoComplete="off"
                        />
                        <button
                          type="button"
                          className="eye-toggle-btn"
                          onClick={() => setShowApiKey((prev) => !prev)}
                          aria-label={showApiKey ? '隐藏 API Key' : '显示 API Key'}
                        >
                          {showApiKey ? <EyeOff size={15} /> : <Eye size={15} />}
                        </button>
                      </div>
                    </label>
                  </div>

                  <div className="checkbox-stack">
                    <label className="checkbox-row">
                      <input
                        type="checkbox"
                        checked={onlyMissing}
                        onChange={(e) => setOnlyMissing(e.target.checked)}
                        disabled={isApiTranslating}
                      />
                      <span>仅翻译尚未有中文译文的句子（避免覆盖人工修订）</span>
                    </label>

                    <label className="checkbox-row">
                      <input
                        type="checkbox"
                        checked={skipNoise}
                        onChange={(e) => setSkipNoise(e.target.checked)}
                        disabled={isApiTranslating}
                      />
                      <span>跳过页眉/页脚与参考文献（省 20%–35% Token）</span>
                    </label>

                    {onStreamTranslateApi && (
                      <label className="checkbox-row">
                        <input
                          type="checkbox"
                          checked={streamFromCurrentPage}
                          onChange={(e) => setStreamFromCurrentPage(e.target.checked)}
                          disabled={isApiTranslating}
                        />
                        <span>
                          优先从当前页（P.{activePriorityPage}）开始，边翻边看（逐页实时入库）
                        </span>
                      </label>
                    )}

                    <label className="checkbox-row">
                      <input
                        type="checkbox"
                        checked={apiSettings.rememberInBrowser}
                        onChange={(e) =>
                          onUpdateApiSettings({
                            ...apiSettings,
                            rememberInBrowser: e.target.checked,
                          })
                        }
                      />
                      <span>记住接口地址和模型，密钥仅在本次窗口内使用</span>
                    </label>
                  </div>

                  {isStreamingThisPaper && streamingTranslate && (
                    <div
                      className="stream-progress-box"
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '8px',
                        padding: '10px 12px',
                        borderRadius: '8px',
                        background: 'var(--bg-elevated)',
                        border: '1px solid var(--teal-border)',
                      }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: '10px',
                          flexWrap: 'wrap',
                        }}
                      >
                        <div
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '7px',
                            fontSize: '12.5px',
                            color: 'var(--ink-primary)',
                            fontWeight: 500,
                          }}
                        >
                          <Loader2 size={14} className="spin" style={{ color: 'var(--teal-primary)' }} />
                          <span>
                            正在翻译 P.{streamingTranslate.currentPage ?? activePriorityPage} · 已完成{' '}
                            {streamingTranslate.completed} / {streamingTranslate.total} 句
                            {streamingTranslate.skippedNoise > 0
                              ? ` · 已跳过 ${streamingTranslate.skippedNoise} 句噪音`
                              : ''}
                          </span>
                        </div>
                        {onStopStreamingTranslate && (
                          <button
                            type="button"
                            className="btn-secondary-sm"
                            onClick={onStopStreamingTranslate}
                          >
                            <Pause size={13} />
                            暂停翻译
                          </button>
                        )}
                      </div>
                      <div
                        style={{
                          height: '5px',
                          borderRadius: '999px',
                          background: 'var(--bg-muted)',
                          overflow: 'hidden',
                        }}
                      >
                        <div
                          style={{
                            height: '100%',
                            borderRadius: '999px',
                            background: 'var(--teal-primary)',
                            width: `${
                              streamingTranslate.total > 0
                                ? Math.min(
                                    100,
                                    Math.round(
                                      (streamingTranslate.completed / streamingTranslate.total) * 100,
                                    ),
                                  )
                                : 8
                            }%`,
                            transition: 'width 0.25s ease',
                          }}
                        />
                      </div>
                    </div>
                  )}

                  <div className="api-form-footer">
                    <button
                      type="button"
                      className="btn-hero-primary"
                      onClick={() => void handleCustomApiTranslate()}
                      disabled={isApiTranslating}
                    >
                      {translatingScope === 'custom' || isStreamingThisPaper ? (
                        <Loader2 size={15} className="spin" />
                      ) : (
                        <Wand2 size={15} />
                      )}
                      {translatingScope === 'custom' || isStreamingThisPaper
                        ? '正在逐页实时翻译...'
                        : '开始直连 API 批量翻译'}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {activeTab === 'mount_pdf' && (
            <div className="relay-stack">
              <div className="mount-pdf-info">
                <strong>挂载成品中文 PDF（视图 A 可选增强底图）</strong>
                <p>
                  如果你已用 BabelDOC、PDFMathTranslate、沉浸式翻译等工具生成了整篇保留排版的中文
                  PDF，可在此挂载作为「原版 PDF 透视视图 A」的底层。聚光灯与刮刮乐将直接透视这份成品中文
                  PDF，且不影响视图 B 的逐句译文与笔记。
                </p>
              </div>

              {paper.translated_pdf_url && (
                <div className="mounted-pdf-status">
                  <div className="mounted-pdf-meta">
                    <FileCheck2 size={20} className="mounted-icon" />
                    <div>
                      <strong>已挂载成品中文 PDF 底图</strong>
                      <span>路径：{paper.translated_pdf_url}</span>
                    </div>
                  </div>
                  <div className="mounted-pdf-actions">
                    <button
                      type="button"
                      className="btn-primary-sm"
                      onClick={() => {
                        onSwitchToPdfView();
                        onClose();
                      }}
                    >
                      切换到视图 A 体验
                    </button>
                    <button
                      type="button"
                      className="btn-danger-sm"
                      disabled={isUnmountingPdf}
                      onClick={() => void handleUnmountPdf()}
                    >
                      <Trash2 size={13} />
                      {isUnmountingPdf ? '移除中...' : '移除挂载'}
                    </button>
                  </div>
                </div>
              )}

              <div
                className={`file-import-drop mount-pdf-drop ${isDragOverPdf ? 'drag-over' : ''}`}
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDragOverPdf(true);
                }}
                onDragLeave={() => setIsDragOverPdf(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setIsDragOverPdf(false);
                  void handleMountPdf(e.dataTransfer.files?.[0]);
                }}
                onClick={() => mountPdfInputRef.current?.click()}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    mountPdfInputRef.current?.click();
                  }
                }}
              >
                <input
                  ref={mountPdfInputRef}
                  type="file"
                  accept=".pdf,application/pdf"
                  className="hidden-file-input"
                  onChange={(e) => {
                    void handleMountPdf(e.target.files?.[0]);
                    e.target.value = '';
                  }}
                />
                <FileUp size={28} />
                <strong>
                  {isMountingPdf
                    ? '正在上传并挂载成品中文 PDF...'
                    : paper.translated_pdf_url
                      ? '拖入或点击替换为新的成品中文 PDF'
                      : '拖入或点击上传成品中文 PDF'}
                </strong>
                <span>支持 BabelDOC / PDFMathTranslate / 沉浸式翻译导出的同页数中文 PDF</span>
              </div>
            </div>
          )}

          {activeTab === 'sample' && (
            <div className="sample-tab-card">
              <div className="sample-tab-badge">
                <Sparkles size={16} />
                即时体验高质量双语精读
              </div>
              <h3>一键应用内置示例中文译文</h3>
              <p>
                如果你加载的是内置示例论文（
                <em>Achromatic Dielectric Metalens for Broadband Near-Infrared Focusing</em>
                ），点击下方按钮即可直接载入人工校对级别的逐句中文译文，在「原版 PDF 透视视图 A」与「句句精读视图 B」同步体验全部三种模式。
              </p>
              <button
                type="button"
                className="btn-hero-primary"
                onClick={() => void handleApplySample()}
                disabled={isApplyingSample}
              >
                <Sparkles size={15} />
                {isApplyingSample ? '正在应用示例译文...' : '一键应用示例中文译文'}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
