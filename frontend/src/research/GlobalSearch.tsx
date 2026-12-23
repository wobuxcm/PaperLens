import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUpRight, FileText, Search, X } from 'lucide-react';
import { splitHighlightSegments } from '../utils/bilingualSearch';
import {
  errorText,
  searchLibrary,
  type GlobalSearchHit,
  type GlobalSearchHitSource,
  type GlobalSearchResponse,
  type GlobalSearchScope,
} from './api';
import type { ToolProps } from './ResearchTools';
import { Busy, Dialog, ErrorLine } from './Shared';

const SCOPE_OPTIONS: { id: GlobalSearchScope; label: string }[] = [
  { id: 'all', label: '全部' },
  { id: 'papers', label: '论文与译文' },
  { id: 'notes', label: '笔记' },
  { id: 'highlights', label: '荧光高亮' },
];

const SOURCE_LABELS: Record<GlobalSearchHitSource, string> = {
  title: '标题',
  sentence: '原文',
  translation: '译文',
  note: '笔记',
  highlight: '高亮',
};

const DEBOUNCE_MS = 220;
const SEARCH_LIMIT = 80;

interface PaperGroup {
  paperId: string;
  paperTitle: string;
  hits: GlobalSearchHit[];
}

function HighlightedText({ text, query }: { text: string; query: string }) {
  const segments = useMemo(() => splitHighlightSegments(text, query), [text, query]);
  return (
    <>
      {segments.map((seg, idx) =>
        seg.highlight ? (
          <mark key={idx} className="pl-gsearch-mark">
            {seg.text}
          </mark>
        ) : (
          <span key={idx}>{seg.text}</span>
        ),
      )}
    </>
  );
}

export function GlobalSearch({ jump, onJumpToGlobalHit, onClose }: ToolProps) {
  const [query, setQuery] = useState('');
  const [scope, setScope] = useState<GlobalSearchScope>('all');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<GlobalSearchResponse | null>(null);

  const reqSeqRef = useRef(0);
  const debounceTimerRef = useRef<number | null>(null);

  const executeSearch = useCallback(async (rawQuery: string, nextScope: GlobalSearchScope) => {
    const trimmed = rawQuery.trim();
    const seq = ++reqSeqRef.current;

    if (!trimmed) {
      setLoading(false);
      setError('');
      setResult(null);
      return;
    }

    setLoading(true);
    setError('');
    try {
      const res = await searchLibrary(trimmed, nextScope, SEARCH_LIMIT);
      if (seq !== reqSeqRef.current) {
        return;
      }
      setResult(res);
    } catch (err: unknown) {
      if (seq !== reqSeqRef.current) {
        return;
      }
      setError(errorText(err));
      setResult(null);
    } finally {
      if (seq === reqSeqRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }

    const trimmed = query.trim();
    if (!trimmed) {
      reqSeqRef.current += 1;
      setLoading(false);
      setError('');
      setResult(null);
      return;
    }

    debounceTimerRef.current = window.setTimeout(() => {
      debounceTimerRef.current = null;
      void executeSearch(trimmed, scope);
    }, DEBOUNCE_MS);

    return () => {
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
    };
  }, [query, scope, executeSearch]);

  const groups = useMemo<PaperGroup[]>(() => {
    if (!result || result.hits.length === 0) {
      return [];
    }
    const byId = new Map<string, PaperGroup>();
    const list: PaperGroup[] = [];
    for (const hit of result.hits) {
      let group = byId.get(hit.paper_id);
      if (!group) {
        group = {
          paperId: hit.paper_id,
          paperTitle: hit.paper_title,
          hits: [],
        };
        byId.set(hit.paper_id, group);
        list.push(group);
      }
      group.hits.push(hit);
    }
    return list;
  }, [result]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    void executeSearch(query, scope);
  };

  const handleHitClick = (hit: GlobalSearchHit) => {
    if (onJumpToGlobalHit) {
      onJumpToGlobalHit(hit);
      return;
    }
    jump(hit.paper_id, hit.page_num, hit.seq_id ?? undefined, hit.block_id ?? undefined);
  };

  const activeQuery = result?.query ?? query;
  const trimmedQuery = query.trim();

  return (
    <Dialog
      title="跨全库检索"
      icon={<Search size={20} />}
      size="gsearch"
      description="一次检索全部论文标题、英文原文、中文译文、速记笔记与荧光高亮，点击命中直达对应位置。"
      onClose={onClose}
    >
      <div className="pl-gsearch-top">
        <form className="pl-gsearch-form" onSubmit={handleSubmit}>
          <label className="pl-searchbox pl-gsearch-input-wrap">
            <Search size={16} aria-hidden="true" />
            <input
              data-initial-focus
              type="search"
              value={query}
              aria-label="跨全库检索关键词"
              placeholder="跨全部论文搜索英文原文、中文译文、速记笔记与荧光高亮（空格分隔多关键词）"
              onChange={(e) => setQuery(e.target.value)}
            />
            {query && (
              <button
                type="button"
                className="pl-icon pl-gsearch-clear"
                aria-label="清空检索词"
                onClick={() => setQuery('')}
              >
                <X size={14} />
              </button>
            )}
          </label>
          <button type="submit" className="pl-primary pl-gsearch-submit" disabled={!trimmedQuery}>
            检索
          </button>
        </form>

        <div className="pl-gsearch-meta-row">
          <div className="pl-options pl-gsearch-scopes" role="tablist" aria-label="检索范围">
            {SCOPE_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                role="tab"
                aria-selected={scope === opt.id}
                className={scope === opt.id ? 'selected' : ''}
                onClick={() => setScope(opt.id)}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {result && !loading && (
            <div className="pl-gsearch-stats" aria-live="polite">
              共命中 <b>{result.total}</b> 条 · 涉及 <b>{result.paper_count}</b> 篇论文
              {result.hits.length < result.total && (
                <span>（展示前 {result.hits.length} 条）</span>
              )}
            </div>
          )}
        </div>

        <ErrorLine message={error} />
      </div>

      <div className="pl-body pl-gsearch-results">
        {loading ? (
          <div className="pl-gsearch-state">
            <Busy text="正在检索全库论文、笔记与高亮…" />
          </div>
        ) : !trimmedQuery ? (
          <div className="pl-empty pl-gsearch-empty">
            <Search size={30} />
            <strong>输入关键词开始跨全库检索</strong>
            <p>支持中英文混合查询，多个关键词用空格分隔。例如：attention 消融、dataset limit。</p>
          </div>
        ) : error ? null : result && result.hits.length === 0 ? (
          <div className="pl-empty pl-gsearch-empty">
            <Search size={30} />
            <strong>未找到匹配「{result.query}」的内容</strong>
            <p>
              {scope !== 'all'
                ? '可以尝试切换到「全部」范围或缩短关键词。'
                : '可以尝试减少关键词或检查拼写。'}
            </p>
          </div>
        ) : (
          groups.map((group) => (
            <section className="pl-gsearch-group" key={group.paperId}>
              <header className="pl-gsearch-group-head">
                <FileText size={14} className="pl-gsearch-group-icon" aria-hidden="true" />
                <h3 className="pl-gsearch-group-title" title={group.paperTitle}>
                  {group.paperTitle}
                </h3>
                <span className="pl-gsearch-group-count">{group.hits.length} 条</span>
              </header>

              <div className="pl-gsearch-hit-list">
                {group.hits.map((hit, idx) => (
                  <button
                    key={`${hit.paper_id}-${hit.source}-${hit.page_num}-${hit.seq_id ?? ''}-${hit.highlight_id ?? ''}-${idx}`}
                    type="button"
                    className="pl-gsearch-hit"
                    onClick={() => handleHitClick(hit)}
                  >
                    <div className="pl-gsearch-hit-head">
                      <span className={`pl-gsearch-source is-${hit.source}`}>
                        {hit.highlight_color && (
                          <span
                            className={`pl-gsearch-hl-dot pl-hl-dot-${hit.highlight_color}`}
                            aria-hidden="true"
                          />
                        )}
                        {SOURCE_LABELS[hit.source]}
                      </span>
                      <span className="pl-gsearch-page">P.{hit.page_num}</span>
                      {hit.seq_id && <span className="pl-gsearch-seq">{hit.seq_id}</span>}
                      <ArrowUpRight size={13} className="pl-gsearch-jump-icon" aria-hidden="true" />
                    </div>
                    <p className="pl-gsearch-snippet">
                      <HighlightedText text={hit.snippet} query={activeQuery} />
                    </p>
                    {hit.secondary && (
                      <p className="pl-gsearch-secondary">{hit.secondary}</p>
                    )}
                  </button>
                ))}
              </div>
            </section>
          ))
        )}
      </div>

      <footer className="pl-foot pl-gsearch-foot">
        <small>
          快捷键 <kbd>Ctrl+Shift+F</kbd> 随时打开跨全库检索；<kbd>Ctrl+F</kbd> 仅搜当前篇。
        </small>
      </footer>
    </Dialog>
  );
}
