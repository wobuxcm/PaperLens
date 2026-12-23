import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  BookOpenText,
  Check,
  Copy,
  Download,
  FilePlus2,
  Loader2,
  MapPin,
  RefreshCw,
  Sparkles,
} from 'lucide-react';
import type {
  DigestSection,
  DigestSectionKey,
  PaperDigestResponse,
  PaperSummary,
} from '../types/paper';

export interface PaperDigestTabProps {
  paper: PaperSummary | null;
  digest: PaperDigestResponse | null;
  isLoading: boolean;
  isRefiningAi: boolean;
  error: string | null;
  hasApiAvailable: boolean;
  onRefreshLocal: () => void;
  onRefineWithAi: () => void;
  onJumpToAnchor: (pageNum: number, seqId?: string | null, blockId?: string | null) => void;
  onAppendDigestToNote: (digest: PaperDigestResponse) => void;
  onExportArchive: (mode: 'download' | 'copy') => void;
  isExportingArchive?: boolean;
}

interface SectionMeta {
  key: DigestSectionKey;
  fallbackTitle: string;
  noteTag: string;
  indexLabel: string;
}

const SECTION_META_BY_KEY: Record<DigestSectionKey, SectionMeta> = {
  problem: { key: 'problem', fallbackTitle: '痛点与背景', noteTag: '背景痛点', indexLabel: '01' },
  method: { key: 'method', fallbackTitle: '核心方法', noteTag: '方法公式', indexLabel: '02' },
  innovation: { key: 'innovation', fallbackTitle: '主要创新', noteTag: '创新点', indexLabel: '03' },
  metrics: { key: 'metrics', fallbackTitle: '关键指标与结果', noteTag: '实验结论', indexLabel: '04' },
  limitations: { key: 'limitations', fallbackTitle: '局限与展望', noteTag: '疑问', indexLabel: '05' },
};

const SECTION_ORDER: readonly DigestSectionKey[] = [
  'problem',
  'method',
  'innovation',
  'metrics',
  'limitations',
];

function readStat(stats: Record<string, number> | undefined, keys: readonly string[]): number | undefined {
  if (!stats) {
    return undefined;
  }
  for (const key of keys) {
    const value = stats[key];
    if (typeof value === 'number' && Number.isFinite(value)) {
      return value;
    }
  }
  return undefined;
}

export function formatDigestForNotesMarkdown(digest: PaperDigestResponse): string {
  const modeLabel =
    digest.mode === 'ai'
      ? `AI 精炼${digest.model ? ` · ${digest.model}` : ''}`
      : '本地 0 Token 提取';
  const lines: string[] = [`## 30 秒结构化速览（${modeLabel}）`];

  const oneLiner = digest.one_liner.trim();
  if (oneLiner) {
    lines.push(`- **[创新点]** 一句话速览：${oneLiner}`);
  }

  for (const section of digest.sections) {
    if (section.bullets.length === 0) {
      continue;
    }
    const meta = SECTION_META_BY_KEY[section.key];
    const headingTitle = section.title.trim() || meta.fallbackTitle;
    lines.push('', `### ${headingTitle}`);
    for (const bullet of section.bullets) {
      const cleanText = bullet.text.replace(/\s+/g, ' ').trim();
      if (!cleanText) {
        continue;
      }
      const pageSuffix =
        typeof bullet.page_num === 'number' && bullet.page_num >= 1
          ? ` · P.${bullet.page_num}`
          : '';
      const seqSuffix = bullet.seq_id ? ` \`${bullet.seq_id}\`` : '';
      lines.push(`- **[${meta.noteTag}${pageSuffix}]** ${cleanText}${seqSuffix}`);
      const cleanQuote = bullet.quote.replace(/\s+/g, ' ').trim();
      if (cleanQuote && cleanQuote !== cleanText) {
        lines.push(`  > ${cleanQuote}`);
      }
    }
  }

  return lines.join('\n');
}

export const PaperDigestTab: React.FC<PaperDigestTabProps> = ({
  paper,
  digest,
  isLoading,
  isRefiningAi,
  error,
  hasApiAvailable,
  onRefreshLocal,
  onRefineWithAi,
  onJumpToAnchor,
  onAppendDigestToNote,
  onExportArchive,
  isExportingArchive = false,
}) => {
  const [appendedRecently, setAppendedRecently] = useState(false);
  const [copiedRecently, setCopiedRecently] = useState(false);
  const appendTimerRef = useRef<number | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setAppendedRecently(false);
    setCopiedRecently(false);
  }, [paper?.id]);

  useEffect(() => {
    return () => {
      if (appendTimerRef.current !== null) {
        window.clearTimeout(appendTimerRef.current);
      }
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const orderedSections = useMemo<DigestSection[]>(() => {
    if (!digest) {
      return [];
    }
    const byKey = new Map<DigestSectionKey, DigestSection>();
    for (const section of digest.sections) {
      byKey.set(section.key, section);
    }
    const normalized: DigestSection[] = [];
    for (const key of SECTION_ORDER) {
      const existing = byKey.get(key);
      if (existing) {
        const meta = SECTION_META_BY_KEY[key];
        normalized.push({
          ...existing,
          title: existing.title.trim() || meta.fallbackTitle,
        });
      }
    }
    return normalized.length > 0 ? normalized : digest.sections;
  }, [digest]);

  const statItems = useMemo<string[]>(() => {
    if (!paper) {
      return [];
    }
    const stats = digest?.stats;
    const pages = readStat(stats, ['pages', 'page_count']) ?? paper.page_count;
    const figures = readStat(stats, ['figures', 'figures_count']);
    const equations = readStat(stats, ['equations', 'equations_count']);
    const symbols = readStat(stats, ['symbols', 'symbols_count']);

    const items: string[] = [];
    if (typeof pages === 'number' && pages > 0) {
      items.push(`${pages} 页`);
    }
    if (typeof figures === 'number') {
      items.push(`${figures} 图`);
    }
    if (typeof equations === 'number') {
      items.push(`${equations} 公式`);
    }
    if (typeof symbols === 'number') {
      items.push(`${symbols} 符号`);
    }
    return items;
  }, [digest?.stats, paper]);

  if (!paper) {
    return (
      <div className="digest-tab">
        <div className="digest-state-card">
          <BookOpenText size={20} />
          <p className="digest-state-title">请先选择一篇论文</p>
          <span className="digest-state-desc">
            打开任意 PDF 后，即可零 Token 自动提取 30 秒结构化速览与原文锚点。
          </span>
        </div>
      </div>
    );
  }

  if (isLoading && !digest) {
    return (
      <div className="digest-tab">
        <div className="digest-state-card" role="status" aria-live="polite">
          <Loader2 size={20} className="spin" />
          <p className="digest-state-title">正在提取 30 秒结构化速览…</p>
          <span className="digest-state-desc">
            纯本地 0 Token 分析正文痛点、方法、创新与关键指标，并绑定精确页码锚点。
          </span>
        </div>
      </div>
    );
  }

  if (error && !digest) {
    return (
      <div className="digest-tab">
        <div className="digest-state-card is-error" role="alert">
          <AlertCircle size={20} />
          <p className="digest-state-title">速览卡加载失败</p>
          <span className="digest-state-desc">{error}</span>
          <button
            type="button"
            className="digest-retry-btn"
            onClick={onRefreshLocal}
            disabled={isLoading}
          >
            <RefreshCw size={12} />
            重新提取本地速览
          </button>
        </div>
      </div>
    );
  }

  if (!digest) {
    return (
      <div className="digest-tab">
        <div className="digest-state-card">
          <BookOpenText size={20} />
          <p className="digest-state-title">尚未生成结构化速览卡</p>
          <span className="digest-state-desc">
            点击下方按钮立即在本地 0 Token 提取痛点、方法、创新、指标与局限，支持点击锚点回跳原文。
          </span>
          <button
            type="button"
            className="digest-retry-btn"
            onClick={onRefreshLocal}
            disabled={isLoading}
          >
            <RefreshCw size={12} />
            生成本地速览
          </button>
        </div>
      </div>
    );
  }

  const isAiMode = digest.mode === 'ai';
  const badgeText = isAiMode
    ? digest.cached
      ? 'AI 已缓存 · 0 Token 复用'
      : 'AI 结构化精炼'
    : '本地 0 Token 提取';
  const badgeTitle = [
    isAiMode && digest.model ? `模型：${digest.model}` : '纯本地启发式提取，不消耗 Token',
    digest.cached ? '命中 SQLite 缓存' : '本次新生成并已缓存',
    digest.updated_at ? `更新于 ${digest.updated_at.replace('T', ' ').slice(0, 19)}` : '',
  ]
    .filter(Boolean)
    .join(' · ');

  const busy = isLoading || isRefiningAi;

  const handleAppendClick = (): void => {
    onAppendDigestToNote(digest);
    setAppendedRecently(true);
    if (appendTimerRef.current !== null) {
      window.clearTimeout(appendTimerRef.current);
    }
    appendTimerRef.current = window.setTimeout(() => {
      setAppendedRecently(false);
    }, 1800);
  };

  const handleCopyArchiveClick = (): void => {
    onExportArchive('copy');
    setCopiedRecently(true);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => {
      setCopiedRecently(false);
    }, 1800);
  };

  return (
    <div className="digest-tab">
      <div className="digest-toolbar">
        <div className="digest-status-row">
          <span
            className={`digest-badge ${isAiMode ? 'is-ai' : 'is-local'}`}
            title={badgeTitle}
          >
            {isAiMode && <Sparkles size={10} />}
            {badgeText}
          </span>
          {statItems.length > 0 && (
            <span className="digest-stats-strip" aria-label="论文统计">
              {statItems.join(' · ')}
            </span>
          )}
        </div>

        <div className="digest-actions-row">
          <button
            type="button"
            className="digest-action-btn"
            onClick={onRefreshLocal}
            disabled={busy}
            title="忽略缓存，重新在本地 0 Token 提取结构化速览"
          >
            <RefreshCw size={12} className={isLoading ? 'spin' : undefined} />
            刷新本地
          </button>

          <button
            type="button"
            className="digest-action-btn is-ai"
            onClick={onRefineWithAi}
            disabled={!hasApiAvailable || busy}
            title={
              hasApiAvailable
                ? '仅在点击时调用已配置模型深度精炼速览，结果自动缓存复用'
                : '请先配置模型 API 或启用服务端默认模型后再使用 AI 精炼'
            }
          >
            {isRefiningAi ? (
              <Loader2 size={12} className="spin" />
            ) : (
              <Sparkles size={12} />
            )}
            {isRefiningAi ? '精炼中…' : 'AI 精炼'}
          </button>

          <button
            type="button"
            className="digest-action-btn"
            onClick={handleAppendClick}
            disabled={busy}
            title="将本速览卡格式化追加写入当前论文精读笔记"
          >
            {appendedRecently ? <Check size={12} /> : <FilePlus2 size={12} />}
            {appendedRecently ? '已写入' : '写入笔记'}
          </button>
        </div>
      </div>

      <div className={`digest-scroll ${busy ? 'is-busy' : ''}`}>
        {error && (
          <div className="digest-inline-error" role="alert">
            <AlertCircle size={13} />
            <span>{error}</span>
          </div>
        )}

        {digest.one_liner.trim() && (
          <section className="digest-oneliner" aria-label="一句话速览">
            <div className="digest-oneliner-kicker">TL;DR · 核心一句话</div>
            <p className="digest-oneliner-text">{digest.one_liner}</p>
          </section>
        )}

        <div className="digest-sections">
          {orderedSections.map((section) => {
            const meta = SECTION_META_BY_KEY[section.key];
            return (
              <section
                key={section.key}
                className={`digest-section digest-section-${section.key}`}
              >
                <header className="digest-section-title">
                  <span className="digest-section-index" aria-hidden="true">
                    {meta?.indexLabel ?? '·'}
                  </span>
                  <h4>{section.title}</h4>
                  {section.bullets.length > 0 && (
                    <span className="digest-section-count">{section.bullets.length}</span>
                  )}
                </header>

                {section.bullets.length === 0 ? (
                  <p className="digest-section-empty">正文中暂未匹配到显式条目。</p>
                ) : (
                  <ul className="digest-bullet-list">
                    {section.bullets.map((bullet, idx) => {
                      const pageNum =
                        typeof bullet.page_num === 'number' && bullet.page_num >= 1
                          ? bullet.page_num
                          : null;
                      const anchorLabel =
                        pageNum !== null
                          ? bullet.seq_id
                            ? `P.${pageNum} · ${bullet.seq_id}`
                            : `P.${pageNum}`
                          : null;
                      const anchorTooltip =
                        pageNum !== null
                          ? [
                              `点击跳转原文第 ${pageNum} 页${bullet.seq_id ? ` (${bullet.seq_id})` : ''}`,
                              bullet.quote.trim() ? `原文：${bullet.quote.trim()}` : '',
                            ]
                              .filter(Boolean)
                              .join('\n')
                          : undefined;

                      return (
                        <li
                          key={`${section.key}-${bullet.seq_id ?? idx}-${idx}`}
                          className="digest-bullet"
                        >
                          <span className="digest-bullet-text">{bullet.text}</span>
                          {pageNum !== null && anchorLabel && (
                            <button
                              type="button"
                              className="digest-anchor-btn"
                              onClick={() =>
                                onJumpToAnchor(pageNum, bullet.seq_id, bullet.block_id)
                              }
                              title={anchorTooltip}
                            >
                              <MapPin size={10} />
                              <span>{anchorLabel}</span>
                            </button>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>
            );
          })}
        </div>
      </div>

      <div className="digest-footer-actions">
        <button
          type="button"
          className="digest-export-btn is-primary"
          onClick={() => onExportArchive('download')}
          disabled={isExportingArchive}
          title="导出完整 Obsidian / Markdown 精读归档文件（0 Token）"
        >
          {isExportingArchive ? (
            <Loader2 size={12} className="spin" />
          ) : (
            <Download size={12} />
          )}
          导出精读归档 (.md)
        </button>
        <button
          type="button"
          className="digest-export-btn"
          onClick={handleCopyArchiveClick}
          disabled={isExportingArchive}
          title="复制完整 Obsidian Markdown 归档到剪贴板（0 Token）"
        >
          {copiedRecently ? <Check size={12} /> : <Copy size={12} />}
          {copiedRecently ? '已复制归档' : '复制 Obsidian 归档'}
        </button>
      </div>
    </div>
  );
};
