import { useState } from 'react';
import { Check, Filter, FolderOpen, Search, Tags, X } from 'lucide-react';
import type { PaperSummary } from '../types/paper';
import { errorText, setLibrary } from './api';
import { Busy, Dialog, ErrorLine, statusNames } from './Shared';

export type FilterState = { query: string; group: string; tag: string; status: string };
export const emptyFilter: FilterState = { query: '', group: '', tag: '', status: '' };
export function filterPapers(papers: PaperSummary[], filters: FilterState) {
  const query = filters.query.trim().toLowerCase();
  return papers.filter(p =>
    (!filters.status || p.reading_status === filters.status) &&
    (!filters.group || p.group_name === filters.group) &&
    (!filters.tag || p.tags.includes(filters.tag)) &&
    (!query || [p.title, p.filename, p.group_name, ...p.tags].join(' ').toLowerCase().includes(query))
  );
}
const groupsOf = (papers: PaperSummary[]) => [...new Set(papers.map((p) => p.group_name).filter(Boolean))].sort();
const tagsOf = (papers: PaperSummary[]) => [...new Set(papers.flatMap((p) => p.tags))].sort();
export function FilterBar({ papers, filters, onChange }: {
  papers: PaperSummary[]; filters: FilterState; onChange: (v: FilterState) => void;
}) {
  const [open, setOpen] = useState(false);
  const counts = Object.values(filters).filter(Boolean).length;
  return <div className="pl-library-filters">
    <div className="pl-filter-line">
      <label><Search size={14}/><input aria-label="检索论文库" value={filters.query} placeholder="搜标题、分组或标签"
        onChange={e => onChange({ ...filters, query: e.target.value })} /></label>
      <button className={`pl-small ${open || counts ? 'chosen' : ''}`} onClick={() => setOpen(!open)} aria-expanded={open}>
        <Filter size={12}/>筛选{counts ? ` · ${counts}` : ''}
      </button>
      {counts > 0 && <button className="pl-icon" aria-label="清空论文库筛选" onClick={() => onChange(emptyFilter)}><X size={14}/></button>}
    </div>
    {open && <>
      <div className="pl-options">
        {['', ...Object.keys(statusNames)].map((key) => <button type="button" key={key}
          className={filters.status === key ? 'selected' : ''} aria-pressed={filters.status === key}
          onClick={() => onChange({ ...filters, status: key })}>
          {key ? statusNames[key as keyof typeof statusNames] : '全部'}
          <small>{key ? papers.filter(p => p.reading_status === key).length : papers.length}</small>
        </button>)}
      </div>
      <div className="pl-filter-selects">
        <select value={filters.group} aria-label="按分组筛选" onChange={e => onChange({ ...filters, group: e.target.value })}>
          <option value="">全部分组</option>
          {groupsOf(papers).map(v => <option key={v}>{v}</option>)}
        </select>
        <select value={filters.tag} aria-label="按标签筛选" onChange={e => onChange({ ...filters, tag: e.target.value })}>
          <option value="">全部标签</option>
          {tagsOf(papers).map(v => <option key={v}>{v}</option>)}
        </select>
      </div>
    </>}
  </div>;
}

export function LibraryEditor({ paper, papers, onClose, onSave }: {
  paper: PaperSummary; papers: PaperSummary[]; onClose: () => void; onSave: (p: PaperSummary) => void;
}) {
  const [group, setGroup] = useState(paper.group_name);
  const [raw, setRaw] = useState(paper.tags.join('，'));
  const [status, setStatus] = useState(paper.reading_status);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const tags = [...new Set(raw.split(/[,，、;\n；]/).map(s => s.trim()).filter(Boolean))];
  const save = async () => {
    if (tags.length > 24 || tags.some(s => s.length > 32)) {
      setError('最多 24 个标签，每个不超过 32 个字。');
      return;
    }
    setBusy(true);
    try {
      onSave(await setLibrary(paper.id, { group_name: group.trim(), tags, reading_status: status }));
      onClose();
    } catch (err) { setError(errorText(err)); } finally { setBusy(false); }
  };
  return <Dialog title="整理论文" icon={<Tags size={19}/>} description={paper.title} size="compact" onClose={onClose} preventClose={busy}>
    <form className="pl-body pl-form" onSubmit={e => { e.preventDefault(); void save(); }}>
      <div className="pl-field"><span>阅读状态</span>
        <div className="pl-options">
          {Object.entries(statusNames).map(([id, label]) => <button type="button" key={id}
            className={status === id ? 'selected' : ''} aria-pressed={status === id}
            onClick={() => setStatus(id as PaperSummary['reading_status'])}>{label}</button>)}
        </div>
      </div>
      <label className="pl-field"><span><FolderOpen size={14}/>分组</span>
        <input data-initial-focus list="pl-groups" maxLength={50} placeholder="新建或选择分组" value={group}
          onChange={e => setGroup(e.target.value)}/></label>
      <datalist id="pl-groups">{groupsOf(papers).map(v => <option key={v} value={v} />)}</datalist>
      <label className="pl-field"><span>标签</span>
        <input placeholder="多个标签用逗号分隔" value={raw} onChange={e => setRaw(e.target.value)} /></label>
      <div className="pl-tagset">
        {[...new Set([...tags, ...tagsOf(papers)])].map(tag => <button type="button" key={tag} className={tags.includes(tag) ? 'chosen' : ''}
          onClick={() => setRaw((tags.includes(tag) ? tags.filter(t => t !== tag) : [...tags, tag]).join('，'))}>
          {tag}{tags.includes(tag) && <X size={11}/>}</button>)}
      </div>
      <ErrorLine message={error}/>
      <div className="pl-actions"><small>只保存在 PaperLens 论文库</small>
        <button className="pl-primary" type="submit" disabled={busy}>{busy ? <Busy text="保存中"/> : <><Check size={15}/>保存</>}</button>
      </div>
    </form>
  </Dialog>;
}
