import { useMemo, useState } from 'react';
import { ArrowUpRight, Columns3, Download, Search, Sparkles } from 'lucide-react';
import { compare, downloadText, errorText, mdCell, type Comparison, type Dimension } from './api';
import type { ToolProps } from './ResearchTools';
import { Busy, Dialog, ErrorLine, ModelHint } from './Shared';

const fields: [Dimension,string][] = [['method','研究方法'],['metrics','量化指标'],['limitations','局限与待验证问题']];
function exportTable(data: Comparison) {
  const lines = ['# 论文横向对比', '', '基于' + (data.model ? `本地摘录与 ${data.model} 的辅助提炼` : '论文原文与已有译文的本地摘录') +
    '。页码按 PDF 文件计数。不同实验条件下的数值请核对原文后再比较。', '',
    '| 论文 | 研究方法 | 量化指标 | 局限与待验证问题 |', '| --- | --- | --- | --- |'];
  for (const row of data.rows) {
    lines.push('| ' + [row.title, ...fields.map(([key]) => {
      const { text, source } = row[key];
      return text + (source ? `（P.${source.page_num} · ${source.seq_id}）` : '');
    })].map(mdCell).join(' | ') + ' |');
  }
  lines.push('', '## 原文依据');
  for (const row of data.rows) {
    lines.push('', '### ' + mdCell(row.title), '');
    for (const [key, label] of fields) {
      const s = row[key].source;
      if (s) lines.push(`- ${label}（P.${s.page_num} · ${s.seq_id}） ${mdCell(s.text)}`);
    }
  }
  downloadText('PaperLens-论文横向对比.md', lines.join('\n')+'\n');
}

export function Compare({ papers, paper, auth, onSettings, jump, onClose }: ToolProps) {
  const [ids, setIds] = useState<string[]>(paper ? [paper.id] : []);
  const [query, setQuery] = useState('');
  const [data, setData] = useState<Comparison | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [edited, setEdited] = useState(false);
  const [picking, setPicking] = useState(true);
  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return papers.filter(p => [p.title,p.group_name,...p.tags].join(' ').toLowerCase().includes(q));
  }, [papers, query]);

  const resetEdits = () => !edited || window.confirm('当前表格有手工修改。继续会丢弃未导出的修改，仍要继续吗？');
  const select = (next: string[]) => {
    if (!resetEdits()) return;
    setIds(next.slice(0, 10));
    setData(null); setError(''); setEdited(false);
  };
  const run = async (ai: boolean) => {
    if (!resetEdits()) return;
    setBusy(true); setError('');
    try {
      setData(await compare(ids, ai ? auth : null)); setPicking(false); setEdited(false);
    } catch (err) { setError(errorText(err)); }
    finally { setBusy(false); }
  };
  const change = (id: string, key: Dimension, text: string) => {
    setEdited(true);
    setData(prev => prev && ({ ...prev, rows: prev.rows.map(row => row.paper_id === id
      ? { ...row, [key]: { ...row[key], text } } : row) }));
  };
  const canRun = ids.length >= 2 && !busy;
  return <Dialog title="多篇论文对比" icon={<Columns3 size={20}/>} size="wide" onClose={() => { if (resetEdits()) onClose(); }}
    description="选择 2 至 10 篇。可核对原句、修订表格，再导出 Markdown。">
    <div className="pl-body pl-compare">
      <div className="pl-actions">
        <div className="pl-inline">
          <strong>已选 {ids.length} 篇</strong>
          {data && <button className="pl-link" onClick={() => setPicking(!picking)}>{picking ? '收起选择' : '重新选择'}</button>}
          {picking && <button className="pl-link" disabled={busy} onClick={() => select(visible.map(p=>p.id))}>选中筛选结果{visible.length > 10 ? '前 10 篇' : ''}</button>}
          {picking && <button className="pl-link" disabled={busy} onClick={() => select([])}>清空</button>}
        </div>
        <div className="pl-inline">
          <button className={data ? 'pl-secondary' : 'pl-primary'} disabled={!canRun} onClick={() => void run(false)}>生成本地对比</button>
          {auth && <button className="pl-secondary" disabled={!canRun} onClick={() => void run(true)}><Sparkles size={15}/>AI 提炼</button>}
          {data && <button className="pl-primary" disabled={busy} onClick={() => { exportTable(data); setEdited(false); }}><Download size={15}/>导出 Markdown</button>}
        </div>
      </div>
      {picking && <div className="pl-select-papers">
        <label className="pl-searchbox"><Search size={15}/><input data-initial-focus type="search" placeholder="查标题、分组、标签"
          value={query} onChange={e => setQuery(e.target.value)} aria-label="搜索待对比论文"/></label>
        <div className="pl-choices">
          {!visible.length && <div className="pl-empty">没有可选论文，请导入论文或更换关键词。</div>}
          {visible.map(p => {
            const chosen = ids.includes(p.id);
            return <label key={p.id} className={chosen ? 'picked' : ''}>
              <input type="checkbox" checked={chosen} disabled={busy || (!chosen && ids.length >= 10)}
                onChange={() => select(chosen ? ids.filter(id => id !== p.id) : [...ids,p.id])}/>
              <span>{p.title}<small>{[p.page_count+' 页',p.group_name,...p.tags].filter(Boolean).join(' · ')}</small></span>
            </label>;
          })}
        </div>
      </div>}
      <ErrorLine message={error}/>
      {busy && <Busy text="正在整理方法、指标和局限…"/>}
      {data && <div className="pl-matrix">
        <p className="pl-tip">{data.model ? `${data.model} 提炼，缺少有效引文处保留本地摘录。` : '本地候选摘录，优先显示已有译文。'}
          量化指标可能包含实验参数，请核对条件和单位。手工修改仅保留在本次表格中。</p>
        <div className="pl-table-frame">
          <table>
            <thead><tr><th>论文</th>{fields.map(([k, name]) => <th key={k}>{name}</th>)}</tr></thead>
            <tbody>{data.rows.map((row, index) => <tr key={row.paper_id}>
              <th scope="row"><span className="pl-index">{String(index+1).padStart(2,'0')}</span>{row.title}</th>
              {fields.map(([key,name]) => {
                const cell = row[key], src = cell.source;
                return <td key={key}>
                  <textarea value={cell.text} rows={6} aria-label={`第 ${index+1} 篇 · ${name}`}
                    onChange={e => change(row.paper_id, key, e.target.value)}/>
                  {src && <div className="pl-source"><button type="button" className="pl-page" onClick={() => {
                    if (resetEdits()) jump(row.paper_id, src.page_num, src.seq_id, src.block_id);
                  }}>P.{src.page_num} · {src.seq_id}<ArrowUpRight size={11}/></button>
                  <details><summary>原句</summary><p>{src.text}</p></details></div>}
                </td>;
              })}
            </tr>)}</tbody>
          </table>
        </div>
      </div>}
      <ModelHint auth={auth} onSettings={() => { if (resetEdits()) onSettings(); }} scope="所选论文的标题和候选原句"/>
    </div>
  </Dialog>;
}
