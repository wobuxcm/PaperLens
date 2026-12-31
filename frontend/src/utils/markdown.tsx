import React from 'react';
import { MathText } from '../research/MathContent';

export type ImageClickHandler = (src: string, alt: string) => void;
export type PageCitationClickHandler = (pageNum: number) => void;

export interface RenderMarkdownOptions {
  onImageClick?: ImageClickHandler;
  onPageCiteClick?: PageCitationClickHandler;
  maxPageCount?: number;
}

export interface AcademicMarkdownProps {
  content: string;
  className?: string;
  onImageClick?: ImageClickHandler;
  onPageCiteClick?: PageCitationClickHandler;
  maxPageCount?: number;
}

export interface InlineRichTextProps {
  text: string;
  onImageClick?: ImageClickHandler;
  onPageCiteClick?: PageCitationClickHandler;
  maxPageCount?: number;
}

type ProtectedToken =
  | { kind: 'code'; content: string }
  | { kind: 'math-inline'; raw: string }
  | { kind: 'math-block'; raw: string }
  | { kind: 'literal'; text: string };

const SAFE_INTERNAL_IMAGE_RE = /^\/(?:api|data)\/[^\s<>"'`\\]+$/;
const SAFE_DATA_IMAGE_RE = /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/i;
const PLACEHOLDER_SPLIT_RE = /\u0000PLM(\d+)\u0000/g;
const HTML_COMMENT_RE = /<!--[\s\S]*?-->/g;
const INLINE_MATH_HINT_RE = /[\\^_=+\-*/<>α-ωΑ-Ω\u2200-\u22FF]/;
const CURRENCY_TEXT_RE = /^\d[\d,.]*\s+[A-Za-z]{2,}/;
const INLINE_PAGE_CITE_BLOCK_RE =
  /\[([Pp]\.\s*\d+(?:[ \t]*[·•・][ \t]*[A-Za-z]+\d+(?:[ \t]*[-–—~][ \t]*[A-Za-z]*\d+)?)?(?:[ \t]*(?:[,，、]|[-–—~])[ \t]*[Pp]\.\s*\d+(?:[ \t]*[·•・][ \t]*[A-Za-z]+\d+(?:[ \t]*[-–—~][ \t]*[A-Za-z]*\d+)?)?)*)\]/g;
const INLINE_PAGE_CITE_ITEM_RE =
  /[Pp]\.\s*(\d+)(?:[ \t]*[·•・][ \t]*([A-Za-z]+\d+(?:[ \t]*[-–—~][ \t]*[A-Za-z]*\d+)?))?/g;
const CROSS_PAPER_TITLE_PREFIX_RE = /》[*_~ \t\u00a0]*$/;

/**
 * Whitelist-only image URL validator to prevent external tracking leaks and XSS.
 * Permits only same-origin `/api/...`, `/data/...`, and raster `data:image/(png|jpeg|webp|gif);base64,...`.
 */
export function isSafeImageUrl(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed) {
    return false;
  }
  if (SAFE_DATA_IMAGE_RE.test(trimmed)) {
    return true;
  }
  if (SAFE_INTERNAL_IMAGE_RE.test(trimmed)) {
    // Reject parent directory traversal segments for defense in depth
    if (/(?:^|\/)\.\.(?:\/|$)/.test(trimmed)) {
      return false;
    }
    return true;
  }
  return false;
}

function isEscaped(source: string, index: number): boolean {
  let slashCount = 0;
  let pos = index - 1;
  while (pos >= 0 && source[pos] === '\\') {
    slashCount += 1;
    pos -= 1;
  }
  return slashCount % 2 === 1;
}

function findClosingDelimiter(
  source: string,
  fromIndex: number,
  closing: string,
  allowNewline: boolean,
): number {
  let pos = fromIndex;
  while (pos <= source.length - closing.length) {
    const ch = source[pos];
    if (!allowNewline && ch === '\n') {
      return -1;
    }
    if (source.startsWith(closing, pos) && !isEscaped(source, pos)) {
      return pos;
    }
    pos += 1;
  }
  return -1;
}

/**
 * Pass 1 of inline parsing: isolate inline code (`...`) and LaTeX ($...$, \(...\), $$...$$, \[...\])
 * behind null-byte sentinel placeholders so `*` / `_` inside code or math can never be misparsed.
 */
function isolateProtectedInlineSpans(rawText: string): {
  masked: string;
  tokens: ProtectedToken[];
} {
  // Strip any NUL bytes so our placeholder sentinel can never collide with user text
  const text = rawText.replace(/\u0000/g, '').replace(HTML_COMMENT_RE, '');
  const tokens: ProtectedToken[] = [];
  let masked = '';
  let i = 0;

  const pushToken = (token: ProtectedToken): void => {
    const idx = tokens.length;
    tokens.push(token);
    masked += `\u0000PLM${idx}\u0000`;
  };

  while (i < text.length) {
    const ch = text[i];

    // 1. Inline code span (`...` or ``...``)
    if (ch === '`') {
      let tickLen = 1;
      while (i + tickLen < text.length && text[i + tickLen] === '`') {
        tickLen += 1;
      }
      const fence = '`'.repeat(tickLen);
      let closePos = i + tickLen;
      let foundClose = -1;
      while (closePos < text.length) {
        const nextHit = text.indexOf(fence, closePos);
        if (nextHit === -1) {
          break;
        }
        // Ensure exact fence length (not part of a longer run of backticks)
        const beforeOk = nextHit === 0 || text[nextHit - 1] !== '`';
        const afterPos = nextHit + tickLen;
        const afterOk = afterPos >= text.length || text[afterPos] !== '`';
        if (beforeOk && afterOk) {
          foundClose = nextHit;
          break;
        }
        closePos = nextHit + 1;
      }

      if (foundClose !== -1) {
        let codeBody = text.slice(i + tickLen, foundClose);
        if (
          codeBody.length >= 2 &&
          codeBody.startsWith(' ') &&
          codeBody.endsWith(' ') &&
          codeBody.trim().length > 0
        ) {
          codeBody = codeBody.slice(1, -1);
        }
        pushToken({ kind: 'code', content: codeBody });
        i = foundClose + tickLen;
        continue;
      }
    }

    // 2. Display math $$ ... $$
    if (ch === '$' && text[i + 1] === '$' && !isEscaped(text, i)) {
      const closeIdx = findClosingDelimiter(text, i + 2, '$$', true);
      if (closeIdx !== -1) {
        const inner = text.slice(i + 2, closeIdx);
        if (inner.trim().length > 0) {
          pushToken({ kind: 'math-block', raw: text.slice(i, closeIdx + 2) });
          i = closeIdx + 2;
          continue;
        }
      }
    }

    // 3. Display math \[ ... \]
    if (ch === '\\' && text[i + 1] === '[' && !isEscaped(text, i)) {
      const closeIdx = findClosingDelimiter(text, i + 2, '\\]', true);
      if (closeIdx !== -1) {
        const inner = text.slice(i + 2, closeIdx);
        if (inner.trim().length > 0) {
          pushToken({ kind: 'math-block', raw: text.slice(i, closeIdx + 2) });
          i = closeIdx + 2;
          continue;
        }
      }
    }

    // 4. Inline math \( ... \)
    if (ch === '\\' && text[i + 1] === '(' && !isEscaped(text, i)) {
      const closeIdx = findClosingDelimiter(text, i + 2, '\\)', true);
      if (closeIdx !== -1) {
        const inner = text.slice(i + 2, closeIdx);
        if (inner.trim().length > 0) {
          pushToken({ kind: 'math-inline', raw: text.slice(i, closeIdx + 2) });
          i = closeIdx + 2;
          continue;
        }
      }
    }

    // 5. Inline math $ ... $ (with currency safeguard so "$5 and $10" stays plain text)
    if (ch === '$' && text[i + 1] !== '$' && !isEscaped(text, i)) {
      let searchPos = i + 1;
      let closeIdx = -1;
      while (searchPos < text.length) {
        const c = text[searchPos];
        if (c === '\n') {
          break;
        }
        if (c === '$' && !isEscaped(text, searchPos) && text[searchPos + 1] !== '$') {
          closeIdx = searchPos;
          break;
        }
        searchPos += 1;
      }

      if (closeIdx !== -1) {
        const inner = text.slice(i + 1, closeIdx);
        const charAfter = text[closeIdx + 1] ?? '';
        const followedByDigit = /[0-9]/.test(charAfter);
        const hasEdgeSpace = /^\s|\s$/.test(inner);
        const trimmedInner = inner.trim();

        const validMath =
          trimmedInner.length > 0 &&
          !followedByDigit &&
          !CURRENCY_TEXT_RE.test(trimmedInner) &&
          (!hasEdgeSpace || INLINE_MATH_HINT_RE.test(trimmedInner));

        if (validMath) {
          pushToken({ kind: 'math-inline', raw: text.slice(i, closeIdx + 1) });
          i = closeIdx + 1;
          continue;
        }
      }
    }

    // 6. Backslash-escaped markdown punctuation (\*, \_, \`, \$)
    if (ch === '\\' && i + 1 < text.length) {
      const nextCh = text[i + 1] ?? '';
      if (nextCh === '*' || nextCh === '_' || nextCh === '`' || nextCh === '$' || nextCh === '~') {
        pushToken({ kind: 'literal', text: nextCh });
        i += 2;
        continue;
      }
    }

    masked += ch;
    i += 1;
  }

  return { masked, tokens };
}

function getValidMaxPageCount(maxPageCount: number | undefined): number | undefined {
  if (typeof maxPageCount === 'number' && Number.isInteger(maxPageCount) && maxPageCount > 0) {
    return maxPageCount;
  }
  return undefined;
}

function renderTextWithPageCitations(
  text: string,
  precedingText: string,
  onPageCiteClick: PageCitationClickHandler | undefined,
  maxPageCount: number | undefined,
  keyPrefix: string,
): React.ReactNode[] {
  if (!text || !onPageCiteClick || !text.includes('[')) {
    return text ? [text] : [];
  }

  const validMaxPage = getValidMaxPageCount(maxPageCount);
  const blockRe = new RegExp(INLINE_PAGE_CITE_BLOCK_RE.source, 'g');
  const nodes: React.ReactNode[] = [];
  let lastIdx = 0;
  let match = blockRe.exec(text);
  let idx = 0;

  while (match !== null) {
    const inner = match[1];
    if (typeof inner !== 'string') {
      match = blockRe.exec(text);
      continue;
    }

    // Keep cross-paper citations (e.g. `《Other Paper》[P.3]` or `《Other Paper》 [P.3]`) as plain text
    const prefixBeforeMatch = precedingText + text.slice(0, match.index);
    if (CROSS_PAPER_TITLE_PREFIX_RE.test(prefixBeforeMatch)) {
      match = blockRe.exec(text);
      continue;
    }

    const itemRe = new RegExp(INLINE_PAGE_CITE_ITEM_RE.source, 'g');
    const innerNodes: React.ReactNode[] = [];
    let innerLastIdx = 0;
    let validCount = 0;
    let itemMatch = itemRe.exec(inner);
    let itemIdx = 0;

    while (itemMatch !== null) {
      if (itemMatch.index > innerLastIdx) {
        innerNodes.push(inner.slice(innerLastIdx, itemMatch.index));
      }

      const pageStr = itemMatch[1];
      const pageNum = typeof pageStr === 'string' ? Number.parseInt(pageStr, 10) : Number.NaN;
      const isValidPage =
        Number.isInteger(pageNum) &&
        pageNum >= 1 &&
        (validMaxPage === undefined || pageNum <= validMaxPage);

      if (isValidPage) {
        const sentenceRef = itemMatch[2];
        const label =
          typeof sentenceRef === 'string' && sentenceRef.trim()
            ? `P.${pageNum} · ${sentenceRef.trim()}`
            : `P.${pageNum}`;
        innerNodes.push(
          <button
            key={`${keyPrefix}-pc-${idx}-${itemIdx++}`}
            type="button"
            className="pl-inline-page-cite"
            onClick={() => onPageCiteClick(pageNum)}
            title={`跳转到论文第 ${pageNum} 页`}
          >
            {label}
          </button>,
        );
        validCount += 1;
      } else {
        innerNodes.push(itemMatch[0]);
      }

      innerLastIdx = itemMatch.index + itemMatch[0].length;
      itemMatch = itemRe.exec(inner);
    }

    if (innerLastIdx < inner.length) {
      innerNodes.push(inner.slice(innerLastIdx));
    }

    if (validCount > 0) {
      if (match.index > lastIdx) {
        nodes.push(text.slice(lastIdx, match.index));
      }
      nodes.push(...innerNodes);
      lastIdx = match.index + match[0].length;
      idx += 1;
    }

    match = blockRe.exec(text);
  }

  if (lastIdx === 0) {
    return [text];
  }
  if (lastIdx < text.length) {
    nodes.push(text.slice(lastIdx));
  }
  return nodes;
}

function hydratePlaceholders(
  chunk: string,
  tokens: ProtectedToken[],
  keyPrefix: string,
  options?: RenderMarkdownOptions,
  outerPrefix = '',
): React.ReactNode[] {
  if (!chunk) {
    return [];
  }
  const nodes: React.ReactNode[] = [];
  let lastIdx = 0;
  PLACEHOLDER_SPLIT_RE.lastIndex = 0;
  let match = PLACEHOLDER_SPLIT_RE.exec(chunk);
  let pieceIdx = 0;

  while (match !== null) {
    if (match.index > lastIdx) {
      nodes.push(
        ...renderTextWithPageCitations(
          chunk.slice(lastIdx, match.index),
          outerPrefix + chunk.slice(0, lastIdx),
          options?.onPageCiteClick,
          options?.maxPageCount,
          `${keyPrefix}-seg-${pieceIdx}`,
        ),
      );
    }
    const tokenIdx = Number(match[1]);
    const token = tokens[tokenIdx];
    if (token) {
      const key = `${keyPrefix}-t-${pieceIdx++}`;
      if (token.kind === 'code') {
        nodes.push(
          <code key={key} className="pl-md-inline-code">
            {token.content}
          </code>,
        );
      } else if (token.kind === 'math-inline') {
        nodes.push(<MathText key={key} text={token.raw} inline={true} />);
      } else if (token.kind === 'math-block') {
        nodes.push(
          <span key={key} className="pl-md-math-block pl-md-math-block-inline">
            <MathText text={token.raw} inline={false} />
          </span>,
        );
      } else {
        nodes.push(token.text);
      }
    }
    lastIdx = match.index + match[0].length;
    match = PLACEHOLDER_SPLIT_RE.exec(chunk);
  }

  if (lastIdx < chunk.length) {
    nodes.push(
      ...renderTextWithPageCitations(
        chunk.slice(lastIdx),
        outerPrefix + chunk.slice(0, lastIdx),
        options?.onPageCiteClick,
        options?.maxPageCount,
        `${keyPrefix}-tail`,
      ),
    );
  }
  return nodes;
}

function restoreRawTextFromPlaceholders(segment: string, tokens: ProtectedToken[]): string {
  return segment.replace(/\u0000PLM(\d+)\u0000/g, (_full, idxStr: string) => {
    const token = tokens[Number(idxStr)];
    if (!token) {
      return '';
    }
    if (token.kind === 'code') {
      return token.content;
    }
    if (token.kind === 'literal') {
      return token.text;
    }
    return token.raw;
  });
}

function renderInlineImageNode(
  altRaw: string,
  urlRaw: string,
  key: string,
  onImageClick?: ImageClickHandler,
): React.ReactNode {
  const alt = altRaw.trim();
  const url = urlRaw.trim();
  if (!isSafeImageUrl(url)) {
    return (
      <span key={key} className="pl-md-blocked-img">
        {alt ? `[已拦截外部图片：${alt}]` : '[已拦截外部图片]'}
      </span>
    );
  }
  const imgAlt = alt || '笔记裁图';
  if (onImageClick) {
    return (
      <button
        key={key}
        type="button"
        className="pl-md-img-btn"
        onClick={() => onImageClick(url, imgAlt)}
        title={`点击放大查看：${imgAlt}`}
      >
        <img src={url} alt={imgAlt} className="note-card-img" loading="lazy" />
      </button>
    );
  }
  return <img key={key} src={url} alt={imgAlt} className="note-card-img" loading="lazy" />;
}

const INLINE_FORMATTING_RE =
  /!\[([^\]]*)\]\(([^)\s]+)\)|\[((?:[^\[\]\n]|\[[^\[\]\n]*\])+)\]\((https?:\/\/[^\s)]+)\)|\*\*\*([^\s*\n](?:[^*\n]*?[^\s*\n])?)\*\*\*|\*\*([^\s*\n](?:[^\n]*?[^\s*\n])?)\*\*|\*([^\s*\n](?:[^*\n]*?[^\s*\n])?)\*|~~([^\s~\n](?:[^\n]*?[^\s~\n])?)~~/g;

function parseInlineFormatting(
  masked: string,
  tokens: ProtectedToken[],
  options: RenderMarkdownOptions | undefined,
  keyPrefix: string,
  depth: number,
  outerPrefix = '',
): React.ReactNode[] {
  if (!masked) {
    return [];
  }
  if (depth > 4) {
    return hydratePlaceholders(masked, tokens, `${keyPrefix}-d${depth}`, options, outerPrefix);
  }

  const onImageClick = options?.onImageClick;
  const re = new RegExp(INLINE_FORMATTING_RE.source, 'g');
  const nodes: React.ReactNode[] = [];
  let lastIdx = 0;
  let match = re.exec(masked);
  let idx = 0;

  while (match !== null) {
    if (match.index > lastIdx) {
      nodes.push(
        ...hydratePlaceholders(
          masked.slice(lastIdx, match.index),
          tokens,
          `${keyPrefix}-p-${idx++}`,
          options,
          outerPrefix + masked.slice(0, lastIdx),
        ),
      );
    }

    const itemKey = `${keyPrefix}-m-${idx++}`;
    const nestedOuterPrefix = outerPrefix + masked.slice(0, match.index);
    if (typeof match[2] === 'string') {
      // Image ![alt](url)
      const altText = restoreRawTextFromPlaceholders(match[1] ?? '', tokens);
      const urlText = restoreRawTextFromPlaceholders(match[2], tokens);
      nodes.push(renderInlineImageNode(altText, urlText, itemKey, onImageClick));
    } else if (typeof match[4] === 'string') {
      // Safe HTTP(S) link [label](https://...) — disable page-cite buttons inside links
      const label = match[3] ?? '';
      const href = restoreRawTextFromPlaceholders(match[4], tokens);
      const linkInnerOptions: RenderMarkdownOptions = { onImageClick };
      nodes.push(
        <a
          key={itemKey}
          href={href}
          className="pl-md-link"
          target="_blank"
          rel="noopener noreferrer"
        >
          {parseInlineFormatting(
            label,
            tokens,
            linkInnerOptions,
            `${itemKey}-a`,
            depth + 1,
            '',
          )}
        </a>,
      );
    } else if (typeof match[5] === 'string') {
      // Bold + Italic ***...***
      nodes.push(
        <strong key={itemKey}>
          <em>
            {parseInlineFormatting(
              match[5],
              tokens,
              options,
              `${itemKey}-bi`,
              depth + 1,
              nestedOuterPrefix,
            )}
          </em>
        </strong>,
      );
    } else if (typeof match[6] === 'string') {
      // Bold **...**
      nodes.push(
        <strong key={itemKey}>
          {parseInlineFormatting(
            match[6],
            tokens,
            options,
            `${itemKey}-b`,
            depth + 1,
            nestedOuterPrefix,
          )}
        </strong>,
      );
    } else if (typeof match[7] === 'string') {
      // Italic *...*
      nodes.push(
        <em key={itemKey}>
          {parseInlineFormatting(
            match[7],
            tokens,
            options,
            `${itemKey}-i`,
            depth + 1,
            nestedOuterPrefix,
          )}
        </em>,
      );
    } else if (typeof match[8] === 'string') {
      // Strikethrough ~~...~~
      nodes.push(
        <del key={itemKey}>
          {parseInlineFormatting(
            match[8],
            tokens,
            options,
            `${itemKey}-s`,
            depth + 1,
            nestedOuterPrefix,
          )}
        </del>,
      );
    }

    lastIdx = match.index + match[0].length;
    match = re.exec(masked);
  }

  if (lastIdx < masked.length) {
    nodes.push(
      ...hydratePlaceholders(
        masked.slice(lastIdx),
        tokens,
        `${keyPrefix}-tail`,
        options,
        outerPrefix + masked.slice(0, lastIdx),
      ),
    );
  }

  return nodes;
}

function renderInlineRichNodes(
  text: string,
  options: RenderMarkdownOptions | undefined,
  keyPrefix: string,
): React.ReactNode[] {
  const { masked, tokens } = isolateProtectedInlineSpans(text);
  // Preserve explicit line breaks inside inline text without adding stray breaks around display math
  if (!masked.includes('\n')) {
    return parseInlineFormatting(masked, tokens, options, keyPrefix, 0, '');
  }

  const lines = masked.split('\n');
  const out: React.ReactNode[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    const trimmed = line.trim();
    const isSingleBlockMathToken =
      /^\u0000PLM(\d+)\u0000$/.test(trimmed) &&
      tokens[Number(trimmed.slice(4, -1))]?.kind === 'math-block';

    if (i > 0) {
      const prevTrimmed = (lines[i - 1] ?? '').trim();
      const prevIsBlockMath =
        /^\u0000PLM(\d+)\u0000$/.test(prevTrimmed) &&
        tokens[Number(prevTrimmed.slice(4, -1))]?.kind === 'math-block';
      if (!isSingleBlockMathToken && !prevIsBlockMath) {
        out.push(<br key={`${keyPrefix}-br-${i}`} />);
      }
    }

    if (line.length > 0) {
      out.push(
        ...parseInlineFormatting(line, tokens, options, `${keyPrefix}-ln-${i}`, 0, ''),
      );
    }
  }
  return out;
}

/**
 * Split a Markdown table row on unescaped `|` while respecting inline code and `$...$` math
 * so expressions like `$P(A|B)$` or `$|x|_2$` stay intact inside a single cell.
 */
function splitTableRow(rawLine: string): string[] {
  let line = rawLine.trim();
  if (line.startsWith('|')) {
    line = line.slice(1);
  }
  if (line.endsWith('|') && !isEscaped(line, line.length - 1)) {
    line = line.slice(0, -1);
  }

  const cells: string[] = [];
  let current = '';
  let inCode = false;
  let inMath = false;

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i] ?? '';
    if (ch === '\\' && line[i + 1] === '|') {
      current += '|';
      i += 1;
      continue;
    }
    if (ch === '`') {
      inCode = !inCode;
      current += ch;
      continue;
    }
    if (ch === '$' && !inCode && !isEscaped(line, i)) {
      inMath = !inMath;
      current += ch;
      continue;
    }
    if (ch === '|' && !inCode && !inMath) {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }

  cells.push(current.trim());
  return cells;
}

type TableAlign = 'left' | 'center' | 'right' | undefined;

function parseTableSeparatorRow(rawLine: string): TableAlign[] | null {
  const trimmed = rawLine.trim();
  if (!trimmed.includes('|') && !trimmed.includes('-')) {
    return null;
  }
  const cells = splitTableRow(trimmed);
  if (cells.length === 0) {
    return null;
  }
  if (!trimmed.startsWith('|') && !trimmed.endsWith('|') && cells.length < 2) {
    return null;
  }
  const aligns: TableAlign[] = [];
  for (const cell of cells) {
    if (!/^:?-{2,}:?$/.test(cell)) {
      return null;
    }
    const left = cell.startsWith(':');
    const right = cell.endsWith(':');
    if (left && right) {
      aligns.push('center');
    } else if (right) {
      aligns.push('right');
    } else if (left) {
      aligns.push('left');
    } else {
      aligns.push(undefined);
    }
  }
  return aligns;
}

const STANDALONE_IMAGE_RE = /^!\[([^\]]*)\]\(([^)\s]+)\)$/;
const FENCE_OPEN_RE = /^[ \t]{0,3}(```+|~~~+)(.*)$/;
const HEADING_RE = /^(#{1,6})\s+(.+?)(?:\s+#+\s*)?$/;
const HR_RE = /^(?:-\s*){3,}$|^(?:\*\s*){3,}$|^(?:_\s*){3,}$/;
const LIST_ITEM_RE = /^([ \t]*)([-*+]|\d+[.)])\s+(.*)$/;

interface ParsedListItem {
  content: string;
  children: React.ReactNode[];
  subListType: 'ul' | 'ol' | null;
  subItems: string[];
  subStart: number;
}

function getIndentWidth(indent: string): number {
  let width = 0;
  for (const ch of indent) {
    width += ch === '\t' ? 2 : 1;
  }
  return width;
}

function isBlockStartLine(lines: string[], index: number): boolean {
  const raw = lines[index] ?? '';
  const trimmed = raw.trim();
  if (!trimmed) {
    return true;
  }
  if (FENCE_OPEN_RE.test(raw)) {
    return true;
  }
  if (trimmed.startsWith('$$') || trimmed.startsWith('\\[')) {
    return true;
  }
  if (HEADING_RE.test(trimmed)) {
    return true;
  }
  if (HR_RE.test(trimmed)) {
    return true;
  }
  if (trimmed.startsWith('>')) {
    return true;
  }
  if (STANDALONE_IMAGE_RE.test(trimmed)) {
    return true;
  }
  if (LIST_ITEM_RE.test(raw)) {
    return true;
  }
  if (
    trimmed.includes('|') &&
    index + 1 < lines.length &&
    parseTableSeparatorRow(lines[index + 1] ?? '') !== null
  ) {
    return true;
  }
  return false;
}

function renderStandaloneImageFigure(
  altRaw: string,
  urlRaw: string,
  key: string,
  onImageClick?: ImageClickHandler,
): React.ReactNode {
  const alt = altRaw.trim();
  const url = urlRaw.trim();
  if (!isSafeImageUrl(url)) {
    return (
      <p key={key} className="pl-md-p pl-md-blocked-img">
        {alt ? `[已拦截外部图片：${alt}]` : '[已拦截外部图片]'}
      </p>
    );
  }
  const imgAlt = alt || '笔记插图';
  return (
    <figure key={key} className="pl-md-figure">
      <img
        src={url}
        alt={imgAlt}
        className={onImageClick ? 'pl-md-figure-img is-clickable' : 'pl-md-figure-img'}
        loading="lazy"
        onClick={onImageClick ? () => onImageClick(url, imgAlt) : undefined}
      />
      {alt && <figcaption className="pl-md-figcaption">{alt}</figcaption>}
    </figure>
  );
}

function renderMarkdownBlocks(
  markdown: string,
  options: RenderMarkdownOptions | undefined,
  depth: number,
  keySeed: string,
): React.ReactNode[] {
  const onImageClick = options?.onImageClick;
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const elements: React.ReactNode[] = [];
  let i = 0;
  let blockIdx = 0;

  while (i < lines.length) {
    const rawLine = lines[i] ?? '';
    const trimmed = rawLine.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // Ignore standalone HTML comment lines (e.g. highlight anchor comments)
    if (/^<!--[\s\S]*?-->$/.test(trimmed)) {
      i += 1;
      continue;
    }

    const blockKey = `${keySeed}-b-${blockIdx++}`;

    // 1. Fenced code block (```lang ... ``` or ~~~lang ... ~~~)
    const fenceMatch = rawLine.match(FENCE_OPEN_RE);
    if (fenceMatch && fenceMatch[1]) {
      const fenceMarker = fenceMatch[1];
      const fenceChar = fenceMarker[0] ?? '`';
      const fenceLen = fenceMarker.length;
      const lang = (fenceMatch[2] ?? '').trim().split(/\s+/)[0] ?? '';
      const codeLines: string[] = [];
      i += 1;

      while (i < lines.length) {
        const cur = lines[i] ?? '';
        const curTrim = cur.trim();
        if (
          curTrim.length >= fenceLen &&
          curTrim.startsWith(fenceChar.repeat(fenceLen)) &&
          curTrim.replace(new RegExp(`\\${fenceChar}`, 'g'), '').length === 0
        ) {
          i += 1;
          break;
        }
        codeLines.push(cur);
        i += 1;
      }

      elements.push(
        <pre key={blockKey} className="pl-md-code" data-lang={lang || undefined}>
          <code>{codeLines.join('\n')}</code>
        </pre>,
      );
      continue;
    }

    // 2. Standalone block math: $$ ... $$ (single-line or multi-line)
    if (trimmed.startsWith('$$')) {
      if (trimmed.endsWith('$$') && trimmed.length > 4) {
        elements.push(
          <div key={blockKey} className="pl-md-math-block">
            <MathText text={trimmed} inline={false} />
          </div>,
        );
        i += 1;
        continue;
      }

      const mathLines: string[] = [trimmed];
      i += 1;
      while (i < lines.length) {
        const curTrim = (lines[i] ?? '').trim();
        mathLines.push(curTrim);
        i += 1;
        if (curTrim.endsWith('$$')) {
          break;
        }
      }
      elements.push(
        <div key={blockKey} className="pl-md-math-block">
          <MathText text={mathLines.join('\n')} inline={false} />
        </div>,
      );
      continue;
    }

    // 3. Standalone block math: \[ ... \] (single-line or multi-line)
    if (trimmed.startsWith('\\[')) {
      if (trimmed.endsWith('\\]') && trimmed.length > 4) {
        elements.push(
          <div key={blockKey} className="pl-md-math-block">
            <MathText text={trimmed} inline={false} />
          </div>,
        );
        i += 1;
        continue;
      }

      const mathLines: string[] = [trimmed];
      i += 1;
      while (i < lines.length) {
        const curTrim = (lines[i] ?? '').trim();
        mathLines.push(curTrim);
        i += 1;
        if (curTrim.endsWith('\\]')) {
          break;
        }
      }
      elements.push(
        <div key={blockKey} className="pl-md-math-block">
          <MathText text={mathLines.join('\n')} inline={false} />
        </div>,
      );
      continue;
    }

    // 4. Headings (# .. #### -> <h2> .. <h5>)
    const headingMatch = trimmed.match(HEADING_RE);
    if (headingMatch && headingMatch[1] && headingMatch[2]) {
      const level = headingMatch[1].length;
      const headingNodes = renderInlineRichNodes(
        headingMatch[2],
        options,
        `${blockKey}-h`,
      );
      if (level === 1) {
        elements.push(
          <h2 key={blockKey} className="pl-md-h2">
            {headingNodes}
          </h2>,
        );
      } else if (level === 2) {
        elements.push(
          <h3 key={blockKey} className="pl-md-h3">
            {headingNodes}
          </h3>,
        );
      } else if (level === 3) {
        elements.push(
          <h4 key={blockKey} className="pl-md-h4">
            {headingNodes}
          </h4>,
        );
      } else {
        elements.push(
          <h5 key={blockKey} className="pl-md-h5">
            {headingNodes}
          </h5>,
        );
      }
      i += 1;
      continue;
    }

    // 5. Horizontal rule (--- / *** / ___)
    if (HR_RE.test(trimmed)) {
      elements.push(<hr key={blockKey} className="pl-md-hr" />);
      i += 1;
      continue;
    }

    // 6. Standalone image line ![alt](url)
    const imgMatch = trimmed.match(STANDALONE_IMAGE_RE);
    if (imgMatch && typeof imgMatch[2] === 'string') {
      elements.push(
        renderStandaloneImageFigure(imgMatch[1] ?? '', imgMatch[2], blockKey, onImageClick),
      );
      i += 1;
      continue;
    }

    // 7. Markdown table (header row + | --- | separator row + body rows)
    if (
      trimmed.includes('|') &&
      i + 1 < lines.length &&
      parseTableSeparatorRow(lines[i + 1] ?? '') !== null
    ) {
      const headers = splitTableRow(trimmed);
      const aligns = parseTableSeparatorRow(lines[i + 1] ?? '') ?? [];
      const bodyRows: string[][] = [];
      i += 2;

      while (i < lines.length) {
        const rowLine = (lines[i] ?? '').trim();
        if (!rowLine || !rowLine.includes('|')) {
          break;
        }
        bodyRows.push(splitTableRow(rowLine));
        i += 1;
      }

      elements.push(
        <div key={blockKey} className="pl-table-frame pl-md-table-wrap">
          <table className="pl-md-table">
            <thead>
              <tr>
                {headers.map((cell, ci) => (
                  <th
                    key={`${blockKey}-th-${ci}`}
                    style={aligns[ci] ? { textAlign: aligns[ci] } : undefined}
                  >
                    {renderInlineRichNodes(cell, options, `${blockKey}-thc-${ci}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {bodyRows.map((row, ri) => (
                <tr key={`${blockKey}-tr-${ri}`}>
                  {headers.map((_, ci) => (
                    <td
                      key={`${blockKey}-td-${ri}-${ci}`}
                      style={aligns[ci] ? { textAlign: aligns[ci] } : undefined}
                    >
                      {renderInlineRichNodes(
                        row[ci] ?? '',
                        options,
                        `${blockKey}-tdc-${ri}-${ci}`,
                      )}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }

    // 8. Blockquote (> ...)
    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = [];
      while (i < lines.length) {
        const qTrim = (lines[i] ?? '').trim();
        if (!qTrim.startsWith('>')) {
          break;
        }
        quoteLines.push(qTrim.replace(/^>\s?/, ''));
        i += 1;
      }
      const quoteInner = quoteLines.join('\n');
      elements.push(
        <blockquote key={blockKey} className="pl-md-quote">
          {depth < 3 ? (
            renderMarkdownBlocks(quoteInner, options, depth + 1, `${blockKey}-q`)
          ) : (
            <p className="pl-md-p">
              {renderInlineRichNodes(quoteInner, options, `${blockKey}-qp`)}
            </p>
          )}
        </blockquote>,
      );
      continue;
    }

    // 9. Lists (unordered -/*/+ and ordered 1., with 2-level nested indentation + indented quotes/math/images)
    const listStartMatch = rawLine.match(LIST_ITEM_RE);
    if (listStartMatch && listStartMatch[2] !== undefined) {
      const baseIndent = getIndentWidth(listStartMatch[1] ?? '');
      const isOrdered = /^\d+[.)]$/.test(listStartMatch[2]);
      const startNum = isOrdered ? Number.parseInt(listStartMatch[2], 10) || 1 : 1;
      const items: ParsedListItem[] = [];
      let childBlockCounter = 0;

      while (i < lines.length) {
        const curRaw = lines[i] ?? '';
        const curTrim = curRaw.trim();
        if (!curTrim) {
          break;
        }

        const itemMatch = curRaw.match(LIST_ITEM_RE);
        if (itemMatch && itemMatch[2] !== undefined) {
          const itemIndent = getIndentWidth(itemMatch[1] ?? '');
          const itemOrdered = /^\d+[.)]$/.test(itemMatch[2]);

          // Top-level sibling item of the same list kind
          if (itemIndent <= baseIndent + 1) {
            if (itemOrdered !== isOrdered && items.length > 0) {
              break;
            }
            items.push({
              content: itemMatch[3] ?? '',
              children: [],
              subListType: null,
              subItems: [],
              subStart: 1,
            });
            i += 1;
            continue;
          }

          // Nested 2nd-level sub-item
          const parentItem = items[items.length - 1];
          if (parentItem) {
            if (!parentItem.subListType) {
              parentItem.subListType = itemOrdered ? 'ol' : 'ul';
              parentItem.subStart = itemOrdered
                ? Number.parseInt(itemMatch[2], 10) || 1
                : 1;
            }
            parentItem.subItems.push(itemMatch[3] ?? '');
            i += 1;
            continue;
          }
        }

        // Indented continuation under the current list item (quote, block math, image, or text)
        const curIndent = getIndentWidth(curRaw.match(/^([ \t]*)/)?.[1] ?? '');
        const parentItem = items[items.length - 1];
        if (parentItem && curIndent >= baseIndent + 2) {
          // Indented display math $$...$$ or \[...\]
          if (curTrim.startsWith('$$') || curTrim.startsWith('\\[')) {
            const closeDelim = curTrim.startsWith('$$') ? '$$' : '\\]';
            const mathLines: string[] = [curTrim];
            const isSingle = curTrim.endsWith(closeDelim) && curTrim.length > 4;
            i += 1;
            if (!isSingle) {
              while (i < lines.length) {
                const mTrim = (lines[i] ?? '').trim();
                mathLines.push(mTrim);
                i += 1;
                if (mTrim.endsWith(closeDelim)) {
                  break;
                }
              }
            }
            parentItem.children.push(
              <div
                key={`${blockKey}-cm-${childBlockCounter++}`}
                className="pl-md-math-block"
              >
                <MathText text={mathLines.join('\n')} inline={false} />
              </div>,
            );
            continue;
          }

          // Indented blockquote (> ...)
          if (curTrim.startsWith('>')) {
            const nestedQuotes: string[] = [];
            while (i < lines.length) {
              const nRaw = lines[i] ?? '';
              const nTrim = nRaw.trim();
              const nIndent = getIndentWidth(nRaw.match(/^([ \t]*)/)?.[1] ?? '');
              if (nIndent < baseIndent + 2 || !nTrim.startsWith('>')) {
                break;
              }
              nestedQuotes.push(nTrim.replace(/^>\s?/, ''));
              i += 1;
            }
            parentItem.children.push(
              <blockquote
                key={`${blockKey}-cq-${childBlockCounter++}`}
                className="pl-md-quote"
              >
                {renderMarkdownBlocks(
                  nestedQuotes.join('\n'),
                  options,
                  depth + 1,
                  `${blockKey}-cqb-${childBlockCounter}`,
                )}
              </blockquote>,
            );
            continue;
          }

          // Indented standalone image ![alt](url)
          const nestedImgMatch = curTrim.match(STANDALONE_IMAGE_RE);
          if (nestedImgMatch && typeof nestedImgMatch[2] === 'string') {
            parentItem.children.push(
              renderStandaloneImageFigure(
                nestedImgMatch[1] ?? '',
                nestedImgMatch[2],
                `${blockKey}-ci-${childBlockCounter++}`,
                onImageClick,
              ),
            );
            i += 1;
            continue;
          }

          // Plain indented continuation line
          parentItem.content = parentItem.content
            ? `${parentItem.content}\n${curTrim}`
            : curTrim;
          i += 1;
          continue;
        }

        break;
      }

      const renderedItems = items.map((item, idx) => {
        const liKey = `${blockKey}-li-${idx}`;
        const SubListTag = item.subListType === 'ol' ? 'ol' : 'ul';
        return (
          <li key={liKey} className="pl-md-li">
            {item.content && (
              <span className="pl-md-li-text">
                {renderInlineRichNodes(item.content, options, `${liKey}-txt`)}
              </span>
            )}
            {item.subItems.length > 0 && (
              <SubListTag
                className={
                  item.subListType === 'ol'
                    ? 'pl-md-ol pl-md-sublist'
                    : 'pl-md-ul pl-md-sublist'
                }
                start={
                  item.subListType === 'ol' && item.subStart !== 1
                    ? item.subStart
                    : undefined
                }
              >
                {item.subItems.map((sub, si) => (
                  <li key={`${liKey}-sub-${si}`} className="pl-md-li">
                    {renderInlineRichNodes(sub, options, `${liKey}-st-${si}`)}
                  </li>
                ))}
              </SubListTag>
            )}
            {item.children}
          </li>
        );
      });

      if (isOrdered) {
        elements.push(
          <ol
            key={blockKey}
            className="pl-md-ol"
            start={startNum !== 1 ? startNum : undefined}
          >
            {renderedItems}
          </ol>,
        );
      } else {
        elements.push(
          <ul key={blockKey} className="pl-md-ul">
            {renderedItems}
          </ul>,
        );
      }
      continue;
    }

    // 10. Plain paragraph (stops cleanly before any block construct)
    const paraLines: string[] = [rawLine.trimEnd()];
    i += 1;
    while (i < lines.length && !isBlockStartLine(lines, i)) {
      paraLines.push((lines[i] ?? '').trimEnd());
      i += 1;
    }

    elements.push(
      <p key={blockKey} className="pl-md-p">
        {renderInlineRichNodes(paraLines.join('\n'), options, `${blockKey}-p`)}
      </p>,
    );
  }

  return elements;
}

/**
 * Full-featured Academic Markdown + KaTeX node renderer.
 * Backward-compatible signature: `renderMarkdownNodes(markdown)` can be called directly
 * by Ask.tsx or any caller without options.
 */
export function renderMarkdownNodes(
  markdown: string,
  options?: RenderMarkdownOptions,
): React.ReactNode[] {
  if (!markdown.trim()) {
    return [];
  }
  return renderMarkdownBlocks(markdown, options, 0, 'md');
}

export const InlineRichText: React.FC<InlineRichTextProps> = ({
  text,
  onImageClick,
  onPageCiteClick,
  maxPageCount,
}) => {
  if (!text) {
    return null;
  }
  return (
    <>
      {renderInlineRichNodes(
        text,
        { onImageClick, onPageCiteClick, maxPageCount },
        'irt',
      )}
    </>
  );
};

export const AcademicMarkdown: React.FC<AcademicMarkdownProps> = ({
  content,
  className,
  onImageClick,
  onPageCiteClick,
  maxPageCount,
}) => {
  const nodes = renderMarkdownNodes(content, {
    onImageClick,
    onPageCiteClick,
    maxPageCount,
  });
  const rootClass = className ? `pl-md-root ${className}` : 'pl-md-root';
  return <div className={rootClass}>{nodes}</div>;
};
