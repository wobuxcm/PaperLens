import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { ArrowUpRight, BookmarkPlus, Check, ScanLine, Sparkles, Trash2 } from 'lucide-react';
import { addSupplement, deleteSupplement, errorText, languages, listSupplements, pageImage, recognize,
  type Box, type ContentKind, type OCRMethod, type Supplement } from './api';
import type { PaperTools } from './ResearchTools';
import { Busy, Dialog, ErrorLine } from './Shared';
import MathContent from './MathContent';
import { VoiceInputButton } from '../components/VoiceInputButton';
import { insertTextAtCursor } from '../utils/voiceRecorder';

const full: Box = [0, 0, 1, 1];
const names = { text: '正文', formula: '公式', table: '表格' };
const labels = { windows: '本机 OCR', manual: '手动', vision: '视觉模型' };
const bounds = (n: number) => Math.max(0, Math.min(1, n));
const clampBox = (b?: Box): Box => {
  if (!b) return full;
  const x0 = bounds(Math.min(b[0], b[2]));
  const y0 = bounds(Math.min(b[1], b[3]));
  const x1 = bounds(Math.max(b[0], b[2]));
  const y1 = bounds(Math.max(b[1], b[3]));
  if (x1 - x0 < 0.005 || y1 - y0 < 0.005) return full;
  return [x0, y0, x1, y1];
};

function Crop({ id, page, box, setBox, disabled }: {
  id: string; page: number; box: Box; setBox: (box: Box) => void; disabled: boolean;
}) {
  const start = useRef<[number,number] | null>(null);
  const [selection, setSelection] = useState<Box | null>(null);
  const [failed, setFailed] = useState(false);
  const [x, y, r, b] = selection ?? box;
  const point = (e: PointerEvent<HTMLDivElement>): [number,number] => {
    const rect = e.currentTarget.getBoundingClientRect();
    return [bounds((e.clientX-rect.left)/rect.width), bounds((e.clientY-rect.top)/rect.height)];
  };
  const rect = (e: PointerEvent<HTMLDivElement>): Box => {
    const [a,b] = start.current ?? [0,0], [c,d] = point(e);
    return [Math.min(a,c),Math.min(b,d),Math.max(a,c),Math.max(b,d)];
  };
  return <div className="pl-crop-frame">
    {failed ? <ErrorLine message="原页预览失败，请检查 PDF 文件是否完整。"/> :
      <div className="pl-crop" onPointerDown={e => {
        if (disabled || e.button !== 0 || !e.isPrimary) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        start.current = point(e);
        setSelection(rect(e));
      }} onPointerMove={e => { if (start.current && e.isPrimary) setSelection(rect(e)); }}
      onPointerUp={e => {
        if (!start.current || !e.isPrimary) return;
        const next = rect(e);
        const w = next[2] - next[0], h = next[3] - next[1];
        if (w >= .01 && h >= .01 && w*h >= .0005) setBox(next);
        start.current = null; setSelection(null);
      }} onPointerCancel={() => { start.current = null; setSelection(null); }}>
        <img src={pageImage(id, page)} draggable={false} alt={`原文第 ${page} 页，拖动框选识别范围`} onError={() => setFailed(true)}/>
        <div className="pl-crop-highlight" style={{ left: x*100+'%', top: y*100+'%', width:(r-x)*100+'%', height:(b-y)*100+'%' }}/>
      </div>}
  </div>;
}

export function Recognition({ paper, page: current, target, auth, onClose, onSettings, saveCard, refreshPaper, jump }: PaperTools) {
  const [page, setPage] = useState(() =>
    Math.min(paper.page_count, Math.max(1, target.draft?.pageNum ?? current)),
  );
  const [box, setBox] = useState<Box>(() => clampBox(target.box));
  const [kind, setKind] = useState<ContentKind>(target.draft?.equation ? 'formula' : 'text');
  const prevTargetRef = useRef(target);

  useEffect(() => {
    if (prevTargetRef.current === target) {
      return;
    }
    prevTargetRef.current = target;
    setPage(Math.min(paper.page_count, Math.max(1, target.draft?.pageNum ?? current)));
    setBox(clampBox(target.box));
    setKind(target.draft?.equation ? 'formula' : 'text');
  }, [target, paper.page_count, current]);
  const [lang, setLang] = useState('en-US');
  const [available, setAvailable] = useState<string[] | null>(null);
  const [model, setModel] = useState(auth?.model || '');
  const [result, setResult] = useState('');
  const resultTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [method, setMethod] = useState<OCRMethod>('manual');
  const [busy, setBusy] = useState('');
  const [savedId, setSavedId] = useState('');
  const [cardSaved, setCardSaved] = useState(false);
  const [history, setHistory] = useState<Supplement[]>([]);
  const [error, setError] = useState('');
  const changed = Boolean(result.trim() && !savedId && !cardSaved);
  const confirm = () => !changed || window.confirm('识别结果尚未保存，放弃这次内容吗？');
  const isFull = box.every((v,i) => v === full[i]);
  useEffect(() => {
    let alive = true;
    void languages().then(langs => {
      if (!alive) return;
      setAvailable(langs);
      if (langs[0]) setLang(langs[0]);
    }).catch(() => { if (alive) setAvailable([]); });
    void listSupplements(paper.id).then(res => { if (alive) setHistory(res); })
      .catch(err => { if (alive) setError(errorText(err)); });
    return () => { alive = false; };
  }, [paper.id]);

  const reset = () => {
    setResult(''); setError(''); setSavedId(''); setCardSaved(false); setMethod('manual');
  };
  const changeBox = (b: Box) => {
    if (!busy && confirm()) { setBox(b); reset(); }
  };
  const turn = (n: number) => {
    const dest = Math.min(paper.page_count, Math.max(1, Math.floor(n) || 1));
    if (dest !== page && !busy && confirm()) { setPage(dest); setBox(full); reset(); }
  };
  const run = async (engine: 'windows' | 'vision') => {
    if (!confirm()) return;
    setError(''); setBusy(engine === 'windows' ? '正在本机识别文字…' : '正在调用视觉模型…');
    try {
      const data = await recognize(paper.id, {
        page_num: page, bbox: box, kind, language: lang, method: engine,
        ...(engine === 'vision' ? { ...auth, model: model.trim() } : {}),
      });
      setMethod(data.method); setResult(data.content); setSavedId(''); setCardSaved(false);
    } catch (err) { setError(errorText(err)); }
    finally { setBusy(''); }
  };
  const save = async () => {
    setBusy('正在保存…'); setError('');
    try {
      const item = await addSupplement(paper.id, { page_num:page, bbox:box, kind, content:result.trim(), method });
      setHistory(prev => [item, ...prev]); setSavedId(item.block_id);
      await refreshPaper();
    } catch (err) { setError(errorText(err)); }
    finally { setBusy(''); }
  };
  const remove = async (item: Supplement) => {
    if (!window.confirm('删除这段补充内容及其对应译文？原 PDF 和原始解析内容将保留。')) return;
    setBusy('正在移除…'); setError('');
    try {
      await deleteSupplement(paper.id,item.block_id);
      setHistory(prev => prev.filter(v => v.block_id !== item.block_id));
      if (item.block_id === savedId) reset();
      await refreshPaper();
    } catch (err) { setError(errorText(err)); }
    finally { setBusy(''); }
  };
  return <Dialog title="高级解析" icon={<ScanLine size={19}/>} size="wide"
    description="扫描页、复杂公式与跨栏表格 · 校对后才追加，不覆盖原文或已有译文"
    floatable defaultFloating
    onClose={() => { if (confirm()) onClose(); }} preventClose={Boolean(busy)}>
    <div className="pl-body pl-visual">
      <section className="pl-original">
        <div className="pl-actions">
          <div className="pl-inline">
            <button className="pl-small" disabled={page <= 1 || !!busy} onClick={() => turn(page-1)}>上一页</button>
            <select aria-label="解析页码" value={page} disabled={!!busy} onChange={e => turn(Number(e.target.value))}>
              {Array.from({ length: paper.page_count }, (_, i) => <option key={i} value={i+1}>P.{i+1} / {paper.page_count}</option>)}
            </select>
            <button className="pl-small" disabled={page >= paper.page_count || !!busy} onClick={() => turn(page+1)}>下一页</button>
          </div>
          <button className="pl-link" disabled={!!busy || isFull} onClick={() => changeBox(full)}>恢复整页</button>
        </div>
        <Crop id={paper.id} key={page} page={page} box={box} setBox={changeBox} disabled={!!busy}/>
        <small>在原页上拖动框选。当前范围为{isFull ? '整页' : `局部，约占页面 ${Math.round((box[2]-box[0])*(box[3]-box[1])*100)}%`}。</small>
      </section>
      <section className="pl-visual-form pl-form">
        <div className="pl-options">
          {(Object.keys(names) as ContentKind[]).map(k => <button key={k} className={kind===k?'selected':''}
            disabled={!!busy} onClick={() => {
              if (kind !== k) { setKind(k); setSavedId(''); setCardSaved(false); }
            }}>{names[k]}</button>)}
        </div>
        {kind === 'text' && <div className="pl-local-box">
          <strong>本机文字识别</strong>
          {available?.length ? <div className="pl-inline">
            <select value={lang} aria-label="OCR 语言" disabled={!!busy} onChange={e => setLang(e.target.value)}>
              {available.map(k => <option key={k} value={k}>{k==='en-US'?'英文':'简体中文'}</option>)}
            </select>
            <button className="pl-primary" disabled={!!busy} onClick={() => void run('windows')}>本机 OCR</button></div>
            : <small>{available ? '本机未检测到中英文 OCR。可手工填写或使用视觉模型。' : '正在检查语言包…'}</small>}
        </div>}
        <details className="pl-vision-settings" open={kind !== 'text'}>
          <summary>视觉模型解析 · 按需调用</summary>
          {auth ? <>
            <div className="pl-inline">
              <input aria-label="视觉模型名称" placeholder="支持图片输入的模型" value={model} onChange={e=>setModel(e.target.value)}/>
              <button className="pl-secondary" disabled={!!busy || !model.trim()} onClick={() => void run('vision')}><Sparkles size={14}/>发给模型识别</button>
            </div>
            <small>使用 API 设置中的服务。仅发送{isFull?'当前整页':'框选区域'}图片，可能产生费用。请确认该模型支持图片。</small>
          </> : <p>自动识别复杂公式和表格需要支持图片的模型。也可以在下方手工粘贴结果。 <button className="pl-link" onClick={() => { if (confirm()) onSettings(); }}>API 设置</button></p>}
        </details>
        <label className="pl-field">
          <span className="pl-field-head-row">
            <span>识别结果与人工校对 <small>{result ? labels[method] : ''}</small></span>
            <VoiceInputButton
              size="sm"
              auth={auth}
              contextHint={paper.title}
              disabled={Boolean(busy)}
              ariaLabel="语音输入识别校对内容"
              onTranscribed={(spoken) => {
                const { nextValue, nextCursor } = insertTextAtCursor(
                  resultTextareaRef.current,
                  result,
                  spoken,
                );
                setResult(nextValue.slice(0, 30000));
                setSavedId('');
                setCardSaved(false);
                window.requestAnimationFrame(() => {
                  const el = resultTextareaRef.current;
                  if (el) {
                    el.focus();
                    const pos = Math.min(nextCursor, 30000);
                    el.setSelectionRange(pos, pos);
                  }
                });
              }}
            />
          </span>
          <textarea ref={resultTextareaRef} rows={7} value={result} maxLength={30000} disabled={!!busy} onChange={e => {
            setResult(e.target.value); setSavedId(''); setCardSaved(false);
          }} placeholder={kind==='text'?'可直接粘贴 OCR 文本，段落之间留空行。':kind==='formula'?'输入 LaTeX 公式，例如 E = mc^2':'输入含表头和分隔行的 Markdown 表格'}/>
        </label>
        {busy && <Busy text={busy}/>}
        <ErrorLine message={error}/>
        {!isFull && <img className="pl-crop-preview" alt="框选区域预览" src={pageImage(paper.id,page,box)}/>}
        {kind !== 'text' && result && <div className="pl-result-preview"><MathContent kind={kind} text={result}/></div>}
        <div className="pl-inline">
          <button className="pl-primary" disabled={!!busy || !result.trim() || !!savedId} onClick={() => void save()}>
            <Check size={15}/>{savedId ? '已追加到精读' : '保存到精读与检索'}</button>
          <button className="pl-secondary" disabled={!!busy || !result.trim() || cardSaved}
            onClick={async () => {
              setBusy('保存中…');
              try { setCardSaved(await saveCard(page, names[kind] + '识别\n' + result.trim(), '', true)); }
              finally { setBusy(''); }
            }}><BookmarkPlus size={15}/>{cardSaved ? '已存为速记卡' : '存为速记卡'}</button>
        </div>
        {history.length > 0 && <section className="pl-history"><h3>已保存的补充内容 · {history.length}</h3>
          {history.map(it => <div className="pl-history-row" key={it.block_id}>
            <button className="pl-page" disabled={!!busy} onClick={() => { if (confirm()) jump(paper.id,it.page_num,undefined,it.block_id); }}>
              P.{it.page_num} · {names[it.kind]} <ArrowUpRight size={12}/></button>
            <span title={it.content}>{it.content}</span>
            <button className="pl-icon" disabled={!!busy} aria-label="移除补充内容" onClick={() => void remove(it)}><Trash2 size={14}/></button>
          </div>)}</section>}
      </section>
    </div>
  </Dialog>;
}
