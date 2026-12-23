import React, { useState } from 'react';
import {
  Check,
  CloudUpload,
  Copy,
  Eye,
  EyeOff,
  Loader2,
  ShieldCheck,
  X,
} from 'lucide-react';
import { syncNoteToZotero } from '../api/client';
import type { PaperSummary } from '../types/paper';

interface ZoteroNoteSyncModalProps {
  paper: PaperSummary;
  noteContent: string;
  onClose: () => void;
  onNotify: (kind: 'success' | 'error' | 'info' | 'warning', title: string, detail?: string) => void;
}

function markdownToSimpleHtml(md: string, title: string): string {
  const escape = (str: string): string =>
    str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const lines = md.split(/\r?\n/);
  const parts: string[] = [`<h2>PaperLens 精读笔记：${escape(title)}</h2>`];
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('### ')) {
      parts.push(`<h4>${escape(line.slice(4))}</h4>`);
    } else if (line.startsWith('## ')) {
      parts.push(`<h3>${escape(line.slice(3))}</h3>`);
    } else if (line.startsWith('# ')) {
      parts.push(`<h2>${escape(line.slice(2))}</h2>`);
    } else if (line.startsWith('> ')) {
      parts.push(`<blockquote>${escape(line.slice(2))}</blockquote>`);
    } else if (line.startsWith('- ') || line.startsWith('* ')) {
      parts.push(`<p>• ${escape(line.slice(2))}</p>`);
    } else {
      parts.push(`<p>${escape(line)}</p>`);
    }
  }
  return parts.join('\n');
}

export const ZoteroNoteSyncModal: React.FC<ZoteroNoteSyncModalProps> = ({
  paper,
  noteContent,
  onClose,
  onNotify,
}) => {
  const [userId, setUserId] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [parentItemKey, setParentItemKey] = useState(paper.zotero_item_key ?? '');
  const [showKey, setShowKey] = useState(false);
  const [copiedRich, setCopiedRich] = useState(false);
  const [isPushing, setIsPushing] = useState(false);

  const handleCopyForZotero = async (): Promise<void> => {
    if (!noteContent.trim()) {
      onNotify('warning', '当前笔记为空，请先撰写或摘录内容');
      return;
    }
    const html = markdownToSimpleHtml(noteContent, paper.title);
    try {
      if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
        const item = new ClipboardItem({
          'text/html': new Blob([html], { type: 'text/html' }),
          'text/plain': new Blob([noteContent], { type: 'text/plain' }),
        });
        await navigator.clipboard.write([item]);
      } else {
        await navigator.clipboard.writeText(noteContent);
      }
      setCopiedRich(true);
      window.setTimeout(() => setCopiedRich(false), 2200);
      onNotify('success', '已复制 Zotero 富文本笔记格式', '在 Zotero 对应文献下新建子笔记并按 Ctrl+V 粘贴即可。');
    } catch {
      try {
        await navigator.clipboard.writeText(noteContent);
        setCopiedRich(true);
        window.setTimeout(() => setCopiedRich(false), 2200);
        onNotify('success', '已复制笔记文本，可直接粘贴到 Zotero 子笔记');
      } catch {
        onNotify('error', '复制失败', '浏览器未授予剪贴板权限。');
      }
    }
  };

  const handlePushApi = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    if (!noteContent.trim()) {
      onNotify('warning', '当前笔记为空，无需推送');
      return;
    }
    if (!userId.trim() || !apiKey.trim() || !parentItemKey.trim()) {
      onNotify('warning', '请完整填写 Zotero User ID、API Key 与 Parent Item Key');
      return;
    }
    setIsPushing(true);
    try {
      const res = await syncNoteToZotero(paper.id, {
        user_id: userId.trim(),
        api_key: apiKey.trim(),
        parent_item_key: parentItemKey.trim(),
      });
      onNotify(
        'success',
        '笔记已成功同步为 Zotero 子笔记',
        `Zotero Note Key: ${res.zotero_note_key}`,
      );
      onClose();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : '推送 Zotero 失败';
      onNotify('error', '同步到 Zotero 失败', msg);
    } finally {
      setIsPushing(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-dialog settings-modal"
        role="dialog"
        aria-modal="true"
        aria-label="同步精读笔记到 Zotero"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <div className="modal-title-group">
            <div className="modal-icon-badge teal">
              <CloudUpload size={18} />
            </div>
            <div>
              <h2>同步笔记到 Zotero</h2>
              <p>选择零配置一键复制粘贴，或通过 Zotero Web API v3 直接推送子笔记</p>
            </div>
          </div>
          <button type="button" className="modal-close-btn" onClick={onClose} aria-label="关闭">
            <X size={18} />
          </button>
        </div>

        <div className="modal-body relay-stack">
          {/* Option 1: Copy Rich Text */}
          <section className="relay-card">
            <div className="relay-card-head">
              <span className="step-num">1</span>
              <div>
                <h3>方式一：一键复制 Zotero 富文本笔记（零配置推荐）</h3>
                <p>自动转换标题、引文与列表格式，在 Zotero 子笔记中 Ctrl+V 完美保留排版</p>
              </div>
              <button
                type="button"
                className="btn-primary-sm"
                onClick={() => void handleCopyForZotero()}
              >
                {copiedRich ? <Check size={14} /> : <Copy size={14} />}
                {copiedRich ? '已复制富文本' : '一键复制 Zotero 格式'}
              </button>
            </div>
          </section>

          {/* Option 2: Direct Zotero Web API v3 Push */}
          <form className="relay-card" onSubmit={(e) => void handlePushApi(e)}>
            <div className="relay-card-head" style={{ marginBottom: 12 }}>
              <span className="step-num">2</span>
              <div>
                <h3>方式二：通过 Zotero Web API v3 直接写入子笔记</h3>
                <p>凭据仅本次请求使用，绝不写入本地磁盘或数据库</p>
              </div>
            </div>

            <div className="form-grid">
              <label className="form-field">
                <span>Zotero User ID</span>
                <input
                  type="text"
                  value={userId}
                  onChange={(e) => setUserId(e.target.value)}
                  placeholder="在 zotero.org/settings/keys 查看数字 ID"
                />
              </label>

              <label className="form-field">
                <span>Parent Item Key</span>
                <input
                  type="text"
                  value={parentItemKey}
                  onChange={(e) => setParentItemKey(e.target.value)}
                  placeholder="如 ABCD1234（从 Zotero 导入会自动预填）"
                />
              </label>

              <label className="form-field full-span">
                <span>Zotero API Key（仅内存使用，不落盘）</span>
                <div className="password-input-wrap">
                  <input
                    type={showKey ? 'text' : 'password'}
                    value={apiKey}
                    onChange={(e) => setApiKey(e.target.value)}
                    placeholder="需要勾选 Allow write access 的私人密钥"
                    autoComplete="off"
                  />
                  <button
                    type="button"
                    className="eye-toggle-btn"
                    onClick={() => setShowKey((prev) => !prev)}
                  >
                    {showKey ? <EyeOff size={15} /> : <Eye size={15} />}
                  </button>
                </div>
              </label>
            </div>

            <div className="zotero-api-footer">
              <span className="zotero-api-hint">
                <ShieldCheck size={13} />
                API Key 不会保存到磁盘或 localStorage
              </span>
              <button type="submit" className="btn-primary-sm" disabled={isPushing}>
                {isPushing ? <Loader2 size={14} className="spin" /> : <CloudUpload size={14} />}
                {isPushing ? '推送中...' : '推送为 Zotero 子笔记'}
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
};
