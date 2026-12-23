import type { BlockItem, SentenceItem } from '../types/paper';

export type SearchEntry = Pick<SentenceItem, 'seq_id' | 'page_num' | 'block_id' | 'source_text' | 'translated_text'>;

export function searchableEntries(sentences: SentenceItem[], blocks: BlockItem[]): SearchEntry[] {
  const byBlock = new Map<string, SearchEntry[]>();
  for (const sentence of sentences) {
    const group = byBlock.get(sentence.block_id) ?? [];
    group.push(sentence);
    byBlock.set(sentence.block_id, group);
  }
  const entries: SearchEntry[] = [];
  for (const b of blocks) {
    const group = byBlock.get(b.id);
    if (group) entries.push(...group);
    else if (b.block_type !== 'figure' && b.source_text.trim()) {
      entries.push({ seq_id: b.block_type === 'heading' ? '标题' : '原文', block_id: b.id,
        page_num: b.page_num, source_text: b.source_text, translated_text: null });
    }
    byBlock.delete(b.id);
  }
  for (const rest of byBlock.values()) entries.push(...rest);
  return entries;
}

export type BilingualSearchScope = 'all' | 'en' | 'zh';

export interface BilingualSearchMatch {
  seqId: string;
  blockId: string;
  pageNum: number;
  matchedIn: 'en' | 'zh' | 'both';
  enText: string;
  zhText: string;
  snippet: string; // 命中处前后截取的紧凑上下文预览
  matchStart: number;
  matchLength: number;
}

export interface HighlightSegment {
  text: string;
  highlight: boolean;
}

interface TextRange {
  start: number;
  end: number;
}

interface MatchPosition {
  start: number;
  length: number;
}

const DEFAULT_MATCH_LIMIT = 200;
const MAX_HIGHLIGHT_TERMS = 12;
const SNIPPET_BEFORE_LATIN = 38;
const SNIPPET_AFTER_LATIN = 72;
const SNIPPET_BEFORE_CJK = 22;
const SNIPPET_AFTER_CJK = 46;

function normalizeTerms(query: string): string[] {
  const lowered = query.trim().toLowerCase();
  if (!lowered) {
    return [];
  }
  const seen = new Set<string>();
  const terms: string[] = [];
  for (const raw of lowered.split(/\s+/)) {
    if (!raw || seen.has(raw)) {
      continue;
    }
    seen.add(raw);
    terms.push(raw);
    if (terms.length >= MAX_HIGHLIGHT_TERMS) {
      break;
    }
  }
  return terms;
}

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isMostlyCjk(text: string): boolean {
  let cjk = 0;
  const sampleLen = Math.min(text.length, 60);
  for (let i = 0; i < sampleLen; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0x4e00 && code <= 0x9fff) {
      cjk += 1;
    }
  }
  return sampleLen > 0 && cjk / sampleLen >= 0.25;
}

function findTermPosition(text: string, term: string): MatchPosition | null {
  if (!text || !term) {
    return null;
  }
  const lowerText = text.toLowerCase();
  const lowerTerm = term.toLowerCase();
  if (lowerText.length === text.length && lowerTerm.length === term.length) {
    const idx = lowerText.indexOf(lowerTerm);
    if (idx === -1) {
      return null;
    }
    return { start: idx, length: lowerTerm.length };
  }
  const regex = new RegExp(escapeRegExp(term), 'iu');
  const match = regex.exec(text);
  if (!match) {
    return null;
  }
  return { start: match.index, length: match[0].length };
}

function findFirstTermHit(text: string, terms: string[]): MatchPosition | null {
  let best: MatchPosition | null = null;
  for (const term of terms) {
    const hit = findTermPosition(text, term);
    if (!hit) {
      continue;
    }
    if (!best || hit.start < best.start || (hit.start === best.start && hit.length > best.length)) {
      best = hit;
    }
  }
  return best;
}

function allTermsMatch(text: string, terms: string[]): boolean {
  if (!text || terms.length === 0) {
    return false;
  }
  for (const term of terms) {
    if (!findTermPosition(text, term)) {
      return false;
    }
  }
  return true;
}

function buildSnippet(
  source: string,
  hit: MatchPosition | null,
): { snippet: string; matchStart: number; matchLength: number } {
  if (!source) {
    return { snippet: '', matchStart: 0, matchLength: 0 };
  }
  const clean = source.replace(/\s+/g, ' ').trim();
  if (!hit || hit.length <= 0) {
    const maxLen = isMostlyCjk(clean) ? 68 : 112;
    if (clean.length <= maxLen) {
      return { snippet: clean, matchStart: 0, matchLength: 0 };
    }
    return { snippet: `${clean.slice(0, maxLen).trimEnd()}…`, matchStart: 0, matchLength: 0 };
  }

  // Re-locate on whitespace-collapsed text so offsets always stay exact.
  const matchedRaw = source.slice(hit.start, hit.start + hit.length).replace(/\s+/g, ' ').trim();
  const collapsedHit = matchedRaw ? findTermPosition(clean, matchedRaw) : null;
  const activeHit = collapsedHit ?? hit;
  const clampedStart = Math.max(0, Math.min(activeHit.start, clean.length));
  const clampedLen = Math.max(0, Math.min(activeHit.length, clean.length - clampedStart));

  const cjk = isMostlyCjk(clean);
  const beforeBudget = cjk ? SNIPPET_BEFORE_CJK : SNIPPET_BEFORE_LATIN;
  const afterBudget = cjk ? SNIPPET_AFTER_CJK : SNIPPET_AFTER_LATIN;

  let start = Math.max(0, clampedStart - beforeBudget);
  let end = Math.min(clean.length, clampedStart + clampedLen + afterBudget);

  // Snap Latin boundaries to nearby whitespace to avoid ugly mid-word truncation.
  if (!cjk && start > 0) {
    const prevSpace = clean.lastIndexOf(' ', start + 6);
    if (prevSpace >= start - 8 && prevSpace < clampedStart) {
      start = prevSpace + 1;
    }
  }
  if (!cjk && end < clean.length) {
    const nextSpace = clean.indexOf(' ', end);
    if (nextSpace !== -1 && nextSpace - end <= 10) {
      end = nextSpace;
    }
  }

  const hasPrefix = start > 0;
  const hasSuffix = end < clean.length;
  const body = clean.slice(start, end);
  const snippet = `${hasPrefix ? '…' : ''}${body}${hasSuffix ? '…' : ''}`;
  const prefixOffset = hasPrefix ? 1 : 0;
  const matchStart = Math.max(0, clampedStart - start + prefixOffset);
  const matchLength = Math.max(0, Math.min(clampedLen, snippet.length - matchStart));

  return { snippet, matchStart, matchLength };
}

export function searchBilingualSentences(
  sentences: SearchEntry[],
  query: string,
  limit: number = DEFAULT_MATCH_LIMIT,
  scope: BilingualSearchScope = 'all',
): BilingualSearchMatch[] {
  const trimmed = query.trim();
  if (!trimmed || limit <= 0 || sentences.length === 0) {
    return [];
  }

  const terms = normalizeTerms(trimmed);
  const isMultiTerm = terms.length > 1;
  const matches: BilingualSearchMatch[] = [];

  for (const sentence of sentences) {
    if (matches.length >= limit) {
      break;
    }

    const sourceIsChinese = isMostlyCjk(sentence.source_text);
    const enText = sourceIsChinese ? '' : sentence.source_text;
    const zhText = sourceIsChinese ? [sentence.source_text, sentence.translated_text].filter(Boolean).join('\n')
      : sentence.translated_text ?? '';

    const checkEn = scope === 'all' || scope === 'en';
    const checkZh = scope === 'all' || scope === 'zh';

    const enPhraseHit = checkEn ? findTermPosition(enText, trimmed) : null;
    const zhPhraseHit = checkZh ? findTermPosition(zhText, trimmed) : null;

    let matchedIn: 'en' | 'zh' | 'both' | null = null;
    let snippetSource = '';
    let snippetHit: MatchPosition | null = null;

    if (enPhraseHit && zhPhraseHit) {
      matchedIn = 'both';
      snippetSource = enText;
      snippetHit = enPhraseHit;
    } else if (enPhraseHit) {
      matchedIn = 'en';
      snippetSource = enText;
      snippetHit = enPhraseHit;
    } else if (zhPhraseHit) {
      matchedIn = 'zh';
      snippetSource = zhText;
      snippetHit = zhPhraseHit;
    } else if (isMultiTerm) {
      const allInEn = checkEn && allTermsMatch(enText, terms);
      const allInZh = checkZh && allTermsMatch(zhText, terms);

      if (allInEn && allInZh) {
        matchedIn = 'both';
        snippetSource = enText;
        snippetHit = findFirstTermHit(enText, terms);
      } else if (allInEn) {
        matchedIn = 'en';
        snippetSource = enText;
        snippetHit = findFirstTermHit(enText, terms);
      } else if (allInZh) {
        matchedIn = 'zh';
        snippetSource = zhText;
        snippetHit = findFirstTermHit(zhText, terms);
      } else if (scope === 'all' && allTermsMatch(`${enText}\n${zhText}`, terms)) {
        const enTokenHit = findFirstTermHit(enText, terms);
        const zhTokenHit = findFirstTermHit(zhText, terms);
        matchedIn = enTokenHit && zhTokenHit ? 'both' : enTokenHit ? 'en' : 'zh';
        if (zhTokenHit && !enTokenHit) {
          snippetSource = zhText;
          snippetHit = zhTokenHit;
        } else {
          snippetSource = enText;
          snippetHit = enTokenHit;
        }
      }
    }

    if (!matchedIn) {
      continue;
    }

    const { snippet, matchStart, matchLength } = buildSnippet(snippetSource, snippetHit);
    matches.push({
      seqId: sentence.seq_id,
      blockId: sentence.block_id,
      pageNum: sentence.page_num,
      matchedIn,
      enText,
      zhText,
      snippet,
      matchStart,
      matchLength,
    });
  }

  return matches;
}

function collectRangesForTerms(text: string, terms: string[]): TextRange[] {
  const ranges: TextRange[] = [];
  const lowerText = text.toLowerCase();
  const canUseLowerIndex = lowerText.length === text.length;

  for (const term of terms) {
    if (!term) {
      continue;
    }
    if (canUseLowerIndex) {
      const lowerTerm = term.toLowerCase();
      if (lowerTerm.length !== term.length) {
        continue;
      }
      let cursor = 0;
      while (cursor < lowerText.length) {
        const found = lowerText.indexOf(lowerTerm, cursor);
        if (found === -1) {
          break;
        }
        ranges.push({ start: found, end: found + lowerTerm.length });
        cursor = found + lowerTerm.length;
      }
    } else {
      const regex = new RegExp(escapeRegExp(term), 'giu');
      let match: RegExpExecArray | null = regex.exec(text);
      while (match) {
        if (match[0].length === 0) {
          break;
        }
        ranges.push({ start: match.index, end: match.index + match[0].length });
        match = regex.exec(text);
      }
    }
  }

  return ranges;
}

function mergeRanges(ranges: TextRange[]): TextRange[] {
  if (ranges.length <= 1) {
    return ranges;
  }
  const sorted = [...ranges].sort((a, b) => a.start - b.start || b.end - a.end);
  const first = sorted[0];
  if (!first) {
    return [];
  }
  const merged: TextRange[] = [{ start: first.start, end: first.end }];
  for (let i = 1; i < sorted.length; i += 1) {
    const current = sorted[i];
    const last = merged[merged.length - 1];
    if (!current || !last) {
      continue;
    }
    if (current.start <= last.end) {
      last.end = Math.max(last.end, current.end);
    } else {
      merged.push({ start: current.start, end: current.end });
    }
  }
  return merged;
}

export function splitHighlightSegments(text: string, query: string): HighlightSegment[] {
  if (!text) {
    return [];
  }
  const trimmed = query.trim();
  if (!trimmed) {
    return [{ text, highlight: false }];
  }

  let ranges = collectRangesForTerms(text, [trimmed]);
  if (ranges.length === 0) {
    const terms = normalizeTerms(trimmed).sort((a, b) => b.length - a.length);
    if (terms.length > 1) {
      ranges = collectRangesForTerms(text, terms);
    }
  }

  if (ranges.length === 0) {
    return [{ text, highlight: false }];
  }

  const merged = mergeRanges(ranges);
  const segments: HighlightSegment[] = [];
  let cursor = 0;

  for (const range of merged) {
    if (range.start > cursor) {
      segments.push({ text: text.slice(cursor, range.start), highlight: false });
    }
    if (range.end > range.start) {
      segments.push({ text: text.slice(range.start, range.end), highlight: true });
    }
    cursor = range.end;
  }

  if (cursor < text.length) {
    segments.push({ text: text.slice(cursor), highlight: false });
  }

  return segments;
}
