import type { SentenceItem } from '../../types/paper';
import type { FlowEntry } from '../../utils/reflowLayout';
import type {
  NoiseKind,
  PageDisplayPlan,
  PageRenderChunk,
  ProseParagraphKind,
} from './bilingualTypes';

export const localPdfResources = {
  cMapUrl: '/pdfjs/cmaps/',
  cMapPacked: true,
  standardFontDataUrl: '/pdfjs/standard_fonts/',
  wasmUrl: '/pdfjs/wasm/',
  iccUrl: '/pdfjs/iccs/',
};

export function isRenderCancelledError(err: unknown): boolean {
  if (!err || typeof err !== 'object') {
    return false;
  }
  const name = 'name' in err ? String(err.name) : '';
  return name === 'RenderingCancelledException';
}

export function formatConfidencePercent(confidence: number | null | undefined): number | null {
  if (typeof confidence !== 'number' || !Number.isFinite(confidence)) {
    return null;
  }
  const normalized = confidence <= 1 ? confidence * 100 : confidence;
  return Math.max(0, Math.min(100, Math.round(normalized)));
}

export function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
    return true;
  }
  return target.isContentEditable || Boolean(target.closest('[contenteditable="true"]'));
}

export function computeBoxOverlapArea(
  a: [number, number, number, number],
  b: [number, number, number, number],
): number {
  const ix0 = Math.max(a[0], b[0]);
  const iy0 = Math.max(a[1], b[1]);
  const ix1 = Math.min(a[2], b[2]);
  const iy1 = Math.min(a[3], b[3]);
  if (ix1 <= ix0 || iy1 <= iy0) {
    return 0;
  }
  return (ix1 - ix0) * (iy1 - iy0);
}

const GENUINE_SECTION_HEADING_RE =
  /^(?:(?:\d+(?:\.\d+)*\.?\s+\S.{1,110})|(?:[IVXLCDM]+\.\s+[A-Za-z].{1,110})|(?:abstract|introduction|background|methods?|methodology|materials?\s+and\s+methods?|theory|experimental(?:\s+(?:setup|system|results?))?|results?(?:\s+and\s+discussions?)?|discussions?|conclusions?|summary|acknowledg(?:e)?ments?|appendix(?:\s+[A-Z0-9]+)?)|(?:(?:Table|Tab\.|Fig\.|Figure)\s+\d+[\s.:].{0,120}))$/i;

export function isDisplayableStandaloneHeading(text: string, isRefsFolded: boolean): boolean {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > 140) {
    return false;
  }
  if (/^references$/i.test(trimmed)) {
    return !isRefsFolded;
  }
  return GENUINE_SECTION_HEADING_RE.test(trimmed);
}

export function classifyProseParagraphKind(
  entry: FlowEntry,
  chunkSentences: SentenceItem[],
): ProseParagraphKind {
  if (entry.block.block_type === 'heading') {
    return 'heading';
  }
  const blockSrc = entry.block.source_text.trim();
  const first = chunkSentences[0];
  const firstSrc = first?.source_text.trim() ?? '';
  const firstZh = first?.translated_text?.trim() ?? '';

  if (
    blockSrc.length <= 120 &&
    /^(?:\d+(?:\.\d+)+\.?|\d+\.)\s+[A-Za-z\u4e00-\u9fff]/.test(blockSrc) &&
    !/[.!?。！？]$/.test(blockSrc.replace(/^\d+(?:\.\d+)*\.\s*/, ''))
  ) {
    return 'subheading';
  }

  if (/^(?:摘要|Abstract)\s*[:：]/i.test(firstZh) || /^Abstract\s*[:：]/i.test(firstSrc)) {
    return 'abstract';
  }

  if (
    /^(?:图|表|Fig(?:ure|\.)?|Table|Tab\.)\s*\d+/i.test(firstZh) ||
    /^(?:Fig(?:ure|\.)?|Table|Tab\.)\s*\d+/i.test(firstSrc) ||
    /^(?:关键词|Keywords?|Key\s*words?)\s*[:：]/i.test(firstZh) ||
    /^(?:Keywords?|Key\s*words?)\s*[:：]/i.test(firstSrc) ||
    (chunkSentences.length === 1 && /@|https?:\/\/|doi\.org|©|Copyright|Received\s+\d/i.test(blockSrc))
  ) {
    return 'caption';
  }

  if (/^[a-z]/.test(firstSrc)) {
    return 'continuation';
  }

  const joinedZh = chunkSentences
    .map((s) => s.translated_text?.trim() || s.source_text.trim())
    .join('');
  if (
    chunkSentences.length === 1 &&
    joinedZh.length < 48 &&
    !/[。！？.!?]["'”’)\]]*$/.test(joinedZh)
  ) {
    return 'continuation';
  }

  return 'body';
}

export function getSentenceDisplayText(sentence: SentenceItem): string {
  return sentence.translated_text?.trim() || sentence.source_text.trim();
}

export function needsSpaceBetweenInlineSentences(prevText: string, nextText: string): boolean {
  const prev = prevText.trimEnd();
  const next = nextText.trimStart();
  if (!prev || !next) {
    return false;
  }
  const lastChar = prev[prev.length - 1] ?? '';
  if (/[。！？；：，、）】》」』”’—…]/.test(lastChar)) {
    return false;
  }
  if (/[\u4e00-\u9fff]/.test(lastChar) && /^[\u4e00-\u9fff]/.test(next)) {
    return false;
  }
  return true;
}

export function classifySentenceNoise(
  seqId: string,
  headerFooterSeqIds?: ReadonlySet<string>,
  referenceSeqIds?: ReadonlySet<string>,
): NoiseKind | null {
  if (headerFooterSeqIds?.has(seqId)) {
    return 'header_footer';
  }
  if (referenceSeqIds?.has(seqId)) {
    return 'reference';
  }
  return null;
}

export function buildPageDisplayPlan(
  entries: FlowEntry[],
  pageNum: number,
  foldNoise: boolean,
  isHeaderFolded: boolean,
  isRefsFolded: boolean,
  headerFooterSeqIds?: ReadonlySet<string>,
  referenceSeqIds?: ReadonlySet<string>,
): PageDisplayPlan {
  const chunks: PageRenderChunk[] = [];
  let hfCount = 0;
  let refCount = 0;

  const pushFolded = (kind: 'folded_hf' | 'folded_refs', count: number, blockId: string): void => {
    const prev = chunks[chunks.length - 1];
    if (prev && prev.kind === kind) {
      prev.count += count;
      return;
    }
    chunks.push({
      kind,
      key: `${kind}-${pageNum}-${blockId}-${chunks.length}`,
      count,
      pageNum,
    });
  };

  for (const entry of entries) {
    if (
      entry.figure ||
      entry.equation ||
      (entry.block.block_type === 'figure' && entry.blockSentences.length === 0)
    ) {
      chunks.push({ kind: 'media', entry });
      continue;
    }
    if (entry.blockSentences.length === 0) {
      if (
        entry.block.block_type === 'heading' &&
        isDisplayableStandaloneHeading(entry.block.source_text, foldNoise && isRefsFolded)
      ) {
        chunks.push({ kind: 'heading_plain', entry });
      }
      continue;
    }

    if (!foldNoise) {
      for (const s of entry.blockSentences) {
        const nk = classifySentenceNoise(s.seq_id, headerFooterSeqIds, referenceSeqIds);
        if (nk === 'header_footer') hfCount += 1;
        else if (nk === 'reference') refCount += 1;
      }
      chunks.push({
        kind: 'entry',
        entry,
        sentences: entry.blockSentences,
        noiseKind: null,
        chunkIndex: 0,
        isFirstChunkForBlock: true,
      });
      continue;
    }

    const runs: Array<{ noiseKind: NoiseKind | null; sentences: SentenceItem[] }> = [];
    for (const sentence of entry.blockSentences) {
      const noiseKind = classifySentenceNoise(
        sentence.seq_id,
        headerFooterSeqIds,
        referenceSeqIds,
      );
      if (noiseKind === 'header_footer') hfCount += 1;
      else if (noiseKind === 'reference') refCount += 1;

      const lastRun = runs[runs.length - 1];
      if (lastRun && lastRun.noiseKind === noiseKind) {
        lastRun.sentences.push(sentence);
      } else {
        runs.push({ noiseKind, sentences: [sentence] });
      }
    }

    let boundBlockRef = false;
    runs.forEach((run, runIdx) => {
      if (run.noiseKind === 'header_footer' && isHeaderFolded) {
        pushFolded('folded_hf', run.sentences.length, entry.block.id);
        return;
      }
      if (run.noiseKind === 'reference' && isRefsFolded) {
        pushFolded('folded_refs', run.sentences.length, entry.block.id);
        return;
      }
      chunks.push({
        kind: 'entry',
        entry,
        sentences: run.sentences,
        noiseKind: run.noiseKind,
        chunkIndex: runIdx,
        isFirstChunkForBlock: !boundBlockRef,
      });
      boundBlockRef = true;
    });
  }

  return { chunks, hfCount, refCount };
}
