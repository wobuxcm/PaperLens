import { useEffect, useMemo, useState } from 'react';
import { ArrowUpRight, Check, CheckCheck, Download, Edit3, NotebookTabs, Search, Undo2, X } from 'lucide-react';
import { downloadText, editTerm, errorText, getVocabulary, mdCell, type VocabularyItem } from './api';
import type { ToolProps } from './ResearchTools';
import { Busy, Dialog, ErrorLine } from './Shared';

const plain = (s: string) => s.replace(/[\r\n\t]/g, ' ').replace(/\s+/g, ' ').trim();
export function exportVocabulary(words: VocabularyItem[], format: 'tsv' | 'md') {
  if (format === 'tsv') {
    const lines = words.map(w => {
      const s = w.sources[0];
      const example = s ? ` · ${s.context}（${s.title} P.${s.page_num}）` : '';
      return [w.term, (w.zh || '待补充') + example, w.mastered ? 'PaperLens::已掌握' : 'PaperLens::复习']
        .map(plain).join('\t');
    });
    return ['#separator:tab', '#html:false', '#tags column:3', ...lines, ''].join('\n');
  }
  return ['# PaperLens 生词本', '', '| 单词或短语 | 释义 | 次数 | 掌握情况 | 例句 | 来源 |',
    '| --- | --- | ---: | --- | --- | --- |',
    ...words.map(w => '| ' + [w.term, w.zh || '待补充', String(w.count), w.mastered ? '已掌握' : '复习中',
      w.sources[0]?.context || '', w.sources.map(s => `${s.title} P.${s.page_num}`).join(' · ')]
      .map(mdCell).join(' | ') + ' |'), ''].join('\n');
}

export function Vocabulary({ onMastered, flushWords, jump, onClose }: ToolProps) {
  const [items, setItems] = useState<VocabularyItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('review');
  const [sort, setSort] = useState('count');
  const [error, setError] = useState('');
  const [editing, setEditing] = useState('');
  const [zh, setZh] = useState('');
  const [limit, setLimit] = useState(60);

  useEffect(() => {
    let alive = true;
    void flushWords().then(getVocabulary)
      .then(words => { if (alive) setItems(words); })
      .catch(err => { if (alive) setError(errorText(err)); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [flushWords]);

  const filtered = useMemo(() => {
    const q = query.toLowerCase().trim();
    const list = items.filter(w =>
      (filter === 'all' || (filter === 'known' ? w.mastered : filter === 'multi' ? w.sources.length > 1 : !w.mastered)) &&
      (!q || w.term.includes(q) || w.zh.toLowerCase().includes(q) ||
        w.sources.some(s => s.title.toLowerCase().includes(q) || s.context.toLowerCase().includes(q))));
    if (sort === 'new') list.sort((a,b) => b.last_seen.localeCompare(a.last_seen));
    if (sort === 'papers') list.sort((a,b) => b.sources.length - a.sources.length);
    return list;
  }, [items, query, filter, sort]);

  const known = items.filter(w => w.mastered).length;
  const change = async (word: VocabularyItem, patch: { zh?: string; mastered?: boolean }) => {
    setBusy(true); setError('');
    try {
      await editTerm(word.term, patch);
      setItems(prev => prev.map(w => w.term === word.term ? { ...w, ...patch } : w));
      if (patch.mastered !== undefined) onMastered();
      setEditing('');
    } catch (err) { setError(errorText(err)); } finally { setBusy(false); }
  };

  return <Dialog title="个人生词本" icon={<NotebookTabs size={20}/>} size="vocabulary"
    description="汇总刮开和划句词注中遇到的词。标记已掌握后，视图 A 会隐藏该词的中文提示。" onClose={onClose}>
    <div className="pl-vocab-top">
      <div className="pl-actions">
        <div className="pl-options">
          {[['review','复习中',items.length-known],['known','已掌握',known],
            ['multi','跨论文',items.filter(w => w.sources.length > 1).length],['all','全部',items.length]].map(([id,text,n]) =>
            <button type="button" className={filter === id ? 'selected' : ''} key={id}
              onClick={() => { setFilter(String(id)); setLimit(60); }}>{text} <small>{n}</small></button>)}
        </div>
        <div className="pl-inline">
          <button className="pl-secondary" disabled={!filtered.length} title="所筛选的词条，导出为 Anki 三列文本"
            onClick={() => downloadText('PaperLens-生词本-Anki.tsv', exportVocabulary(filtered, 'tsv'))}><Download size={14}/>Anki</button>
          <button className="pl-secondary" disabled={!filtered.length}
            onClick={() => downloadText('PaperLens-生词本.md', exportVocabulary(filtered, 'md'))}><Download size={14}/>Markdown</button>
        </div>
      </div>
      <div className="pl-inline">
        <label className="pl-searchbox"><Search size={15}/><input data-initial-focus type="search" value={query}
          aria-label="检索生词本" placeholder="查单词、释义、例句或论文" onChange={e => setQuery(e.target.value)} /></label>
        <select value={sort} aria-label="生词排序" onChange={e => setSort(e.target.value)}>
          <option value="count">高频优先</option><option value="papers">涉及论文数</option><option value="new">最近遇到</option>
        </select>
      </div>
      <ErrorLine message={error}/>
    </div>
    <div className="pl-body pl-words">
      {loading ? <Busy/> : !filtered.length ? <div className="pl-empty"><NotebookTabs size={32}/>
        <strong>{items.length ? '此筛选下没有生词' : '从一次刮开或划句词注开始'}</strong>
        <p>{items.length ? '试试切换到全部或清空搜索。' : '阅读时遇到的词会自动按频次汇总到这里。'}</p></div>
        : filtered.slice(0,limit).map(w => <article className="pl-word" key={w.term}>
          <div className="pl-actions">
            <div className="pl-word-title">
              <strong>{w.term}</strong>
              {editing === w.term ? <form className="pl-inline" onSubmit={e => {
                e.preventDefault(); if (zh.trim()) void change(w, { zh: zh.trim() });
              }}>
                <input autoFocus value={zh} maxLength={300} onChange={e => setZh(e.target.value)} aria-label="修改释义"/>
                <button className="pl-icon" aria-label="保存释义" disabled={busy || !zh.trim()}><Check size={14}/></button>
                <button type="button" className="pl-icon" aria-label="取消编辑" onClick={() => setEditing('')}><X size={14}/></button>
              </form> : <button className="pl-edit-meaning" title="修订释义" onClick={() => { setEditing(w.term); setZh(w.zh); }}>
                {w.zh || '补充释义'} <Edit3 size={12}/></button>}
            </div>
            <button type="button" className={w.mastered ? 'pl-small chosen' : 'pl-small'} disabled={busy}
              onClick={() => void change(w, { mastered: !w.mastered })}>
              {w.mastered ? <><Undo2 size={13}/>重新学习</> : <><CheckCheck size={14}/>标为已掌握</>}</button>
          </div>
          <div className="pl-inline pl-stats">
            <b>{w.count} 次</b><span>{w.sources.length} 篇论文</span>
            <span>刮开 {w.scratch_count}</span><span>词注 {w.gloss_count}</span>
          </div>
          {w.sources[0]?.context && <p className="pl-example">{w.sources[0].context}</p>}
          <div className="pl-inline">{w.sources.map(src =>
            <button key={src.paper_id} className="pl-source-btn" title={src.title}
              onClick={() => jump(src.paper_id,src.page_num)}>
              <span>{src.title}</span><b>P.{src.page_num}</b><ArrowUpRight size={12}/></button>)}</div>
        </article>)}
      {filtered.length > limit && <button className="pl-secondary" onClick={() => setLimit(limit + 60)}>显示更多</button>}
    </div>
    <footer className="pl-foot"><small>导出当前筛选的 {filtered.length} 条。Anki 文件按制表符分隔，三列依次为正面、背面和标签。</small></footer>
  </Dialog>;
}
