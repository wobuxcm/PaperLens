import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowUpRight,
  Loader2,
  MessageSquare,
  RefreshCw,
  Search,
  Sigma,
  X,
} from 'lucide-react';
import type { PaperSymbolItem } from '../types/paper';

export interface SymbolGlossaryDrawerProps {
  isOpen: boolean;
  paperId: string | null;
  items: PaperSymbolItem[];
  isLoading: boolean;
  error: string | null;
  onClose: () => void;
  onRefresh: () => void;
  onJumpToSentence: (pageNum: number, seqId: string, blockId?: string | null) => void;
  onAskSymbol: (item: PaperSymbolItem) => void;
}

type SymbolFilterTab = 'all' | 'acronym' | 'symbol';

export const SymbolGlossaryDrawer: React.FC<SymbolGlossaryDrawerProps> = ({
  isOpen,
  paperId,
  items,
  isLoading,
  error,
  onClose,
  onRefresh,
  onJumpToSentence,
  onAskSymbol,
}) => {
  const [query, setQuery] = useState('');
  const [activeTab, setActiveTab] = useState<SymbolFilterTab>('all');
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setQuery('');
    setActiveTab('all');
  }, [paperId]);

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    const rafId = window.requestAnimationFrame(() => {
      searchInputRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [isOpen]);

  const counts = useMemo(() => {
    let acronyms = 0;
    let symbols = 0;
    for (const item of items) {
      if (item.category === 'acronym') {
        acronyms += 1;
      } else {
        symbols += 1;
      }
    }
    return { all: items.length, acronyms, symbols };
  }, [items]);

  const filteredItems = useMemo(() => {
    const trimmed = query.trim().toLowerCase();
    const matched = items.filter((item) => {
      if (activeTab !== 'all' && item.category !== activeTab) {
        return false;
      }
      if (!trimmed) {
        return true;
      }
      const haystack = [
        item.symbol,
        item.definition_en,
        item.definition_zh ?? '',
        item.evidence_en,
        item.evidence_zh ?? '',
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(trimmed);
    });

    if (!trimmed) {
      return matched;
    }

    return [...matched].sort((a, b) => {
      const aSym = a.symbol.toLowerCase();
      const bSym = b.symbol.toLowerCase();
      const aRank = aSym === trimmed ? 0 : aSym.startsWith(trimmed) ? 1 : aSym.includes(trimmed) ? 2 : 3;
      const bRank = bSym === trimmed ? 0 : bSym.startsWith(trimmed) ? 1 : bSym.includes(trimmed) ? 2 : 3;
      if (aRank !== bRank) {
        return aRank - bRank;
      }
      return a.first_page - b.first_page;
    });
  }, [items, activeTab, query]);

  if (!isOpen) {
    return null;
  }

  return (
    <aside
      className="symbol-drawer"
      role="complementary"
      aria-label="本文符号与缩写速查"
      data-no-canvas-pointer="true"
    >
      <header className="symbol-drawer-header">
        <div className="symbol-drawer-title-group">
          <span className="symbol-drawer-icon" aria-hidden="true">
            <Sigma size={15} />
          </span>
          <h3>符号与缩写速查</h3>
          <span className="symbol-drawer-count">{items.length}</span>
        </div>

        <div className="symbol-drawer-header-actions">
          <kbd className="symbol-drawer-kbd" title="按 G 键随时呼出或收起">
            G
          </kbd>
          <button
            type="button"
            className="symbol-drawer-icon-btn"
            onClick={onRefresh}
            disabled={isLoading || !paperId}
            aria-label="重新提取符号与缩写"
            title="重新提取本文符号与缩写"
          >
            <RefreshCw size={13} className={isLoading ? 'spin' : undefined} />
          </button>
          <button
            type="button"
            className="symbol-drawer-icon-btn"
            onClick={onClose}
            aria-label="关闭符号速查"
            title="关闭 (Esc)"
          >
            <X size={14} />
          </button>
        </div>
      </header>

      <div className="symbol-drawer-controls">
        <div className="symbol-drawer-search">
          <Search size={13} className="symbol-drawer-search-icon" aria-hidden="true" />
          <input
            ref={searchInputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                onClose();
              }
            }}
            placeholder="筛选缩写、符号或中文释义（如 DoLP / Stokes）..."
            aria-label="筛选缩写、符号或中文释义"
            autoFocus
          />
          {query.length > 0 && (
            <button
              type="button"
              className="symbol-drawer-clear-btn"
              onClick={() => {
                setQuery('');
                searchInputRef.current?.focus();
              }}
              aria-label="清空筛选词"
              title="清空筛选词"
            >
              <X size={12} />
            </button>
          )}
        </div>

        <div className="symbol-drawer-tabs" role="tablist" aria-label="符号类别筛选">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'all'}
            className={`symbol-drawer-tab ${activeTab === 'all' ? 'active' : ''}`}
            onClick={() => setActiveTab('all')}
          >
            全部 ({counts.all})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'acronym'}
            className={`symbol-drawer-tab ${activeTab === 'acronym' ? 'active' : ''}`}
            onClick={() => setActiveTab('acronym')}
          >
            缩写 ({counts.acronyms})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'symbol'}
            className={`symbol-drawer-tab ${activeTab === 'symbol' ? 'active' : ''}`}
            onClick={() => setActiveTab('symbol')}
          >
            符号 ({counts.symbols})
          </button>
        </div>
      </div>

      <div className="symbol-drawer-list">
        {isLoading && items.length === 0 ? (
          <div className="symbol-drawer-state">
            <Loader2 size={18} className="spin" />
            <p>正在本地提取本文缩写与数学符号...</p>
            <span>0 Token 即时规则扫描，无需调用大模型</span>
          </div>
        ) : error && items.length === 0 ? (
          <div className="symbol-drawer-state is-error">
            <AlertCircle size={18} />
            <p>提取符号速查表失败</p>
            <span>{error}</span>
            <button type="button" className="btn-secondary-sm" onClick={onRefresh}>
              <RefreshCw size={12} />
              重试
            </button>
          </div>
        ) : items.length === 0 ? (
          <div className="symbol-drawer-state">
            <Sigma size={18} />
            <p>暂未检测到显式定义的符号或缩写</p>
            <span>
              基于 0 Token 本地规则扫描正文（自动跳过参考文献区），支持 Full Name (ACR) 与
              where x denotes ... 等常见学术定义句式。
            </span>
            {paperId && (
              <button type="button" className="btn-secondary-sm" onClick={onRefresh}>
                <RefreshCw size={12} />
                重新扫描
              </button>
            )}
          </div>
        ) : filteredItems.length === 0 ? (
          <div className="symbol-drawer-state">
            <Search size={17} />
            <p>未找到匹配「{query.trim() || (activeTab === 'acronym' ? '缩写' : '符号')}」的条目</p>
            <button
              type="button"
              className="btn-secondary-sm"
              onClick={() => {
                setQuery('');
                setActiveTab('all');
              }}
            >
              重置筛选
            </button>
          </div>
        ) : (
          filteredItems.map((item) => {
            const handleJump = (): void => {
              onJumpToSentence(item.first_page, item.first_seq_id, item.first_block_id);
            };
            return (
              <article
                key={item.id}
                className="symbol-card"
                role="button"
                tabIndex={0}
                onClick={handleJump}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    handleJump();
                  }
                }}
              >
                <div className="symbol-card-top">
                  <div className="symbol-card-id">
                    <code className="symbol-token">{item.symbol}</code>
                    <span className={`symbol-cat-tag is-${item.category}`}>
                      {item.category === 'acronym' ? '缩写' : '符号'}
                    </span>
                  </div>
                  <span className="symbol-meta">
                    P.{item.first_page} · {item.occurrence_count}次
                  </span>
                </div>

                {item.definition_zh && <div className="symbol-def-zh">{item.definition_zh}</div>}
                {item.definition_en && <div className="symbol-def-en">{item.definition_en}</div>}

                {(item.evidence_en || item.evidence_zh) && (
                  <div className="symbol-evidence">
                    {item.evidence_zh && <p className="symbol-evidence-zh">{item.evidence_zh}</p>}
                    {item.evidence_en && <p className="symbol-evidence-en">{item.evidence_en}</p>}
                  </div>
                )}

                <div className="symbol-card-actions">
                  <button
                    type="button"
                    className="symbol-card-btn"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleJump();
                    }}
                  >
                    <ArrowUpRight size={12} />
                    跳至定义句
                  </button>
                  <button
                    type="button"
                    className="symbol-card-btn is-ask"
                    onClick={(e) => {
                      e.stopPropagation();
                      onAskSymbol(item);
                    }}
                  >
                    <MessageSquare size={12} />
                    问论文
                  </button>
                </div>
              </article>
            );
          })
        )}
      </div>

      <footer className="symbol-drawer-footer">
        <span>0 Token 本地提取 · 点击卡片直达首次定义句</span>
      </footer>
    </aside>
  );
};
