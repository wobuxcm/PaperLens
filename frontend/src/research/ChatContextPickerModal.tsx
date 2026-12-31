import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import {
  Check,
  FileCode2,
  FileText,
  Folder,
  FolderOpen,
  Image as ImageIcon,
  Loader2,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { PaperSummary } from '../types/paper';
import {
  errorText,
  extractLocalFileForChat,
  MAX_CHAT_CONTEXT_PAPERS,
  MAX_CHAT_LOCAL_FILES,
  MAX_CHAT_LOCAL_FILE_CHARS,
  MAX_CHAT_LOCAL_FILES_TOTAL_CHARS,
  type ChatAttachmentDraft,
  type ChatLocalFileDraft,
} from './api';

type PickerTab = 'library' | 'local';

interface ChatContextPickerModalProps {
  currentPaperId: string;
  currentPage: number;
  papers: PaperSummary[];
  selectedPaperIds: string[];
  localFiles: ChatLocalFileDraft[];
  imageAttachmentsCount: number;
  maxImageAttachments: number;
  onChangeSelectedPaperIds: (ids: string[]) => void;
  onAddLocalFiles: (files: ChatLocalFileDraft[]) => void;
  onRemoveLocalFile: (id: string) => void;
  onAddLocalImages: (images: ChatAttachmentDraft[]) => void;
  onClose: () => void;
}

const IMAGE_EXT_RE = /\.(png|jpe?g|webp)$/i;
const PDF_EXT_RE = /\.pdf$/i;
const TEXT_EXT_RE =
  /\.(txt|md|markdown|tex|bib|py|ts|tsx|js|jsx|mjs|cjs|json|csv|tsv|yaml|yml|toml|ini|xml|html?|css|scss|c|cc|cpp|h|hpp|java|rs|go|m|sh|bat|ps1|sql|log)$/i;
const IGNORED_FOLDER_SEGMENT_RE =
  /(^|\/)(\.git|\.svn|\.hg|node_modules|dist|build|__pycache__|\.venv|venv|\.next|\.cache|\.DS_Store)(\/|$)/i;
const MAX_IMAGE_EDGE = 1600;
const MAX_TEXT_FILE_BYTES = 2 * 1024 * 1024;
const MAX_PDF_FILE_BYTES = 10 * 1024 * 1024;

function isAppleTouchDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent;
  if (/iPad|iPhone|iPod/i.test(ua)) return true;
  return navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1;
}

function getRelativePath(file: File): string {
  const rel = Reflect.get(file, 'webkitRelativePath');
  return typeof rel === 'string' && rel.trim() ? rel.trim() : file.name;
}

function compressImageToDataUrl(file: File): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        const scale = Math.min(1, MAX_IMAGE_EDGE / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
        const width = Math.max(1, Math.round(img.naturalWidth * scale));
        const height = Math.max(1, Math.round(img.naturalHeight * scale));
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          throw new Error('浏览器不支持图片处理');
        }
        ctx.drawImage(img, 0, 0, width, height);
        const preferPng = file.type === 'image/png' && file.size <= 350 * 1024;
        const dataUrl = preferPng
          ? canvas.toDataURL('image/png')
          : canvas.toDataURL('image/jpeg', 0.86);
        resolve(dataUrl);
      } catch (err: unknown) {
        reject(err instanceof Error ? err : new Error('图片压缩失败'));
      } finally {
        URL.revokeObjectURL(objectUrl);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error(`无法读取图片「${file.name}」`));
    };
    img.src = objectUrl;
  });
}

export function ChatContextPickerModal({
  currentPaperId,
  currentPage,
  papers,
  selectedPaperIds,
  localFiles,
  imageAttachmentsCount,
  maxImageAttachments,
  onChangeSelectedPaperIds,
  onAddLocalFiles,
  onRemoveLocalFile,
  onAddLocalImages,
  onClose,
}: ChatContextPickerModalProps) {
  const [tab, setTab] = useState<PickerTab>('library');
  const [search, setSearch] = useState('');
  const [processing, setProcessing] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const appleTouch = useMemo(() => isAppleTouchDevice(), []);

  useEffect(() => {
    const folderEl = folderInputRef.current;
    if (folderEl) {
      folderEl.setAttribute('webkitdirectory', '');
      folderEl.setAttribute('directory', '');
    }
  }, [tab]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, [onClose]);

  const selectablePapers = useMemo(
    () => papers.filter((p) => p.id !== currentPaperId),
    [papers, currentPaperId],
  );

  const selectedSet = useMemo(() => new Set(selectedPaperIds), [selectedPaperIds]);

  const folderGroups = useMemo(() => {
    const map = new Map<string, PaperSummary[]>();
    for (const p of selectablePapers) {
      const key = p.group_name.trim() || '未分组';
      const bucket = map.get(key);
      if (bucket) {
        bucket.push(p);
      } else {
        map.set(key, [p]);
      }
    }
    return Array.from(map.entries())
      .map(([name, items]) => ({ name, items }))
      .sort((a, b) => {
        if (a.name === '未分组') return 1;
        if (b.name === '未分组') return -1;
        return b.items.length - a.items.length || a.name.localeCompare(b.name, 'zh-CN');
      });
  }, [selectablePapers]);

  const filteredPapers = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return selectablePapers;
    return selectablePapers.filter((p) => {
      const hay = `${p.title} ${p.group_name} ${p.tags.join(' ')}`.toLowerCase();
      return hay.includes(q);
    });
  }, [search, selectablePapers]);

  const togglePaper = (paperId: string) => {
    setErrorMsg('');
    setStatusMsg('');
    if (selectedSet.has(paperId)) {
      onChangeSelectedPaperIds(selectedPaperIds.filter((id) => id !== paperId));
      return;
    }
    if (selectedPaperIds.length >= MAX_CHAT_CONTEXT_PAPERS) {
      setErrorMsg(`单轮最多附加 ${MAX_CHAT_CONTEXT_PAPERS} 篇文库论文，以避免超出上下文预算。`);
      return;
    }
    onChangeSelectedPaperIds([...selectedPaperIds, paperId]);
  };

  const toggleGroup = (items: PaperSummary[]) => {
    setErrorMsg('');
    setStatusMsg('');
    const groupIds = items.map((p) => p.id);
    const allSelected = groupIds.every((id) => selectedSet.has(id));
    if (allSelected) {
      const drop = new Set(groupIds);
      onChangeSelectedPaperIds(selectedPaperIds.filter((id) => !drop.has(id)));
      return;
    }
    const next = [...selectedPaperIds];
    let skipped = 0;
    for (const id of groupIds) {
      if (next.includes(id)) continue;
      if (next.length >= MAX_CHAT_CONTEXT_PAPERS) {
        skipped += 1;
        continue;
      }
      next.push(id);
    }
    onChangeSelectedPaperIds(next);
    if (skipped > 0) {
      setErrorMsg(
        `已选中该分组前 ${groupIds.length - skipped} 篇（单轮上限 ${MAX_CHAT_CONTEXT_PAPERS} 篇，其余 ${skipped} 篇未勾选）。`,
      );
    }
  };

  const processSelectedFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    setProcessing(true);
    setErrorMsg('');
    setStatusMsg('');

    const rawFiles = Array.from(fileList);
    const existingTextChars = localFiles.reduce((acc, f) => acc + f.content_text.length, 0);
    let usedTextChars = existingTextChars;
    let remainingTextSlots = Math.max(0, MAX_CHAT_LOCAL_FILES - localFiles.length);
    let remainingImageSlots = Math.max(0, maxImageAttachments - imageAttachmentsCount);

    const nextTextFiles: ChatLocalFileDraft[] = [];
    const nextImages: ChatAttachmentDraft[] = [];
    const skippedReasons: string[] = [];

    try {
      for (const file of rawFiles) {
        const relPath = getRelativePath(file);
        if (IGNORED_FOLDER_SEGMENT_RE.test(relPath)) {
          continue;
        }
        const isImage = file.type.startsWith('image/') || IMAGE_EXT_RE.test(file.name);
        const isPdf = file.type === 'application/pdf' || PDF_EXT_RE.test(file.name);
        const isText = file.type.startsWith('text/') || TEXT_EXT_RE.test(file.name);

        if (isImage) {
          if (remainingImageSlots <= 0) {
            skippedReasons.push(`${file.name}（图片已达 ${maxImageAttachments} 张上限）`);
            continue;
          }
          try {
            const dataUrl = await compressImageToDataUrl(file);
            nextImages.push({
              id: `local_img_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
              page_num: currentPage,
              quote_text: `[本地图片] ${relPath}`,
              image_data_url: dataUrl,
              preview_url: dataUrl,
            });
            remainingImageSlots -= 1;
          } catch (err: unknown) {
            skippedReasons.push(`${file.name}（${errorText(err)}）`);
          }
          continue;
        }

        if (isPdf) {
          if (remainingTextSlots <= 0) {
            skippedReasons.push(`${file.name}（本地文件已达 ${MAX_CHAT_LOCAL_FILES} 个上限）`);
            continue;
          }
          if (file.size > MAX_PDF_FILE_BYTES) {
            skippedReasons.push(`${file.name}（超过 10MB 上限）`);
            continue;
          }
          try {
            const extracted = await extractLocalFileForChat(file);
            const room = MAX_CHAT_LOCAL_FILES_TOTAL_CHARS - usedTextChars;
            if (room < 120) {
              skippedReasons.push(`${file.name}（本轮本地文本总字数已达上限）`);
              continue;
            }
            const clipped =
              extracted.content_text.length > room
                ? `${extracted.content_text.slice(0, room - 1).trimEnd()}…`
                : extracted.content_text;
            usedTextChars += clipped.length;
            remainingTextSlots -= 1;
            nextTextFiles.push({
              id: `local_pdf_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
              name: extracted.name,
              relative_path: relPath,
              content_text: clipped,
              char_count: clipped.length,
              page_count: extracted.page_count,
              truncated: extracted.truncated || clipped.length < extracted.content_text.length,
            });
          } catch (err: unknown) {
            skippedReasons.push(`${file.name}（${errorText(err)}）`);
          }
          continue;
        }

        if (isText) {
          if (remainingTextSlots <= 0) {
            skippedReasons.push(`${file.name}（本地文件已达 ${MAX_CHAT_LOCAL_FILES} 个上限）`);
            continue;
          }
          if (file.size > MAX_TEXT_FILE_BYTES) {
            skippedReasons.push(`${file.name}（文本体积超过 2MB）`);
            continue;
          }
          try {
            const rawText = (await file.text()).replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
            if (!rawText) {
              skippedReasons.push(`${file.name}（空文件）`);
              continue;
            }
            const room = Math.min(
              MAX_CHAT_LOCAL_FILE_CHARS,
              MAX_CHAT_LOCAL_FILES_TOTAL_CHARS - usedTextChars,
            );
            if (room < 80) {
              skippedReasons.push(`${file.name}（本轮本地文本总字数已达上限）`);
              continue;
            }
            const truncated = rawText.length > room;
            const clipped = truncated ? `${rawText.slice(0, room - 1).trimEnd()}…` : rawText;
            usedTextChars += clipped.length;
            remainingTextSlots -= 1;
            nextTextFiles.push({
              id: `local_txt_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
              name: file.name,
              relative_path: relPath,
              content_text: clipped,
              char_count: clipped.length,
              page_count: null,
              truncated,
            });
          } catch (err: unknown) {
            skippedReasons.push(`${file.name}（${errorText(err)}）`);
          }
          continue;
        }

        skippedReasons.push(`${file.name}（暂不支持该格式）`);
      }

      if (nextTextFiles.length > 0) {
        onAddLocalFiles(nextTextFiles);
      }
      if (nextImages.length > 0) {
        onAddLocalImages(nextImages);
      }

      const addedCount = nextTextFiles.length + nextImages.length;
      if (addedCount > 0) {
        setStatusMsg(
          `已添加 ${addedCount} 个文件` +
            (skippedReasons.length > 0 ? `，另有 ${skippedReasons.length} 个跳过` : ''),
        );
      }
      if (skippedReasons.length > 0) {
        setErrorMsg(`已跳过：${skippedReasons.slice(0, 3).join('；')}${skippedReasons.length > 3 ? '…' : ''}`);
      }
    } finally {
      setProcessing(false);
    }
  };

  const handleInputChange = (e: ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    void processSelectedFiles(files).finally(() => {
      e.target.value = '';
    });
  };

  const totalLocalChars = localFiles.reduce((acc, f) => acc + f.content_text.length, 0);

  return (
    <div
      className="pl-chat-picker-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="添加参考文件或文件夹"
      onClick={onClose}
    >
      <div className="pl-chat-picker-modal" onClick={(e) => e.stopPropagation()}>
        <div className="pl-chat-picker-head">
          <strong>添加参考文件 / 文件夹</strong>
          <button
            type="button"
            className="pl-icon-btn pl-chat-picker-close"
            onClick={onClose}
            aria-label="关闭添加对话框"
          >
            <X size={14} />
          </button>
        </div>

        <div className="pl-chat-picker-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'library'}
            className={`pl-chat-picker-tab${tab === 'library' ? ' is-active' : ''}`}
            onClick={() => setTab('library')}
          >
            <Folder size={13} />
            <span>文库论文 / 分组</span>
            {selectedPaperIds.length > 0 && (
              <span className="pl-chat-picker-badge">{selectedPaperIds.length}</span>
            )}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'local'}
            className={`pl-chat-picker-tab${tab === 'local' ? ' is-active' : ''}`}
            onClick={() => setTab('local')}
          >
            <Upload size={13} />
            <span>本地文件 / 文件夹</span>
            {localFiles.length > 0 && (
              <span className="pl-chat-picker-badge">{localFiles.length}</span>
            )}
          </button>
        </div>

        <div className="pl-chat-picker-body">
          {tab === 'library' ? (
            <>
              <div className="pl-chat-picker-search">
                <Search size={13} />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="搜索论文标题、分组或标签…"
                  aria-label="搜索文库论文"
                />
              </div>

              {folderGroups.length > 0 && !search.trim() && (
                <div className="pl-chat-picker-groups">
                  <div className="pl-chat-picker-section-title">按分组（文件夹）勾选</div>
                  <div className="pl-chat-picker-group-pills">
                    {folderGroups.map((g) => {
                      const pickedInGroup = g.items.filter((p) => selectedSet.has(p.id)).length;
                      const allPicked = pickedInGroup > 0 && pickedInGroup === g.items.length;
                      return (
                        <button
                          key={g.name}
                          type="button"
                          className={`pl-chat-picker-group-pill${allPicked ? ' is-selected' : pickedInGroup > 0 ? ' is-partial' : ''}`}
                          onClick={() => toggleGroup(g.items)}
                        >
                          <FolderOpen size={12} />
                          <span>{g.name}</span>
                          <small>
                            {pickedInGroup > 0 ? `${pickedInGroup}/` : ''}
                            {g.items.length}
                          </small>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              <div className="pl-chat-picker-section-title">
                文库论文（已选 {selectedPaperIds.length}/{MAX_CHAT_CONTEXT_PAPERS}，当前论文已默认在上下文中）
              </div>

              {filteredPapers.length === 0 ? (
                <p className="pl-chat-picker-empty">
                  {selectablePapers.length === 0
                    ? '论文库中暂无其他论文可附加。'
                    : '未找到匹配的论文，请更换关键词。'}
                </p>
              ) : (
                <div className="pl-chat-picker-list">
                  {filteredPapers.map((p) => {
                    const checked = selectedSet.has(p.id);
                    return (
                      <button
                        key={p.id}
                        type="button"
                        className={`pl-chat-picker-row${checked ? ' is-selected' : ''}`}
                        onClick={() => togglePaper(p.id)}
                      >
                        <span className={`pl-chat-picker-check${checked ? ' is-checked' : ''}`}>
                          {checked && <Check size={11} />}
                        </span>
                        <span className="pl-chat-picker-row-main">
                          <span className="pl-chat-picker-row-title">{p.title}</span>
                          <span className="pl-chat-picker-row-meta">
                            {p.page_count} 页{p.group_name ? ` · ${p.group_name}` : ''}
                          </span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </>
          ) : (
            <div className="pl-chat-picker-local">
              <div className="pl-chat-picker-upload-row">
                <button
                  type="button"
                  className="pl-small pl-chat-picker-upload-btn"
                  disabled={processing}
                  onClick={() => fileInputRef.current?.click()}
                >
                  {processing ? <Loader2 size={14} className="spin" /> : <FileText size={14} />}
                  <span>选择文件（PDF / 图片 / 文本代码）</span>
                </button>
                <button
                  type="button"
                  className="pl-small pl-chat-picker-upload-btn"
                  disabled={processing || appleTouch}
                  title={
                    appleTouch
                      ? 'iPadOS Safari 浏览器限制选择本地文件夹，请用左侧「选择文件」多选'
                      : '扫描文件夹内的 PDF、图片与文本代码'
                  }
                  onClick={() => folderInputRef.current?.click()}
                >
                  <FolderOpen size={14} />
                  <span>{appleTouch ? '选择文件夹（仅桌面端）' : '选择文件夹'}</span>
                </button>
              </div>

              <input
                ref={fileInputRef}
                type="file"
                multiple
                hidden
                accept=".pdf,.png,.jpg,.jpeg,.webp,.txt,.md,.tex,.bib,.py,.ts,.tsx,.js,.jsx,.json,.csv,.yaml,.yml,.xml,.html,.css,.c,.cpp,.h,.java,.m,.sh,.sql"
                onChange={handleInputChange}
              />
              <input
                ref={folderInputRef}
                type="file"
                multiple
                hidden
                onChange={handleInputChange}
              />

              <p className="pl-chat-picker-local-hint">
                本地 PDF 仅在内存提取纯文本供本轮参考，绝不写入论文库；图片复用视觉通道（最多 {maxImageAttachments} 张），文本/PDF 最多 {MAX_CHAT_LOCAL_FILES} 个（累计上限 {Math.round(MAX_CHAT_LOCAL_FILES_TOTAL_CHARS / 1000)}k 字）。
              </p>

              {localFiles.length > 0 && (
                <div className="pl-chat-picker-local-list">
                  <div className="pl-chat-picker-section-title">
                    已选本地文本/PDF（{localFiles.length}/{MAX_CHAT_LOCAL_FILES} · {totalLocalChars.toLocaleString()} 字）
                  </div>
                  {localFiles.map((lf) => (
                    <div key={lf.id} className="pl-chat-picker-local-item">
                      <FileCode2 size={13} className="pl-chat-picker-local-icon" />
                      <div className="pl-chat-picker-local-info">
                        <span className="pl-chat-picker-local-name">{lf.relative_path || lf.name}</span>
                        <span className="pl-chat-picker-local-meta">
                          {lf.page_count ? `${lf.page_count} 页 · ` : ''}
                          {lf.char_count.toLocaleString()} 字
                          {lf.truncated ? '（已按预算节选）' : ''}
                        </span>
                      </div>
                      <button
                        type="button"
                        className="pl-icon-btn"
                        aria-label={`移除 ${lf.name}`}
                        onClick={() => onRemoveLocalFile(lf.id)}
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {imageAttachmentsCount > 0 && (
                <p className="pl-chat-picker-img-note">
                  <ImageIcon size={12} />
                  <span>当前已附加 {imageAttachmentsCount} 张图片/圈选（可在输入框上方预览或移除）。</span>
                </p>
              )}
            </div>
          )}

          {statusMsg && <p className="pl-chat-picker-status">{statusMsg}</p>}
          {errorMsg && <p className="pl-chat-picker-error">{errorMsg}</p>}
        </div>

        <div className="pl-chat-picker-foot">
          <span className="pl-chat-picker-summary">
            已附：{selectedPaperIds.length} 篇文库论文 · {localFiles.length} 个本地文件
          </span>
          <button type="button" className="pl-small pl-primary" onClick={onClose}>
            完成
          </button>
        </div>
      </div>
    </div>
  );
}
