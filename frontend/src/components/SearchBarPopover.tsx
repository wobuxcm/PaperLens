import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, Search, X } from 'lucide-react';
import type { BlockItem, SentenceItem } from '../types/paper';
import {
  searchBilingualSentences,
  searchableEntries,
  splitHighlightSegments,
  type BilingualSearchMatch,
  type BilingualSearchScope,
} from '../utils/bilingualSearch';

export interface SearchBarPopoverProps {
  isOpen: boolean;
  sentences: SentenceItem[];
  blocks: BlockItem[];
  onClose: () => void;
  onJumpToMatch: (match: { pageNum: number; seqId: string; blockId: string }) => void;
}

const WINDOW_SIZE = 70;
const DEBOUNCE_MS = 100;

const SCOPE_OPTIONS: ReadonlyArray<{ value: BilingualSearchScope; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'en', label: '仅英文' },
  { value: 'zh', label: '仅中文' },
];

function getMatchedInMeta(matchedIn: BilingualSearchMatch['matchedIn']): {
  label: string;
  cls: string;
} {
  switch (matchedIn) {
    case 'en':
      return { label: '英', cls: 'lang-en' };
    case 'zh':
      return { label: '中', cls: 'lang-zh' };
    default:
      return { label: '双语', cls: 'lang-both' };
  }
}

export const SearchBarPopover: React.FC<SearchBarPopoverProps> = ({
  isOpen,
  sentences,
  blocks,
  onClose,
  onJumpToMatch,
}) => {
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [scope, setScope] = useState<BilingualSearchScope>('all');
  const [activeIndex, setActiveIndex] = useState(0);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const lastJumpedKeyRef = useRef<string | null>(null);

  useEffect(() => {
    setActiveIndex(0);
    lastJumpedKeyRef.current = null;
  }, [sentences]);

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    const timer = window.setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [isOpen]);

  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      setDebouncedQuery('');
      setActiveIndex(0);
      lastJumpedKeyRef.current = null;
      return;
    }
    const timer = window.setTimeout(() => {
      setDebouncedQuery(query);
      setActiveIndex(0);
      lastJumpedKeyRef.current = null;
    }, DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [query]);

  const entries = useMemo(() => isOpen ? searchableEntries(sentences, blocks) : [], [sentences, blocks, isOpen]);
  const matches = useMemo(() => {
    if (!isOpen || !debouncedQuery.trim()) {
      return [];
    }
    return searchBilingualSentences(entries, debouncedQuery, Infinity, scope);
  }, [isOpen, entries, debouncedQuery, scope]);

  const safeActiveIndex = matches.length > 0 ? Math.min(activeIndex, matches.length - 1) : 0;
  const offset = Math.floor(safeActiveIndex / WINDOW_SIZE) * WINDOW_SIZE;

  useEffect(() => {
    if (!isOpen || matches.length === 0) {
      return;
    }
    const activeEl = itemRefs.current[safeActiveIndex];
    activeEl?.scrollIntoView({ block: 'nearest' });
  }, [isOpen, safeActiveIndex, matches.length]);

  if (!isOpen) {
    return null;
  }

  const trimmedInput = query.trim();
  const effectiveQuery = debouncedQuery.trim();
  const currentSearchKey = `${scope}\u0000${effectiveQuery}`;

  const jumpTo = (list: BilingualSearchMatch[], index: number, searchKey: string): void => {
    const target = list[index];
    if (!target) {
      return;
    }
    setActiveIndex(index);
    lastJumpedKeyRef.current = searchKey;
    onJumpToMatch({
      pageNum: target.pageNum,
      seqId: target.seqId,
      blockId: target.blockId,
    });
  };

  const handleNavigate = (direction: 1 | -1): void => {
    if (!trimmedInput) {
      return;
    }
    // Run immediately if user presses Enter before debounce settles.
    const isPendingDebounce = debouncedQuery !== query;
    const targetList = isPendingDebounce
      ? searchBilingualSentences(entries, query, Infinity, scope)
      : matches;
    const searchKey = isPendingDebounce ? `${scope}\u0000${trimmedInput}` : currentSearchKey;

    if (isPendingDebounce) {
      setDebouncedQuery(query);
    }
    if (targetList.length === 0) {
      return;
    }

    if (lastJumpedKeyRef.current !== searchKey) {
      const startIndex = direction === 1 ? 0 : targetList.length - 1;
      jumpTo(targetList, startIndex, searchKey);
      return;
    }

    const baseIndex = Math.min(activeIndex, targetList.length - 1);
    const nextIndex = (baseIndex + direction + targetList.length) % targetList.length;
    jumpTo(targetList, nextIndex, searchKey);
  };

  const handleScopeChange = (nextScope: BilingualSearchScope): void => {
    if (nextScope === scope) {
      return;
    }
    setScope(nextScope);
    setActiveIndex(0);
    lastJumpedKeyRef.current = null;
  };

  const handleClearQuery = (): void => {
    setQuery('');
    setDebouncedQuery('');
    setActiveIndex(0);
    lastJumpedKeyRef.current = null;
    inputRef.current?.focus();
  };

  const handleContainerKeyDown = (e: React.KeyboardEvent<HTMLDivElement>): void => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose();
    }
  };

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>): void => {
    if (e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      handleNavigate(e.shiftKey ? -1 : 1);
    }
  };

  const countText =
    trimmedInput.length === 0
      ? ''
      : matches.length === 0
        ? debouncedQuery !== query
          ? '检索中'
          : '0 / 0'
        : `${safeActiveIndex + 1} / ${matches.length}`;

  return (
    <div
      className="search-popover"
      role="dialog"
      aria-label="双语全文检索"
      data-no-canvas-pointer="true"
      onKeyDown={handleContainerKeyDown}
    >
      <div className="search-popover-head">
        <div className="search-input-wrap">
          <Search size={14} className="search-input-icon" aria-hidden="true" />
          <input
            ref={inputRef}
            type="text"
            className="search-input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleInputKeyDown}
            placeholder="检索英文或中文关键词（支持多词空格）"
            aria-label="双语全文检索关键词"
          />
          {query && (
            <button
              type="button"
              className="search-clear-btn"
              onClick={handleClearQuery}
              title="清空关键词"
              aria-label="清空检索关键词"
            >
              <X size={13} />
            </button>
          )}
        </div>

        <div className="search-nav-group">
          {countText && <span className="search-count-label">{countText}</span>}
          <button
            type="button"
            className="search-icon-btn"
            onClick={() => handleNavigate(-1)}
            disabled={matches.length === 0 && !trimmedInput}
            title="上一处 (Shift+Enter)"
            aria-label="上一处匹配"
          >
            <ChevronUp size={15} />
          </button>
          <button
            type="button"
            className="search-icon-btn"
            onClick={() => handleNavigate(1)}
            disabled={matches.length === 0 && !trimmedInput}
            title="下一处 (Enter)"
            aria-label="下一处匹配"
          >
            <ChevronDown size={15} />
          </button>
          <button
            type="button"
            className="search-icon-btn close"
            onClick={onClose}
            title="关闭检索 (Esc)"
            aria-label="关闭检索浮条"
          >
            <X size={15} />
          </button>
        </div>
      </div>

      <div className="search-scope-row">
        <div className="search-scope-group" role="group" aria-label="检索语言范围">
          {SCOPE_OPTIONS.map((option) => (
            <button
              key={option.value}
              type="button"
              className={`search-scope-chip ${scope === option.value ? 'active' : ''}`}
              aria-pressed={scope === option.value}
              onClick={() => handleScopeChange(option.value)}
            >
              {option.label}
            </button>
          ))}
        </div>
        <span className="search-shortcut-hint">Enter / Shift+Enter</span>
      </div>

      {trimmedInput && (
        <div className="search-results-list" role="listbox" aria-label="检索结果">
          {debouncedQuery !== query && matches.length === 0 ? (
            <div className="search-empty">正在检索双语句库...</div>
          ) : matches.length === 0 ? (
            <div className="search-empty">
              未找到匹配「{effectiveQuery}」的句子
              {scope !== 'all' && '，可切换回「全部」扩大范围'}
            </div>
          ) : (
            matches.slice(offset, offset + WINDOW_SIZE).map((match, index) => {
              const idx = offset + index;
              const isActive = idx === safeActiveIndex;
              const langMeta = getMatchedInMeta(match.matchedIn);
              const segments = splitHighlightSegments(match.snippet, effectiveQuery);

              return (
                <button
                  key={`${match.seqId}-${idx}`}
                  ref={(el) => {
                    itemRefs.current[idx] = el;
                  }}
                  type="button"
                  role="option"
                  aria-selected={isActive}
                  className={`search-result-item ${isActive ? 'active' : ''}`}
                  onClick={() => jumpTo(matches, idx, currentSearchKey)}
                >
                  <div className="search-result-meta">
                    <span className="search-page-badge">P.{match.pageNum}</span>
                    <span className="search-seq-badge">{match.seqId}</span>
                    <span className={`search-lang-badge ${langMeta.cls}`}>{langMeta.label}</span>
                  </div>
                  <p className="search-result-snippet">
                    {segments.map((seg, segIdx) =>
                      seg.highlight ? (
                        <mark key={segIdx} className="search-hl">
                          {seg.text}
                        </mark>
                      ) : (
                        <React.Fragment key={segIdx}>{seg.text}</React.Fragment>
                      ),
                    )}
                  </p>
                </button>
              );
            })
          )}
          {matches.length > WINDOW_SIZE && (
            <div className="search-limit-hint pl-search-pages">
              <button type="button" className="pl-link" disabled={offset === 0}
                onClick={() => jumpTo(matches, offset-WINDOW_SIZE, currentSearchKey)}>上一组</button>
              {offset+1} – {Math.min(matches.length, offset + WINDOW_SIZE)} / {matches.length}
              <button type="button" className="pl-link" disabled={offset + WINDOW_SIZE >= matches.length}
                onClick={() => jumpTo(matches, offset+WINDOW_SIZE, currentSearchKey)}>下一组</button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
