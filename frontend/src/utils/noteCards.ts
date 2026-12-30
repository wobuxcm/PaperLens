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

const STANDALONE_IMAGE_LINE_RE = /^!\[[^\]]*\]\([^)\s]+\)$/;
const HAS_BLOCK_MATH_OR_IMAGE_RE = /\$\$[\s\S]*?\$\$|\\\[[\s\S]*?\\\]|!\[[^\]]*\]\([^)\s]+\)/;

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

function isBlockMathStart(trimmed: string): '$$' | '\\[' | null {
  if (trimmed.startsWith('$$')) {
    return '$$';
  }
  if (trimmed.startsWith('\\[')) {
    return '\\[';
  }
  return null;
}

function getBlockMathClose(openDelim: '$$' | '\\['): '$$' | '\\]' {
  return openDelim === '$$' ? '$$' : '\\]';
}

type StructuredUnit =
  | { kind: 'text'; text: string }
  | { kind: 'math'; lines: string[] }
  | { kind: 'image'; text: string };

/**
 * Split multi-line note text into logical units while keeping multi-line `$$...$$` / `\[...\]`
 * display math blocks and `![alt](url)` image lines intact (never flattening or bullet-splitting them).
 */
function splitPreservingMathAndImages(raw: string): StructuredUnit[] {
  const lines = raw.replace(/\r\n?/g, '\n').split('\n');
  const units: StructuredUnit[] = [];
  let i = 0;

  while (i < lines.length) {
    const trimmed = (lines[i] ?? '').trim();
    if (!trimmed) {
      i += 1;
      continue;
    }

    const openDelim = isBlockMathStart(trimmed);
    if (openDelim) {
      const closeDelim = getBlockMathClose(openDelim);
      if (trimmed.endsWith(closeDelim) && trimmed.length > 4) {
        units.push({ kind: 'math', lines: [trimmed] });
        i += 1;
        continue;
      }

      const mathLines: string[] = [trimmed];
      i += 1;
      while (i < lines.length) {
        const curTrim = (lines[i] ?? '').trim();
        mathLines.push(curTrim);
        i += 1;
        if (curTrim.endsWith(closeDelim)) {
          break;
        }
      }
      units.push({ kind: 'math', lines: mathLines });
      continue;
    }

    if (STANDALONE_IMAGE_LINE_RE.test(trimmed)) {
      units.push({ kind: 'image', text: trimmed });
      i += 1;
      continue;
    }

    units.push({ kind: 'text', text: trimmed });
    i += 1;
  }

  return units;
}

function appendStructuredUnitLines(
  outLines: string[],
  unit: StructuredUnit,
  asQuote: boolean,
): void {
  const prefix = asQuote ? '  > ' : '  ';
  if (unit.kind === 'math') {
    for (const line of unit.lines) {
      outLines.push(`${prefix}${line}`);
    }
    return;
  }
  if (unit.kind === 'image') {
    outLines.push(`${prefix}${unit.text}`);
    return;
  }
  outLines.push(asQuote ? `  > ${unit.text}` : `  - ${unit.text}`);
}

function appendPreservedSourceQuote(outLines: string[], rawSource: string): void {
  const trimmed = rawSource.trim();
  if (!trimmed) {
    return;
  }
  if (!HAS_BLOCK_MATH_OR_IMAGE_RE.test(trimmed)) {
    outLines.push(`  > ${truncateText(trimmed, 280)}`);
    return;
  }

  const units = splitPreservingMathAndImages(trimmed);
  for (const unit of units) {
    if (unit.kind === 'text') {
      outLines.push(`  > ${truncateText(unit.text, 280)}`);
    } else {
      appendStructuredUnitLines(outLines, unit, true);
    }
  }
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
  const rawSource = (input.sourceText ?? '').trim();
  const rawTrans = (input.translatedText ?? '').trim();
  const sourceHasRichBlock = HAS_BLOCK_MATH_OR_IMAGE_RE.test(rawSource);
  const cleanSource = sourceHasRichBlock ? rawSource : normalizeOneLine(rawSource);
  const cleanTrans = HAS_BLOCK_MATH_OR_IMAGE_RE.test(rawTrans)
    ? rawTrans
    : normalizeOneLine(rawTrans);

  const outLines: string[] = [];

  if (cleanBullets.length > 0) {
    const firstBullet = cleanBullets[0] ?? '';
    const firstBulletIsRich = HAS_BLOCK_MATH_OR_IMAGE_RE.test(firstBullet) && firstBullet.includes('\n');
    if (firstBulletIsRich) {
      const leadHeader = thought ? `- ${tagHeader} ${normalizeOneLine(thought)}` : `- ${tagHeader}`;
      outLines.push(appendHighlightAnchor(leadHeader, input.highlightId));
      for (const unit of splitPreservingMathAndImages(firstBullet)) {
        appendStructuredUnitLines(outLines, unit, false);
      }
    } else {
      const lead = thought
        ? `${thought}（AI 提炼：${firstBullet}）`
        : firstBullet;
      outLines.push(appendHighlightAnchor(`- ${tagHeader} ${lead}`, input.highlightId));
    }

    for (let i = 1; i < cleanBullets.length; i += 1) {
      const item = cleanBullets[i] ?? '';
      if (HAS_BLOCK_MATH_OR_IMAGE_RE.test(item)) {
        for (const unit of splitPreservingMathAndImages(item)) {
          appendStructuredUnitLines(outLines, unit, false);
        }
      } else {
        outLines.push(`  - ${item}`);
      }
    }

    if (cleanSource) {
      appendPreservedSourceQuote(outLines, cleanSource);
    }
    return outLines.join('\n');
  }

  if (thought) {
    const units = splitPreservingMathAndImages(thought);
    const firstUnit = units[0];
    if (firstUnit && firstUnit.kind === 'text') {
      outLines.push(
        appendHighlightAnchor(`- ${tagHeader} ${firstUnit.text}`, input.highlightId),
      );
      for (let i = 1; i < units.length; i += 1) {
        const unit = units[i];
        if (unit) {
          appendStructuredUnitLines(outLines, unit, false);
        }
      }
    } else {
      outLines.push(appendHighlightAnchor(`- ${tagHeader}`, input.highlightId));
      for (const unit of units) {
        appendStructuredUnitLines(outLines, unit, false);
      }
    }

    if (cleanSource) {
      appendPreservedSourceQuote(outLines, cleanSource);
    }
    if (cleanTrans) {
      if (HAS_BLOCK_MATH_OR_IMAGE_RE.test(cleanTrans)) {
        outLines.push('  > 译文：');
        appendPreservedSourceQuote(outLines, cleanTrans);
      } else {
        outLines.push(`  > 译文：${truncateText(cleanTrans, 240)}`);
      }
    }
    return outLines.join('\n');
  }

  // Zero-typing excerpt mode: promote concise translation or source onto main bullet line
  if (cleanTrans) {
    if (HAS_BLOCK_MATH_OR_IMAGE_RE.test(cleanTrans)) {
      const transUnits = splitPreservingMathAndImages(cleanTrans);
      const firstTrans = transUnits[0];
      if (firstTrans && firstTrans.kind === 'text') {
        outLines.push(
          appendHighlightAnchor(`- ${tagHeader} ${truncateText(firstTrans.text, 180)}`, input.highlightId),
        );
        for (let i = 1; i < transUnits.length; i += 1) {
          const u = transUnits[i];
          if (u) {
            appendStructuredUnitLines(outLines, u, false);
          }
        }
      } else {
        outLines.push(appendHighlightAnchor(`- ${tagHeader}`, input.highlightId));
        for (const u of transUnits) {
          appendStructuredUnitLines(outLines, u, false);
        }
      }
    } else {
      outLines.push(
        appendHighlightAnchor(`- ${tagHeader} ${truncateText(cleanTrans, 180)}`, input.highlightId),
      );
    }

    if (cleanSource) {
      appendPreservedSourceQuote(outLines, cleanSource);
    }
    return outLines.join('\n');
  }

  if (cleanSource) {
    if (sourceHasRichBlock) {
      const srcUnits = splitPreservingMathAndImages(cleanSource);
      const firstSrc = srcUnits[0];
      if (firstSrc && firstSrc.kind === 'text') {
        outLines.push(
          appendHighlightAnchor(`- ${tagHeader} ${truncateText(firstSrc.text, 160)}`, input.highlightId),
        );
        for (let i = 1; i < srcUnits.length; i += 1) {
          const u = srcUnits[i];
          if (u) {
            appendStructuredUnitLines(outLines, u, false);
          }
        }
      } else {
        outLines.push(appendHighlightAnchor(`- ${tagHeader}`, input.highlightId));
        for (const u of srcUnits) {
          appendStructuredUnitLines(outLines, u, false);
        }
      }
      return outLines.join('\n');
    }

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

function collectIndentedMathBlock(
  lines: string[],
  startIndex: number,
  initialCleanLine: string,
  openDelim: '$$' | '\\[',
  stripQuotePrefix: boolean,
): { text: string; nextIndex: number } {
  const closeDelim = getBlockMathClose(openDelim);
  if (initialCleanLine.endsWith(closeDelim) && initialCleanLine.length > 4) {
    return { text: initialCleanLine, nextIndex: startIndex + 1 };
  }

  const mathLines: string[] = [initialCleanLine];
  let idx = startIndex + 1;
  while (idx < lines.length) {
    const raw = lines[idx] ?? '';
    let cur = raw.trim();
    if (stripQuotePrefix) {
      if (!cur.startsWith('>')) {
        break;
      }
      cur = cur.replace(/^>\s*/, '').trim();
    }
    mathLines.push(cur);
    idx += 1;
    if (cur.endsWith(closeDelim)) {
      break;
    }
  }
  return { text: mathLines.join('\n'), nextIndex: idx };
}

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
          const quoteContent = nextLine.replace(/^>\s*/, '').trim();
          const qMathDelim = isBlockMathStart(quoteContent);
          if (qMathDelim) {
            const collected = collectIndentedMathBlock(lines, i, quoteContent, qMathDelim, true);
            quotes.push(collected.text);
            i = collected.nextIndex;
            continue;
          }
          quotes.push(quoteContent);
        } else if (isBlockMathStart(nextLine)) {
          const openDelim = isBlockMathStart(nextLine) as '$$' | '\\[';
          const collected = collectIndentedMathBlock(lines, i, nextLine, openDelim, false);
          subBullets.push(collected.text);
          i = collected.nextIndex;
          continue;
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

    // Standalone display math block ($$...$$ or \[...\]) preserved across multiple lines
    const standaloneMathOpen = isBlockMathStart(trimmed);
    if (standaloneMathOpen) {
      const startLine = i;
      const collected = collectIndentedMathBlock(lines, i, trimmed, standaloneMathOpen, false);
      i = collected.nextIndex;
      blocks.push({
        kind: 'card',
        id: `card-${startLine}`,
        startLine,
        endLine: i - 1,
        category: sectionCategory === 'quote' ? 'method' : sectionCategory,
        pageNum: null,
        body: collected.text,
        subBullets: [],
        quotes: [],
      });
      continue;
    }

    // Standalone image line ![alt](url) preserved intact
    if (STANDALONE_IMAGE_LINE_RE.test(trimmed)) {
      const startLine = i;
      const pageHit = trimmed.match(INLINE_PAGE_RE);
      const parsedPage = pageHit && pageHit[1] ? Number(pageHit[1]) : null;
      blocks.push({
        kind: 'card',
        id: `card-${startLine}`,
        startLine,
        endLine: startLine,
        category: sectionCategory,
        pageNum: parsedPage && Number.isFinite(parsedPage) && parsedPage >= 1 ? parsedPage : null,
        body: trimmed,
        subBullets: [],
        quotes: [],
      });
      i += 1;
      continue;
    }

    // Top-level bullet entry (- ... or * ...) with optional indented quotes/sub-bullets/math/images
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
            const quoteText = cleanCont.replace(/^>\s*/, '').trim();
            const qMathDelim = isBlockMathStart(quoteText);
            if (qMathDelim) {
              const collected = collectIndentedMathBlock(lines, i, quoteText, qMathDelim, true);
              quotes.push(collected.text);
              i = collected.nextIndex;
              continue;
            }
            quotes.push(quoteText);
          } else {
            const contMathDelim = isBlockMathStart(cleanCont);
            if (contMathDelim) {
              const collected = collectIndentedMathBlock(lines, i, cleanCont, contMathDelim, false);
              subBullets.push(collected.text);
              i = collected.nextIndex;
              continue;
            }
            if (/^[-*]\s+/.test(cleanCont)) {
              const itemText = cleanCont.replace(/^[-*]\s+/, '').trim();
              const itemMathDelim = isBlockMathStart(itemText);
              if (itemMathDelim) {
                const collected = collectIndentedMathBlock(lines, i, itemText, itemMathDelim, false);
                subBullets.push(collected.text);
                i = collected.nextIndex;
                continue;
              }
              subBullets.push(itemText);
            } else {
              subBullets.push(cleanCont);
            }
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
      if (
        !cur ||
        /^#{1,4}\s+/.test(cur) ||
        /^[-*]\s+/.test(lines[i] ?? '') ||
        isBlockMathStart(cur) !== null ||
        STANDALONE_IMAGE_LINE_RE.test(cur)
      ) {
        break;
      }
      if (cur.startsWith('>')) {
        const quoteText = cur.replace(/^>\s*/, '').trim();
        const qMathDelim = isBlockMathStart(quoteText);
        if (qMathDelim) {
          const collected = collectIndentedMathBlock(lines, i, quoteText, qMathDelim, true);
          quotes.push(collected.text);
          i = collected.nextIndex;
          continue;
        }
        quotes.push(quoteText);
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

  const units = splitPreservingMathAndImages(nextBody);
  const replacement: string[] = [];
  const firstUnit = units[0];
  if (firstUnit && firstUnit.kind === 'text') {
    replacement.push(
      appendHighlightAnchor(`- ${tagHeader} ${firstUnit.text}`, card.highlightId),
    );
    for (let idx = 1; idx < units.length; idx += 1) {
      const unit = units[idx];
      if (unit) {
        appendStructuredUnitLines(replacement, unit, false);
      }
    }
  } else {
    replacement.push(appendHighlightAnchor(`- ${tagHeader}`, card.highlightId));
    for (const unit of units) {
      appendStructuredUnitLines(replacement, unit, false);
    }
  }

  for (const quote of card.quotes) {
    const qLines = quote.split(/\r?\n/);
    for (const qLine of qLines) {
      replacement.push(`  > ${qLine}`);
    }
  }

  const removeCount = Math.max(1, card.endLine - card.startLine + 1);
  lines.splice(card.startLine, removeCount, ...replacement);
  return lines.join('\n').replace(/\n{3,}/g, '\n\n');
}
