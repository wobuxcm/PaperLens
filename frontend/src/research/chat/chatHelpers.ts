import {
  pageImage,
  type ChatAttachmentDraft,
  type ThinkingEffort,
  type ToolTarget,
} from '../api';
import type { RenderMarkdownOptions } from '../../utils/markdown';

export interface SlashCommandDef {
  id: 'compact' | 'new' | 'summary' | 'latex' | 'note' | 'profile' | 'clear';
  cmd: string;
  label: string;
  desc: string;
}

export const SLASH_COMMANDS: readonly SlashCommandDef[] = [
  {
    id: 'compact',
    cmd: '/compact',
    label: '压缩上下文',
    desc: '将此前冗长问答与旧截图浓缩为摘要，省 Token 不断思路',
  },
  {
    id: 'new',
    cmd: '/new',
    label: '新开对话',
    desc: '开启空白新会话，清空历史轮次并保留整篇论文上下文',
  },
  {
    id: 'summary',
    cmd: '/summary',
    label: '总结全文',
    desc: '梳理核心痛点、方法框架、关键创新与实验结论',
  },
  {
    id: 'latex',
    cmd: '/latex',
    label: '提取 LaTeX / 表格',
    desc: '将当前圈选的公式或表格转为干净可复制的 LaTeX / Markdown',
  },
  {
    id: 'note',
    cmd: '/note',
    label: '存入精读笔记',
    desc: '将最近一条 AI 回答一键记入右侧精读笔记并带页码锚点',
  },
  {
    id: 'profile',
    cmd: '/profile',
    label: '个人阅读画像',
    desc: '编辑全库跨论文生效的个人研究背景与回答偏好',
  },
  {
    id: 'clear',
    cmd: '/clear',
    label: '清空当前对话',
    desc: '删除当前会话记录并重置为空白会话',
  },
];

export const ATTACHMENT_QUICK_PROMPTS: ReadonlyArray<{ label: string; prompt: string }> = [
  { label: '解释这段', prompt: '请结合整篇论文，清晰解释我圈选的这段内容。' },
  { label: '推导公式', prompt: '请结合前文符号定义，逐步推导并解释圈选中的公式与物理含义。' },
  { label: '转 LaTeX', prompt: '请将圈选中的公式或表格准确提取为干净可复制的 LaTeX / Markdown。' },
  { label: '结合全文', prompt: '请说明圈选内容与本文核心方法、实验结论之间的联系。' },
];

export const MAX_ATTACHMENTS = 3;
export const THINKING_EFFORT_STORAGE_KEY = 'paperlens.chat.thinkingEffort';

export interface ThinkingEffortOption {
  value: ThinkingEffort;
  shortLabel: string;
  label: string;
  desc: string;
}

export const THINKING_EFFORT_OPTIONS: readonly ThinkingEffortOption[] = [
  { value: 'off', shortLabel: '关', label: '关 · 极速', desc: '关闭深度思考，直出答案最快' },
  { value: 'low', shortLabel: '轻', label: '轻', desc: '轻度推理，兼顾速度与条理' },
  { value: 'medium', shortLabel: '中', label: '中 · 推荐', desc: '均衡深度思考与响应耗时' },
  { value: 'high', shortLabel: '深', label: '深 · 推导', desc: '深入推导公式与多步论证' },
];

export type ChatMarkdownOptions = RenderMarkdownOptions & {
  onPageCiteClick?: (pageNum: number) => void;
  maxPageCount?: number;
};

export interface ChatToolStep {
  id: string;
  tool: string;
  label: string;
  status: 'running' | 'done' | 'error';
  round: number;
}

export function isThinkingEffort(value: unknown): value is ThinkingEffort {
  return value === 'off' || value === 'low' || value === 'medium' || value === 'high';
}

export function readStoredThinkingEffort(): ThinkingEffort {
  try {
    const raw = window.localStorage.getItem(THINKING_EFFORT_STORAGE_KEY);
    if (isThinkingEffort(raw)) {
      return raw;
    }
  } catch {
    // Ignore storage read errors
  }
  return 'medium';
}

export function formatShortTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const now = new Date();
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  if (
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate()
  ) {
    return `${hh}:${mm}`;
  }
  return `${date.getMonth() + 1}/${date.getDate()} ${hh}:${mm}`;
}

export function extractCitedPages(markdown: string, pageCount: number): number[] {
  const found: number[] = [];
  const seen = new Set<number>();
  const re = /\bP\.(\d{1,4})\b/g;
  let match: RegExpExecArray | null = re.exec(markdown);
  while (match !== null) {
    const num = Number(match[1]);
    if (Number.isInteger(num) && num >= 1 && num <= pageCount && !seen.has(num)) {
      seen.add(num);
      found.push(num);
      if (found.length >= 8) break;
    }
    match = re.exec(markdown);
  }
  return found;
}

export function buildAttachmentFromTarget(
  paperId: string,
  target: ToolTarget,
  fallbackPage: number,
): ChatAttachmentDraft | null {
  const pageNum = Math.max(1, target.draft?.pageNum ?? fallbackPage);
  const quoteText = (target.draft?.sourceText ?? '').trim();
  const hasImage = Boolean(target.annotatedImageUrl);
  const hasBox = Boolean(target.box);
  if (!hasImage && !hasBox && !quoteText) {
    return null;
  }
  const previewUrl =
    target.annotatedImageUrl ||
    (target.box ? pageImage(paperId, pageNum, target.box) : null);
  return {
    id: `att_${target.attachmentNonce ?? Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    page_num: pageNum,
    quote_text: quoteText.slice(0, 4000),
    bbox: target.box ?? null,
    seq_id: target.draft?.seqId ?? null,
    image_data_url: target.annotatedImageUrl ?? null,
    preview_url: previewUrl,
  };
}
