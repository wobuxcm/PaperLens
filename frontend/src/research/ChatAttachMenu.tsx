import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { Folder, Loader2, Paperclip, Plus } from 'lucide-react';
import {
  errorText,
  extractLocalFileForChat,
  MAX_CHAT_LOCAL_FILES,
  MAX_CHAT_LOCAL_FILE_CHARS,
  MAX_CHAT_LOCAL_FILES_TOTAL_CHARS,
  type ChatAttachmentDraft,
  type ChatLocalFileDraft,
} from './api';

interface ChatAttachMenuProps {
  currentPage: number;
  disabled: boolean;
  localFiles: ChatLocalFileDraft[];
  imageAttachmentsCount: number;
  maxImageAttachments: number;
  onBeforeOpen?: () => void;
  onAddLocalFiles: (files: ChatLocalFileDraft[]) => void;
  onAddLocalImages: (images: ChatAttachmentDraft[]) => void;
  onNotice?: (message: string) => void;
  onError?: (message: string) => void;
}

const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|bmp|heic|heif)$/i;
const PDF_EXT_RE = /\.pdf$/i;
const TEXT_EXT_RE =
  /\.(txt|md|markdown|tex|bib|py|ts|tsx|js|jsx|mjs|cjs|json|csv|tsv|yaml|yml|toml|ini|xml|html?|css|scss|c|cc|cpp|h|hpp|java|rs|go|m|sh|bat|ps1|sql|log)$/i;
const IGNORED_FOLDER_SEGMENT_RE =
  /(^|\/)(\.git|\.svn|\.hg|node_modules|dist|build|__pycache__|\.venv|venv|\.next|\.cache|\.DS_Store)(\/|$)/i;
const MAX_IMAGE_EDGE = 1600;
const MAX_TEXT_FILE_BYTES = 2 * 1024 * 1024;
const MAX_PDF_FILE_BYTES = 10 * 1024 * 1024;

const FILE_ACCEPT =
  'image/*,.pdf,.png,.jpg,.jpeg,.webp,.txt,.md,.markdown,.tex,.bib,.py,.ts,.tsx,.js,.jsx,.mjs,.cjs,.json,.csv,.tsv,.yaml,.yml,.toml,.ini,.xml,.html,.htm,.css,.scss,.c,.cc,.cpp,.h,.hpp,.java,.rs,.go,.m,.sh,.bat,.ps1,.sql,.log';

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
        const scale = Math.min(
          1,
          MAX_IMAGE_EDGE / Math.max(img.naturalWidth || 1, img.naturalHeight || 1),
        );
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

export function ChatAttachMenu({
  currentPage,
  disabled,
  localFiles,
  imageAttachmentsCount,
  maxImageAttachments,
  onBeforeOpen,
  onAddLocalFiles,
  onAddLocalImages,
  onNotice,
  onError,
}: ChatAttachMenuProps) {
  const [open, setOpen] = useState(false);
  const [processing, setProcessing] = useState(false);

  const wrapRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const appleTouch = useMemo(() => isAppleTouchDevice(), []);

  useEffect(() => {
    const folderEl = folderInputRef.current;
    if (folderEl) {
      folderEl.setAttribute('webkitdirectory', '');
      folderEl.setAttribute('directory', '');
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target;
      if (target instanceof Node && wrapRef.current && !wrapRef.current.contains(target)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open]);

  const processSelectedFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    setProcessing(true);
    onError?.('');

    const rawFiles = Array.from(fileList);
    let usedTextChars = localFiles.reduce((acc, f) => acc + f.content_text.length, 0);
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
      if (addedCount > 0 && skippedReasons.length > 0) {
        onNotice?.(
          `已添加 ${addedCount} 个文件，另有 ${skippedReasons.length} 个跳过：${skippedReasons
            .slice(0, 2)
            .join('；')}${skippedReasons.length > 2 ? '…' : ''}`,
        );
      } else if (addedCount === 0 && skippedReasons.length > 0) {
        onError?.(
          `未能添加文件：${skippedReasons.slice(0, 3).join('；')}${
            skippedReasons.length > 3 ? '…' : ''
          }`,
        );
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

  const handlePickFiles = () => {
    setOpen(false);
    fileInputRef.current?.click();
  };

  const handlePickFolder = () => {
    if (appleTouch) return;
    setOpen(false);
    folderInputRef.current?.click();
  };

  const hasLocalFiles = localFiles.length > 0;

  return (
    <div ref={wrapRef} className="pl-chat-attach-wrap">
      <button
        type="button"
        className={`pl-chat-attach-trigger${open ? ' is-open' : ''}${
          hasLocalFiles ? ' has-items' : ''
        }`}
        disabled={disabled || processing}
        title={processing ? '正在解析本地文件…' : '添加本地文件或文件夹'}
        aria-label="添加本地文件或文件夹"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => {
          if (!open) onBeforeOpen?.();
          setOpen((prev) => !prev);
        }}
      >
        {processing ? <Loader2 size={15} className="spin" /> : <Plus size={15} />}
      </button>

      {open && (
        <div
          className="pl-chat-attach-menu"
          role="menu"
          aria-label="添加本地文件或文件夹"
        >
          <div className="pl-chat-attach-menu-title">添加上下文</div>
          <button
            type="button"
            role="menuitem"
            className="pl-chat-attach-menu-item"
            title="支持图片、PDF、文本与代码文件（仅本轮临时参考，不入库）"
            onClick={handlePickFiles}
          >
            <Paperclip size={15} className="pl-chat-attach-menu-icon" />
            <span className="pl-chat-attach-menu-label">文件</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="pl-chat-attach-menu-item"
            disabled={appleTouch}
            title={
              appleTouch
                ? 'iPadOS 浏览器限制选择本地文件夹，请用上方「文件」多选'
                : '批量导入文件夹内的 PDF、图片与文本代码'
            }
            onClick={handlePickFolder}
          >
            <Folder size={15} className="pl-chat-attach-menu-icon" />
            <span className="pl-chat-attach-menu-label">文件夹</span>
            {appleTouch && <span className="pl-chat-attach-menu-tag">仅桌面端</span>}
          </button>
        </div>
      )}

      <input
        ref={fileInputRef}
        type="file"
        multiple
        hidden
        className="hidden-file-input"
        style={{ display: 'none' }}
        tabIndex={-1}
        aria-hidden="true"
        accept={FILE_ACCEPT}
        onChange={handleInputChange}
      />
      <input
        ref={folderInputRef}
        type="file"
        multiple
        hidden
        className="hidden-file-input"
        style={{ display: 'none' }}
        tabIndex={-1}
        aria-hidden="true"
        onChange={handleInputChange}
      />
    </div>
  );
}
