import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import { loadThemePrefs } from './utils/storage';
import './styles/optics.css';
import './styles/batch1-nav.css';
import './styles/batch1-refs.css';
import './styles/research.css';
import './styles/bilingual-zen.css';
import './styles/editorial-theme.css';
import './styles/ink-touch.css';

const initialThemePrefs = loadThemePrefs();
document.documentElement.dataset.theme = initialThemePrefs.theme;
document.documentElement.dataset.pdfInvert = String(initialThemePrefs.darkPdfInvert);

const rootEl = document.getElementById('root');
if (!rootEl) throw new Error('Missing PaperLens root.');
const root = ReactDOM.createRoot(rootEl);

function PairReader() {
  const [link, setLink] = React.useState('');
  const [error, setError] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const pair = async (event: React.FormEvent) => {
    event.preventDefault();
    let parsed: URL;
    try { parsed = new URL(link.trim()); }
    catch { setError('请粘贴电脑端「iPad / 离线」中复制的完整链接。'); return; }
    if (parsed.origin !== location.origin) {
      setError('电脑地址发生变化，请用 Safari 扫描新二维码，并重新添加主屏幕入口。'); return;
    }
    const token = new URLSearchParams(parsed.hash.slice(1)).get('pair');
    if (!token || !/^[A-Za-z0-9_-]{32}$/.test(token)) {
      setError('链接中没有有效凭证，请使用电脑端的复制按钮。'); return;
    }
    setBusy(true); setError('');
    try {
      const response = await fetch('/api/network/pair', { method:'POST', headers:{ 'X-PaperLens-Pair':token } });
      if (!response.ok) { setError('凭证已过期，请重新复制链接。'); return; }
      const id = parsed.searchParams.get('paper');
      setLink('');
      location.replace(id ? '/?paper='+encodeURIComponent(id) : '/');
    } catch { setError('无法连接电脑端服务，请检查两台设备的网络。'); }
    finally { setBusy(false); }
  };
  return <main className="pl-pairing">
    <img src="/assets/app-icon.webp" width={58} height={58} alt="PaperLens"/>
    <h1>连接 PaperLens</h1>
    <p>请在电脑上打开「iPad / 离线」，用相机扫描二维码。</p>
    <p>在主屏幕窗口中，也可以粘贴电脑端复制的新链接。</p>
    <form onSubmit={pair} className="pl-form">
      <input type="password" value={link} onChange={e => setLink(e.target.value)} aria-label="配对链接"
        autoComplete="off" placeholder="粘贴配对链接"/>
      <button type="submit" className="pl-primary" disabled={!link || busy}>{busy ? '正在连接…' : '连接这台电脑'}</button>
    </form>
    {error && <p role="alert" className="pl-error">{error}</p>}
  </main>;
}

async function boot() {
  const page = new URL(window.location.href);
  const token = new URLSearchParams(page.hash.slice(1)).get('pair');
  if (token) {
    // Fragments are not part of the HTTP request or server access logs.
    page.hash = '';
    window.history.replaceState(null, '', page.toString());
  }
  if (!['127.0.0.1','localhost','[::1]'].includes(page.hostname) || token) {
    try {
      const check = token
        ? await fetch('/api/network/pair', { method:'POST', headers:{ 'X-PaperLens-Pair': token } })
        : await fetch('/api/health', { cache:'no-store' });
      if (check.status === 401 || check.status === 403) {
        root.render(<PairReader/>);
        return;
      }
    } catch { /* App provides the regular connection error and retry UI. */ }
  }
  root.render(<React.StrictMode><App /></React.StrictMode>);
}

void boot();
