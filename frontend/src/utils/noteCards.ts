import type { NoteCategory } from '../types/paper';

export interface NoteCategoryMeta {
  key: NoteCategory;
  label: string;
}

export const NOTE_CATEGORIES: readonly NoteCategoryMeta[] = [
  { key: 'innovation', label: '创新点' },
  { key: 'method', label: '方法公式' },
  { key: 'result', label: '实验结论' },
  { key: 'question', label: '疑问' },
  { key: 'quote', label: '摘录' },
] as const;

export function getNoteCategoryLabel(category: NoteCategory): string {
  const found = NOTE_CATEGORIES.find((item) => item.key === category);
  return found ? found.label : '摘录';
}

export function inferCategoryFromLabel(rawLabel: string): NoteCategory {
  const label = rawLabel.trim();
  if (label.includes('创新') || label.includes('亮点') || label.includes('贡献')) {
    return 'innovation';
  }
  if (label.includes('方法') || label.includes('公式') || label.includes('原理') || label.includes('参数')) {
    return 'method';
  }
  if (label.includes('结论') || label.includes('结果') || label.includes('实验') || label.includes('性能')) {
    return 'result';
  }
  if (label.includes('疑问') || label.includes('局限') || label.includes('问题') || label.includes('启发')) {
    return 'question';
  }
  return 'quote';
}

export interface NoteHeadingBlock {
  kind: 'heading';
  id: string;
  startLine: number;
  endLine: number;
  level: number;
  text: string;
}

export interface NoteCardBlock {
  kind: 'card';
  id: string;
  startLine: number;
  endLine: number;
  category: NoteCategory;
  pageNum: number | null;
  highlightId?: string;
  body: string;
  subBullets: string[];
  quotes: string[];
}

export type ParsedNoteBlock = NoteHeadingBlock | NoteCardBlock;

function normalizeOneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function truncateText(text: string, maxLen: number): string {
  const clean = normalizeOneLine(text);
  if (clean.length <= maxLen) {
    return clean;
  }
  return `${clean.slice(0, maxLen - 1).trimEnd()}…`;
}

export interface FormatQuickNoteInput {
  category: NoteCategory;
  thought?: string;
  bullets?: string[];
  pageNum?: number | null;
  sourceText?: string;
  translatedText?: string;
  highlightId?: string;
  highlightColor?: string;
}

const HIGHLIGHT_ANCHOR_RE = /<!--\s*hl:([^\s>]+)\s*-->/i;

function extractHighlightAnchor(text: string): { cleanText: string; highlightId?: string } {
  const match = text.match(HIGHLIGHT_ANCHOR_RE);
  if (!match || !match[1]) {
    return { cleanText: text };
  }
  const cleanText = text.replace(HIGHLIGHT_ANCHOR_RE, '').replace(/[ \t]{2,}/g, ' ').trim();
  return { cleanText, highlightId: match[1].trim() };
}

function appendHighlightAnchor(line: string, highlightId?: string): string {
  const cleanId = (highlightId ?? '').trim();
  if (!cleanId) {
    return line;
  }
  return `${line} <!-- hl:${cleanId} -->`;
}

export function formatQuickNoteMarkdown(input: FormatQuickNoteInput): string {
  const label = getNoteCategoryLabel(input.category);
  const tagHeader =
    typeof input.pageNum === 'number' && input.pageNum >= 1
      ? `**[${label} · P.${input.pageNum}]**`
      : `**[${label}]**`;

  const thought = (input.thought ?? '').trim();
  const cleanBullets = (input.bullets ?? [])
    .map((b) => b.replace(/^[-*•]\s*/, '').trim())
    .filter((b) => b.length > 0);
  const cleanSource = normalizeOneLine(input.sourceText ?? '');
  const cleanTrans = normalizeOneLine(input.translatedText ?? '');

  const outLines: string[] = [];

  if (cleanBullets.length > 0) {
    const lead = thought
      ? `${thought}（AI 提炼：${cleanBullets[0]}）`
      : cleanBullets[0] ?? '';
    outLines.push(appendHighlightAnchor(`- ${tagHeader} ${lead}`, input.highlightId));
    for (let i = 1; i < cleanBullets.length; i += 1) {
      outLines.push(`  - ${cleanBullets[i]}`);
    }
    if (cleanSource) {
      outLines.push(`  > ${truncateText(cleanSource, 280)}`);
    }
    return outLines.join('\n');
  }

  if (thought) {
    const thoughtLines = thought
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
    outLines.push(
      appendHighlightAnchor(`- ${tagHeader} ${thoughtLines[0] ?? ''}`, input.highlightId),
    );
    for (let i = 1; i < thoughtLines.length; i += 1) {
      outLines.push(`  - ${thoughtLines[i]}`);
    }
    if (cleanSource) {
      outLines.push(`  > ${truncateText(cleanSource, 280)}`);
    }
    if (cleanTrans) {
      outLines.push(`  > 译文：${truncateText(cleanTrans, 240)}`);
    }
    return outLines.join('\n');
  }

  // Zero-typing excerpt mode: promote concise translation or source onto main bullet line
  if (cleanTrans) {
    outLines.push(
      appendHighlightAnchor(`- ${tagHeader} ${truncateText(cleanTrans, 180)}`, input.highlightId),
    );
    if (cleanSource) {
      outLines.push(`  > ${truncateText(cleanSource, 280)}`);
    }
    return outLines.join('\n');
  }

  if (cleanSource) {
    if (cleanSource.length <= 160) {
      outLines.push(appendHighlightAnchor(`- ${tagHeader} ${cleanSource}`, input.highlightId));
    } else {
      outLines.push(
        appendHighlightAnchor(`- ${tagHeader} ${truncateText(cleanSource, 140)}`, input.highlightId),
      );
      outLines.push(`  > ${truncateText(cleanSource, 320)}`);
    }
    return outLines.join('\n');
  }

  return appendHighlightAnchor(`- ${tagHeader} `, input.highlightId);
}

const STRUCTURED_TAG_RE = /^\*\*\[([^\]·•]+?)(?:\s*[·•]\s*P\.(\d+))?\]\*\*\s*(.*)$/;
const LEGACY_EXCERPT_HEADING_RE = /^###\s+摘录\s+\[([^\]]+)\]\s+\(P\.(\d+)\)\s*$/;
const INLINE_PAGE_RE = /\(?P\.(\d+)\)?/;

export function parseMarkdownToNoteBlocks(content: string): ParsedNoteBlock[] {
  if (!content.trim()) {
    return [];
  }

  const lines = content.split(/\r?\n/);
  const blocks: ParsedNoteBlock[] = [];
  let sectionCategory: NoteCategory = 'quote';
  let i = 0;

  while (i < lines.length) {
    const rawLine = lines[i] ?? '';
    const trimmed = rawLine.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // Legacy excerpt block: ### 摘录 [S001] (P.1) + quote + translation/gloss bullets
    const legacyMatch = trimmed.match(LEGACY_EXCERPT_HEADING_RE);
    if (legacyMatch) {
      const startLine = i;
      const seqLabel = legacyMatch[1] ?? '';
      const pageNum = Number(legacyMatch[2]);
      const quotes: string[] = [];
      const subBullets: string[] = [];
      let body = `句段摘录 [${seqLabel}]`;
      i += 1;

      while (i < lines.length) {
        const nextLine = (lines[i] ?? '').trim();
        if (!nextLine) {
          break;
        }
        if (/^#{1,4}\s+/.test(nextLine)) {
          break;
        }
        if (nextLine.startsWith('>')) {
          quotes.push(nextLine.replace(/^>\s*/, '').trim());
        } else if (/^[-*]\s+/.test(nextLine)) {
          const item = nextLine.replace(/^[-*]\s+/, '').trim();
          const transMatch = item.match(/^\*\*中文译文\*\*[:：]\s*(.+)$/);
          if (transMatch && transMatch[1]) {
            body = transMatch[1].trim();
          } else {
            subBullets.push(item.replace(/\*\*/g, ''));
          }
        } else {
          subBullets.push(nextLine);
        }
        i += 1;
      }

      blocks.push({
        kind: 'card',
        id: `card-${startLine}`,
        startLine,
        endLine: i - 1,
        category: 'quote',
        pageNum: Number.isFinite(pageNum) && pageNum >= 1 ? pageNum : null,
        body,
        subBullets,
        quotes,
      });
      continue;
    }

    // Standard Markdown Heading
    const headingMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch && headingMatch[1] && headingMatch[2]) {
      const level = headingMatch[1].length;
      const text = headingMatch[2].trim();
      sectionCategory = inferCategoryFromLabel(text);
      blocks.push({
        kind: 'heading',
        id: `heading-${i}`,
        startLine: i,
        endLine: i,
        level,
        text,
      });
      i += 1;
      continue;
    }

    // Top-level bullet entry (- ... or * ...) with optional indented quotes/sub-bullets
    if (/^[-*]\s+/.test(rawLine)) {
      const startLine = i;
      const firstContent = rawLine.replace(/^[-*]\s+/, '').trim();
      const firstAnchor = extractHighlightAnchor(firstContent);
      let highlightId: string | undefined = firstAnchor.highlightId;
      let category: NoteCategory = sectionCategory;
      let pageNum: number | null = null;
      let body = firstAnchor.cleanText;

      const structuredMatch = firstAnchor.cleanText.match(STRUCTURED_TAG_RE);
      if (structuredMatch) {
        category = inferCategoryFromLabel(structuredMatch[1] ?? '');
        if (structuredMatch[2]) {
          const parsedPage = Number(structuredMatch[2]);
          pageNum = Number.isFinite(parsedPage) && parsedPage >= 1 ? parsedPage : null;
        }
        body = (structuredMatch[3] ?? '').trim();
      } else {
        const pageHit = firstAnchor.cleanText.match(INLINE_PAGE_RE);
        if (pageHit && pageHit[1]) {
          const parsedPage = Number(pageHit[1]);
          pageNum = Number.isFinite(parsedPage) && parsedPage >= 1 ? parsedPage : null;
        }
      }

      const quotes: string[] = [];
      const subBullets: string[] = [];
      i += 1;

      while (i < lines.length) {
        const contRaw = lines[i] ?? '';
        if (!contRaw.trim()) {
          break;
        }
        if (/^\s{2,}/.test(contRaw)) {
          const contTrimmed = contRaw.trim();
          const contAnchor = extractHighlightAnchor(contTrimmed);
          if (!highlightId && contAnchor.highlightId) {
            highlightId = contAnchor.highlightId;
          }
          const cleanCont = contAnchor.cleanText;
          if (!cleanCont) {
            i += 1;
            continue;
          }
          if (cleanCont.startsWith('>')) {
            quotes.push(cleanCont.replace(/^>\s*/, '').trim());
          } else if (/^[-*]\s+/.test(cleanCont)) {
            subBullets.push(cleanCont.replace(/^[-*]\s+/, '').trim());
          } else {
            subBullets.push(cleanCont);
          }
          i += 1;
          continue;
        }
        break;
      }

      // Skip empty template placeholder bullets ("- ") only if they have zero text & quotes
      if (body || subBullets.length > 0 || quotes.length > 0) {
        blocks.push({
          kind: 'card',
          id: `card-${startLine}`,
          startLine,
          endLine: i - 1,
          category,
          pageNum,
          highlightId,
          body,
          subBullets,
          quotes,
        });
      }
      continue;
    }

    // Standalone blockquote or paragraph
    const startLine = i;
    const paraLines: string[] = [];
    const quotes: string[] = [];
    while (i < lines.length) {
      const cur = (lines[i] ?? '').trim();
      if (!cur || /^#{1,4}\s+/.test(cur) || /^[-*]\s+/.test(lines[i] ?? '')) {
        break;
      }
      if (cur.startsWith('>')) {
        quotes.push(cur.replace(/^>\s*/, '').trim());
      } else {
        paraLines.push(cur);
      }
      i += 1;
    }

    const joinedBody = paraLines.join(' ').trim();
    const pageHit = `${joinedBody} ${quotes.join(' ')}`.match(INLINE_PAGE_RE);
    const parsedPage = pageHit && pageHit[1] ? Number(pageHit[1]) : null;
    blocks.push({
      kind: 'card',
      id: `card-${startLine}`,
      startLine,
      endLine: i - 1,
      category: sectionCategory,
      pageNum: parsedPage && Number.isFinite(parsedPage) && parsedPage >= 1 ? parsedPage : null,
      body: joinedBody || (quotes[0] ?? ''),
      subBullets: [],
      quotes: joinedBody ? quotes : quotes.slice(1),
    });
  }

  return blocks;
}

export function deleteNoteBlockInMarkdown(content: string, block: ParsedNoteBlock): string {
  const lines = content.split(/\r?\n/);
  const removeCount = Math.max(1, block.endLine - block.startLine + 1);
  lines.splice(block.startLine, removeCount);
  return lines
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function updateNoteCardInMarkdown(
  content: string,
  card: NoteCardBlock,
  nextCategory: NoteCategory,
  nextBody: string,
): string {
  const lines = content.split(/\r?\n/);
  const label = getNoteCategoryLabel(nextCategory);
  const tagHeader =
    card.pageNum !== null ? `**[${label} · P.${card.pageNum}]**` : `**[${label}]**`;

  const bodyLines = nextBody
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  const replacement: string[] = [
    appendHighlightAnchor(`- ${tagHeader} ${bodyLines[0] ?? ''}`, card.highlightId),
  ];
  for (let idx = 1; idx < bodyLines.length; idx += 1) {
    replacement.push(`  - ${bodyLines[idx]}`);
  }
  for (const quote of card.quotes) {
    replacement.push(`  > ${quote}`);
  }

  const removeCount = Math.max(1, card.endLine - card.startLine + 1);
  lines.splice(card.startLine, removeCount, ...replacement);
  return lines.join('\n').replace(/\n{3,}/g, '\n\n');
}
