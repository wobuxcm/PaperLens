import type {
  CitationRefItem,
  EquationRefItem,
  FigureRefItem,
  PaperReferencesResponse,
  PinnedReferenceItem,
  ReferenceKind,
} from '../types/paper';

export type ReferenceTextSegment =
  | { type: 'text'; text: string }
  | { type: 'ref'; text: string; kind: ReferenceKind; label: string };

export interface ReferenceLookupSets {
  figureLabels: Set<string>;
  tableLabels: Set<string>;
  equationLabels: Set<string>;
  citationLabels: Set<string>;
}

export type ResolvedReferenceMatch =
  | { kind: 'figure'; item: FigureRefItem }
  | { kind: 'table'; item: FigureRefItem }
  | { kind: 'equation'; item: EquationRefItem }
  | { kind: 'citation'; item: CitationRefItem };

interface CandidateSpan {
  start: number;
  end: number;
  segments: ReferenceTextSegment[];
}

const FULL_WIDTH_DIGIT_RE = /[０-９]/g;
const DASH_NORMALIZE_RE = /[–—−]/g;
const OUTER_PARENS_RE = /^[（(]\s*(.*?)\s*[)）]$/;
const SUB_LABEL_RE = /^([A-Za-z]?\d+(?:[.-]\d+)?)(?:\s*[（(][a-zA-Z0-9,\s–—−-]+[)）]|[a-zA-Z])$/;
const LEADING_REF_PREFIX_RE = /^(?:figures?|figs?\.|tables?|tabs?\.|equations?|eqs?\.|[图表式])\s*/i;
const VALID_TABLE_TOKEN_RE = /^(?:[sS]?\d+(?:[.-]\d+)?|[IVX]+)(?:\s*[（(][a-zA-Z0-9,\s–—−-]+[)）]|[a-zA-Z])?$/;

const FIGURE_EN_RE =
  /(?<![A-Za-z])(?:Figures?|Figs?\.)\s*(S?\d+(?:[.\-–—−]\d+)?(?:\s*\([a-zA-Z0-9](?:\s*[,–—−-]\s*[a-zA-Z0-9])*\)|[a-zA-Z])?(?:\s*(?:,|and|&|–|—|-|to)\s*S?\d+(?:[.\-–—−]\d+)?(?:\s*\([a-zA-Z0-9](?:\s*[,–—−-]\s*[a-zA-Z0-9])*\)|[a-zA-Z])?)*)/gi;
const FIGURE_ZH_RE =
  /图\s*(S?\d+(?:[.\-–—−]\d+)?(?:\s*[（(][a-zA-Z0-9](?:\s*[,、，–—−-]\s*[a-zA-Z0-9])*[)）]|[a-zA-Z])?(?:\s*(?:,|、|，|和|与|及|–|—|-|至|~|～)\s*S?\d+(?:[.\-–—−]\d+)?(?:\s*[（(][a-zA-Z0-9](?:\s*[,、，–—−-]\s*[a-zA-Z0-9])*[)）]|[a-zA-Z])?)*)/g;

const TABLE_EN_RE =
  /(?<![A-Za-z])(?:Tables?|Tabs?\.)\s*((?:S?\d+(?:[.\-–—−]\d+)?|[IVX]+)(?:\s*\([a-zA-Z0-9]\)|[a-zA-Z])?(?:\s*(?:,|and|&|–|—|-|to)\s*(?:S?\d+(?:[.\-–—−]\d+)?|[IVX]+)(?:\s*\([a-zA-Z0-9]\)|[a-zA-Z])?)*)/gi;
const TABLE_ZH_RE =
  /表\s*(S?\d+(?:[.\-–—−]\d+)?(?:\s*[（(][a-zA-Z0-9]+[)）]|[a-zA-Z])?(?:\s*(?:,|、|，|和|与|及|–|—|-|至|~|～)\s*S?\d+(?:[.\-–—−]\d+)?(?:\s*[（(][a-zA-Z0-9]+[)）]|[a-zA-Z])?)*)/g;

const EQUATION_EN_RE =
  /(?<![A-Za-z])(?:Equations?|Eqs?\.)\s*((?:\(\s*\d+(?:[.\-–—−]\d+)?[a-zA-Z]?\s*\)|\d+(?:[.\-–—−]\d+)?[a-zA-Z]?)(?:\s*(?:,|and|&|–|—|-|to)\s*(?:\(\s*\d+(?:[.\-–—−]\d+)?[a-zA-Z]?\s*\)|\d+(?:[.\-–—−]\d+)?[a-zA-Z]?))*)/gi;
const EQUATION_ZH_RE =
  /式\s*((?:[（(]\s*\d+(?:[.\-–—−]\d+)?[a-zA-Z]?\s*[)）]|\d+(?:[.\-–—−]\d+)?[a-zA-Z]?)(?:\s*(?:,|、|，|和|与|及|–|—|-|至|~|～)\s*(?:[（(]\s*\d+(?:[.\-–—−]\d+)?[a-zA-Z]?\s*[)）]|\d+(?:[.\-–—−]\d+)?[a-zA-Z]?))*)/g;

const CITATION_BRACKET_RE = /\[\s*(\d+(?:\s*[-–—−~～,，]\s*\d+)*)\s*\]/g;
const EQUATION_CN_SUFFIX_RE = /([（(]\s*\d+(?:[.\-–—−]\d+)?[a-zA-Z]?\s*[)）])(?=\s*式)/g;

const FIGURE_ITEM_TOKEN_RE =
  /S?\d+(?:[.\-–—−]\d+)?(?:\s*[（(][a-zA-Z0-9](?:\s*[,、，–—−-]\s*[a-zA-Z0-9])*[)）]|[a-zA-Z])?/gi;
const TABLE_ITEM_TOKEN_RE =
  /(?:[sS]?\d+(?:[.\-–—−]\d+)?|[A-Za-z]+)(?:\s*[（(][a-zA-Z0-9]+[)）]|[a-zA-Z])?/g;
const EQUATION_ITEM_TOKEN_RE =
  /[（(]\s*\d+(?:[.\-–—−]\d+)?[a-zA-Z]?\s*[)）]|\d+(?:[.\-–—−]\d+)?[a-zA-Z]?/g;

function normalizeDigitsAndDashes(raw: string): string {
  return raw
    .replace(FULL_WIDTH_DIGIT_RE, (ch) => String(ch.charCodeAt(0) - 0xff10))
    .replace(DASH_NORMALIZE_RE, '-')
    .replace(/．/g, '.');
}

function normalizeLabel(kind: ReferenceKind, raw: string): string {
  let value = normalizeDigitsAndDashes(raw).trim();
  value = value.replace(LEADING_REF_PREFIX_RE, '').trim();
  const parenMatch = OUTER_PARENS_RE.exec(value);
  if (parenMatch && parenMatch[1]) {
    value = parenMatch[1].trim();
  }
  value = value.replace(/\s+/g, '');
  if (kind === 'figure' || kind === 'table') {
    if (/^[a-z]\d/i.test(value)) {
      value = value.charAt(0).toUpperCase() + value.slice(1);
    }
  }
  return value;
}

function getLabelCandidates(kind: ReferenceKind, raw: string): string[] {
  const normalized = normalizeLabel(kind, raw);
  if (!normalized) {
    return [];
  }
  const candidates: string[] = [normalized];
  if (kind === 'citation') {
    if (/^\d+$/.test(normalized)) {
      const stripped = String(Number.parseInt(normalized, 10));
      if (stripped !== normalized) {
        candidates.push(stripped);
      }
    }
    return candidates;
  }

  const subMatch = SUB_LABEL_RE.exec(normalized);
  if (subMatch && subMatch[1]) {
    const base = subMatch[1];
    if (base !== normalized) {
      candidates.push(base);
    }
  }
  if (kind === 'table') {
    const upper = normalized.toUpperCase();
    if (upper !== normalized) {
      candidates.push(upper);
    }
  }
  return candidates;
}

function getLookupSet(lookup: ReferenceLookupSets, kind: ReferenceKind): Set<string> {
  switch (kind) {
    case 'figure':
      return lookup.figureLabels;
    case 'table':
      return lookup.tableLabels;
    case 'equation':
      return lookup.equationLabels;
    case 'citation':
      return lookup.citationLabels;
  }
}

function matchCanonicalLabel(
  lookup: ReferenceLookupSets,
  kind: ReferenceKind,
  rawLabel: string,
): string | null {
  const targetSet = getLookupSet(lookup, kind);
  if (targetSet.size === 0) {
    return null;
  }
  const candidates = getLabelCandidates(kind, rawLabel);
  for (const candidate of candidates) {
    if (targetSet.has(candidate)) {
      return candidate;
    }
  }
  return null;
}

const LOOKUP_CACHE = new WeakMap<PaperReferencesResponse, ReferenceLookupSets>();

export function buildReferenceLookupSets(
  refs: PaperReferencesResponse | null,
): ReferenceLookupSets {
  if (!refs) {
    return {
      figureLabels: new Set<string>(),
      tableLabels: new Set<string>(),
      equationLabels: new Set<string>(),
      citationLabels: new Set<string>(),
    };
  }
  const cached = LOOKUP_CACHE.get(refs);
  if (cached) {
    return cached;
  }

  const figureLabels = new Set<string>();
  const tableLabels = new Set<string>();
  const equationLabels = new Set<string>();
  const citationLabels = new Set<string>();

  for (const item of refs.figures) {
    const label = normalizeLabel(item.kind, item.label);
    if (!label) {
      continue;
    }
    if (item.kind === 'table') {
      tableLabels.add(label);
    } else {
      figureLabels.add(label);
    }
  }

  for (const item of refs.equations) {
    const label = normalizeLabel('equation', item.label);
    if (label) {
      equationLabels.add(label);
    }
  }

  for (const item of refs.citations) {
    const label = normalizeLabel('citation', item.label);
    if (label) {
      citationLabels.add(label);
    }
  }

  const built: ReferenceLookupSets = {
    figureLabels,
    tableLabels,
    equationLabels,
    citationLabels,
  };
  LOOKUP_CACHE.set(refs, built);
  return built;
}

export function hasAnyReferences(refs: PaperReferencesResponse | null): boolean {
  if (!refs) {
    return false;
  }
  return refs.figures.length > 0 || refs.equations.length > 0 || refs.citations.length > 0;
}

function pushTextSegment(segments: ReferenceTextSegment[], text: string): void {
  if (!text) {
    return;
  }
  const last = segments[segments.length - 1];
  if (last && last.type === 'text') {
    last.text += text;
  } else {
    segments.push({ type: 'text', text });
  }
}

function tokenizePrefixedMatch(
  fullMatch: string,
  listPart: string,
  kind: 'figure' | 'table' | 'equation',
  itemRe: RegExp,
  lookup: ReferenceLookupSets,
  validateToken?: (token: string) => boolean,
): ReferenceTextSegment[] {
  const listOffset = fullMatch.length - listPart.length;
  const prefixText = fullMatch.slice(0, listOffset);
  const segments: ReferenceTextSegment[] = [];
  const regex = new RegExp(itemRe.source, itemRe.flags);
  let cursor = 0;
  let tokenIndex = 0;
  let match: RegExpExecArray | null = null;

  while ((match = regex.exec(listPart)) !== null) {
    const rawToken = match[0];
    const tokenStart = match.index;
    const tokenEnd = tokenStart + rawToken.length;

    if (validateToken && !validateToken(rawToken)) {
      if (tokenIndex === 0) {
        pushTextSegment(segments, prefixText);
      }
      pushTextSegment(segments, listPart.slice(cursor, tokenEnd));
      cursor = tokenEnd;
      tokenIndex += 1;
      continue;
    }

    const canonical = matchCanonicalLabel(lookup, kind, rawToken);
    if (tokenIndex === 0) {
      if (canonical) {
        if (tokenStart > 0) {
          pushTextSegment(segments, prefixText + listPart.slice(0, tokenStart));
        } else {
          segments.push({
            type: 'ref',
            text: prefixText + rawToken,
            kind,
            label: canonical,
          });
          cursor = tokenEnd;
          tokenIndex += 1;
          continue;
        }
      } else {
        pushTextSegment(segments, prefixText + listPart.slice(0, tokenEnd));
        cursor = tokenEnd;
        tokenIndex += 1;
        continue;
      }
    } else if (tokenStart > cursor) {
      pushTextSegment(segments, listPart.slice(cursor, tokenStart));
    }

    if (canonical) {
      segments.push({
        type: 'ref',
        text: rawToken,
        kind,
        label: canonical,
      });
    } else {
      pushTextSegment(segments, rawToken);
    }

    cursor = tokenEnd;
    tokenIndex += 1;
  }

  if (tokenIndex === 0) {
    return [{ type: 'text', text: fullMatch }];
  }
  if (cursor < listPart.length) {
    pushTextSegment(segments, listPart.slice(cursor));
  }
  return segments;
}

function tokenizeCitationBracket(
  fullMatch: string,
  innerText: string,
  lookup: ReferenceLookupSets,
): ReferenceTextSegment[] {
  const numRe = /\d+/g;
  const numbers: Array<{ raw: string; start: number; end: number; canonical: string | null }> = [];
  let match: RegExpExecArray | null = null;
  while ((match = numRe.exec(innerText)) !== null) {
    const raw = match[0];
    numbers.push({
      raw,
      start: match.index,
      end: match.index + raw.length,
      canonical: matchCanonicalLabel(lookup, 'citation', raw),
    });
  }

  const matchedCount = numbers.filter((n) => n.canonical !== null).length;
  if (matchedCount === 0) {
    return [{ type: 'text', text: fullMatch }];
  }

  if (numbers.length === 1) {
    const single = numbers[0];
    if (single && single.canonical !== null) {
      return [{ type: 'ref', text: fullMatch, kind: 'citation', label: single.canonical }];
    }
  }

  const innerOffset = fullMatch.indexOf(innerText);
  const openBracket = fullMatch.slice(0, innerOffset);
  const closeBracket = fullMatch.slice(innerOffset + innerText.length);
  const segments: ReferenceTextSegment[] = [];
  pushTextSegment(segments, openBracket);

  let cursor = 0;
  for (const num of numbers) {
    if (num.start > cursor) {
      pushTextSegment(segments, innerText.slice(cursor, num.start));
    }
    if (num.canonical !== null) {
      segments.push({
        type: 'ref',
        text: num.raw,
        kind: 'citation',
        label: num.canonical,
      });
    } else {
      pushTextSegment(segments, num.raw);
    }
    cursor = num.end;
  }

  if (cursor < innerText.length) {
    pushTextSegment(segments, innerText.slice(cursor));
  }
  pushTextSegment(segments, closeBracket);
  return segments;
}

function collectPrefixedSpans(
  text: string,
  pattern: RegExp,
  kind: 'figure' | 'table' | 'equation',
  itemRe: RegExp,
  lookup: ReferenceLookupSets,
  out: CandidateSpan[],
  validateToken?: (token: string) => boolean,
): void {
  if (getLookupSet(lookup, kind).size === 0) {
    return;
  }
  const regex = new RegExp(pattern.source, pattern.flags);
  let match: RegExpExecArray | null = null;
  while ((match = regex.exec(text)) !== null) {
    const fullMatch = match[0];
    const listPart = match[1];
    if (!listPart) {
      continue;
    }
    const segments = tokenizePrefixedMatch(fullMatch, listPart, kind, itemRe, lookup, validateToken);
    if (segments.some((seg) => seg.type === 'ref')) {
      out.push({
        start: match.index,
        end: match.index + fullMatch.length,
        segments,
      });
    }
  }
}

export function tokenizeReferenceSegments(
  text: string,
  refs: PaperReferencesResponse | null,
): ReferenceTextSegment[] {
  if (!text) {
    return [];
  }
  if (!refs) {
    return [{ type: 'text', text }];
  }

  const lookup = buildReferenceLookupSets(refs);
  if (
    lookup.figureLabels.size === 0 &&
    lookup.tableLabels.size === 0 &&
    lookup.equationLabels.size === 0 &&
    lookup.citationLabels.size === 0
  ) {
    return [{ type: 'text', text }];
  }

  const spans: CandidateSpan[] = [];

  collectPrefixedSpans(text, FIGURE_EN_RE, 'figure', FIGURE_ITEM_TOKEN_RE, lookup, spans);
  collectPrefixedSpans(text, FIGURE_ZH_RE, 'figure', FIGURE_ITEM_TOKEN_RE, lookup, spans);
  collectPrefixedSpans(
    text,
    TABLE_EN_RE,
    'table',
    TABLE_ITEM_TOKEN_RE,
    lookup,
    spans,
    (tok) => VALID_TABLE_TOKEN_RE.test(tok.trim()),
  );
  collectPrefixedSpans(text, TABLE_ZH_RE, 'table', TABLE_ITEM_TOKEN_RE, lookup, spans);
  collectPrefixedSpans(text, EQUATION_EN_RE, 'equation', EQUATION_ITEM_TOKEN_RE, lookup, spans);
  collectPrefixedSpans(text, EQUATION_ZH_RE, 'equation', EQUATION_ITEM_TOKEN_RE, lookup, spans);
  collectPrefixedSpans(text, EQUATION_CN_SUFFIX_RE, 'equation', EQUATION_ITEM_TOKEN_RE, lookup, spans);

  if (lookup.citationLabels.size > 0) {
    const citRe = new RegExp(CITATION_BRACKET_RE.source, CITATION_BRACKET_RE.flags);
    let match: RegExpExecArray | null = null;
    while ((match = citRe.exec(text)) !== null) {
      const fullMatch = match[0];
      const innerText = match[1];
      if (!innerText) {
        continue;
      }
      const segments = tokenizeCitationBracket(fullMatch, innerText, lookup);
      if (segments.some((seg) => seg.type === 'ref')) {
        spans.push({
          start: match.index,
          end: match.index + fullMatch.length,
          segments,
        });
      }
    }
  }

  if (spans.length === 0) {
    return [{ type: 'text', text }];
  }

  spans.sort((a, b) => {
    if (a.start !== b.start) {
      return a.start - b.start;
    }
    return b.end - b.start - (a.end - a.start);
  });

  const result: ReferenceTextSegment[] = [];
  let cursor = 0;
  for (const span of spans) {
    if (span.start < cursor) {
      continue;
    }
    if (span.start > cursor) {
      pushTextSegment(result, text.slice(cursor, span.start));
    }
    for (const seg of span.segments) {
      if (seg.type === 'text') {
        pushTextSegment(result, seg.text);
      } else {
        result.push(seg);
      }
    }
    cursor = span.end;
  }
  if (cursor < text.length) {
    pushTextSegment(result, text.slice(cursor));
  }

  return result;
}

export function resolveReferenceMatch(
  refs: PaperReferencesResponse | null,
  kind: ReferenceKind,
  label: string,
): ResolvedReferenceMatch | null {
  if (!refs) {
    return null;
  }
  const candidates = getLabelCandidates(kind, label);
  if (candidates.length === 0) {
    return null;
  }

  if (kind === 'figure' || kind === 'table') {
    for (const candidate of candidates) {
      const found = refs.figures.find(
        (item) => item.kind === kind && normalizeLabel(item.kind, item.label) === candidate,
      );
      if (found) {
        return found.kind === 'table'
          ? { kind: 'table', item: found }
          : { kind: 'figure', item: found };
      }
    }
    return null;
  }

  if (kind === 'equation') {
    for (const candidate of candidates) {
      const found = refs.equations.find(
        (item) => normalizeLabel('equation', item.label) === candidate,
      );
      if (found) {
        return { kind: 'equation', item: found };
      }
    }
    return null;
  }

  for (const candidate of candidates) {
    const found = refs.citations.find(
      (item) => normalizeLabel('citation', item.label) === candidate,
    );
    if (found) {
      return { kind: 'citation', item: found };
    }
  }
  return null;
}

export function toPinnedReferenceItem(match: ResolvedReferenceMatch): PinnedReferenceItem {
  if (match.kind === 'figure' || match.kind === 'table') {
    return {
      id: match.item.id,
      kind: match.item.kind,
      displayLabel: match.item.display_label,
      pageNum: match.item.page_num,
      captionOrText: match.item.caption,
      imageUrl: match.item.image_url,
      cropUrl: match.item.crop_url,
    };
  }
  if (match.kind === 'equation') {
    return {
      id: match.item.id,
      kind: 'equation',
      displayLabel: match.item.display_label,
      pageNum: match.item.page_num,
      captionOrText: match.item.text,
      imageUrl: null,
      cropUrl: match.item.crop_url,
    };
  }
  return {
    id: match.item.id,
    kind: 'citation',
    displayLabel: match.item.display_label,
    pageNum: match.item.page_num,
    captionOrText: match.item.text,
    imageUrl: null,
    cropUrl: null,
  };
}
