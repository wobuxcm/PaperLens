import { useState } from 'react';
import {
  Check,
  Copy,
  Download,
  FileText,
  NotebookPen,
  Presentation,
  Sparkles,
} from 'lucide-react';
import {
  downloadText,
  errorText,
  generateSeminarBrief,
  type SeminarBriefResponse,
} from './api';
import type { PaperTools } from './ResearchTools';
import { Busy, Dialog, ErrorLine, ModelHint } from './Shared';

export interface SeminarBriefProps extends PaperTools {
  pinnedFigureLabels: string[];
  highlightCount: number;
  hasNotes: boolean;
  onAppendToNotes: (markdown: string) => void;
}

type ResultTab = 'preview' | 'markdown';

function sanitizeFileName(title: string): string {
  const cleaned = title
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60);
  return cleaned || 'paper';
}

export function SeminarBrief({
  paper,
  auth,
  onSettings,
  onClose,
  pinnedFigureLabels,
  highlightCount,
  hasNotes,
  onAppendToNotes,
}: SeminarBriefProps) {
  const [includeHighlights, setIncludeHighlights] = useState(true);
  const [includeNotes, setIncludeNotes] = useState(true);
  const [focusHint, setFocusHint] = useState('');
  const [result, setResult] = useState<SeminarBriefResponse | null>(null);
  const [markdownDraft, setMarkdownDraft] = useState('');
  const [activeTab, setActiveTab] = useState<ResultTab>('preview');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [copiedKey, setCopiedKey] = useState<'brief' | 'prompt' | null>(null);
  const [appended, setAppended] = useState(false);

  const run = async (useAi: boolean): Promise<void> => {
    if (useAi && !auth) {
      setError('当前未配置大模型 API，请先点击「API 设置」或使用「生成本地大纲（0元）」。');
      return;
    }
    setBusy(true);
    setError('');
    setAppended(false);
    try {
      const res = await generateSeminarBrief(paper.id, {
        use_ai: useAi,
        include_notes: includeNotes,
        include_highlights: includeHighlights,
        pinned_figure_labels: pinnedFigureLabels,
        focus_hint: focusHint.trim() || undefined,
        ...(useAi && auth ? auth : {}),
      });
      setResult(res);
      setMarkdownDraft(res.markdown);
      setActiveTab('preview');
    } catch (err: unknown) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const copyText = async (text: string, key: 'brief' | 'prompt'): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 2000);
    } catch {
      setError('复制失败，请切换到 Markdown 源码标签后手动复制。');
    }
  };

  const handleExport = (): void => {
    const body = markdownDraft.trim() || result?.markdown || '';
    if (!body) return;
    downloadText(`PaperLens-组会讲稿-${sanitizeFileName(paper.title)}.md`, body + '\n');
  };

  const handleAppend = (): void => {
    const body = markdownDraft.trim() || result?.markdown || '';
    if (!body) return;
    onAppendToNotes(body);
    setAppended(true);
  };

  return (
    <Dialog
      title="组会汇报讲稿 / PPT 大纲"
      description={paper.title}
      icon={<Presentation size={20} />}
      size="wide"
      onClose={onClose}
    >
      <div className="pl-body pl-seminar">
        <div className="pl-seminar-stats" aria-label="本次汇总素材统计">
          <span className={`pl-seminar-pill ${highlightCount > 0 ? 'has-data' : ''}`}>
            荧光高亮 {highlightCount} 条
          </span>
          <span className={`pl-seminar-pill ${hasNotes ? 'has-data' : ''}`}>
            {hasNotes ? '速记笔记已就绪' : '速记笔记为空'}
          </span>
          <span className={`pl-seminar-pill ${pinnedFigureLabels.length > 0 ? 'has-data' : ''}`}>
            已钉住关键图 {pinnedFigureLabels.length} 张
          </span>
        </div>

        <div className="pl-seminar-controls">
          <div className="pl-seminar-toggles">
            <label className="pl-seminar-check">
              <input
                type="checkbox"
                checked={includeHighlights}
                disabled={busy}
                onChange={(e) => setIncludeHighlights(e.target.checked)}
              />
              <span>纳入荧光高亮</span>
            </label>
            <label className="pl-seminar-check">
              <input
                type="checkbox"
                checked={includeNotes}
                disabled={busy}
                onChange={(e) => setIncludeNotes(e.target.checked)}
              />
              <span>纳入速记笔记</span>
            </label>
          </div>

          <label className="pl-field">
            <span>汇报侧重（可选）</span>
            <input
              data-initial-focus
              type="text"
              value={focusHint}
              disabled={busy}
              onChange={(e) => setFocusHint(e.target.value)}
              placeholder="例如：重点讲结构参数、仿真指标与局限"
            />
          </label>

          <div className="pl-actions">
            <div className="pl-inline">
              <button
                type="button"
                className={result ? 'pl-secondary' : 'pl-primary'}
                disabled={busy}
                onClick={() => void run(false)}
              >
                <FileText size={15} />
                生成本地大纲（0元）
              </button>
              <button
                type="button"
                className={auth ? 'pl-primary' : 'pl-secondary'}
                disabled={busy}
                onClick={() => void run(true)}
                title={auth ? '调用已配置大模型精炼为 5–10 分钟汇报讲稿' : '请先配置大模型 API'}
              >
                <Sparkles size={15} />
                AI 精炼组会讲稿
              </button>
            </div>
            {result && (
              <span className="pl-tip">
                {result.used_ai
                  ? `已由 ${result.model || '大模型'} 精炼`
                  : '本地结构化提取（未消耗 Token）'}
              </span>
            )}
          </div>
        </div>

        <ErrorLine message={error} />
        {busy && <Busy text="正在汇总论文结构、高亮与笔记，生成汇报大纲…" />}

        {result && (
          <div className="pl-seminar-result">
            <div className="pl-seminar-toolbar">
              <div className="pl-options" role="tablist" aria-label="讲稿视图切换">
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'preview'}
                  className={activeTab === 'preview' ? 'selected' : ''}
                  onClick={() => setActiveTab('preview')}
                >
                  大纲预览
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'markdown'}
                  className={activeTab === 'markdown' ? 'selected' : ''}
                  onClick={() => setActiveTab('markdown')}
                >
                  Markdown 源码
                </button>
              </div>

              <div className="pl-inline pl-seminar-export-actions">
                <button
                  type="button"
                  className="pl-secondary"
                  onClick={() => void copyText(markdownDraft, 'brief')}
                >
                  {copiedKey === 'brief' ? <Check size={14} /> : <Copy size={14} />}
                  {copiedKey === 'brief' ? '已复制讲稿' : '一键复制讲稿'}
                </button>
                {result.external_prompt && (
                  <button
                    type="button"
                    className="pl-secondary"
                    onClick={() => void copyText(result.external_prompt, 'prompt')}
                    title="复制给 ChatGPT / Claude / 豆包 等外部 AI 免费精炼"
                  >
                    {copiedKey === 'prompt' ? <Check size={14} /> : <Copy size={14} />}
                    {copiedKey === 'prompt' ? '已复制提示词' : '复制外部 AI 提示词（0元接力）'}
                  </button>
                )}
                <button type="button" className="pl-secondary" onClick={handleExport}>
                  <Download size={14} />
                  导出 .md
                </button>
                <button
                  type="button"
                  className="pl-primary"
                  onClick={handleAppend}
                  disabled={!markdownDraft.trim()}
                >
                  {appended ? <Check size={14} /> : <NotebookPen size={14} />}
                  {appended ? '已存入本篇笔记' : '追加存入本篇笔记'}
                </button>
              </div>
            </div>

            {result.figure_refs.length > 0 && (
              <div className="pl-seminar-figures">
                <small>推荐展示图表：</small>
                {result.figure_refs.map((ref) => (
                  <span key={ref} className="pl-seminar-fig-chip">{ref}</span>
                ))}
              </div>
            )}

            {activeTab === 'preview' ? (
              <div className="pl-seminar-cards">
                {result.sections.map((section, idx) => (
                  <section key={section.key || idx} className="pl-seminar-card">
                    <header className="pl-seminar-card-head">
                      <span className="pl-index">{String(idx + 1).padStart(2, '0')}</span>
                      <h3>{section.title}</h3>
                    </header>
                    <ul>
                      {section.bullets.map((bullet, bIdx) => (
                        <li key={bIdx}>{bullet}</li>
                      ))}
                    </ul>
                  </section>
                ))}
              </div>
            ) : (
              <label className="pl-field">
                <span>可直接手改编辑以下 Markdown（复制、导出与存入笔记均使用当前修改版）</span>
                <textarea
                  className="pl-seminar-textarea"
                  rows={16}
                  value={markdownDraft}
                  onChange={(e) => {
                    setMarkdownDraft(e.target.value);
                    setAppended(false);
                  }}
                />
              </label>
            )}
          </div>
        )}

        <ModelHint
          auth={auth}
          onSettings={onSettings}
          scope="论文摘要、结论、荧光高亮、速记笔记与已钉住图表标签"
        />
      </div>
    </Dialog>
  );
}
