import type { BlockItem, EquationRefItem, SentenceItem } from '../../types/paper';
import type { FlowEntry } from '../../utils/reflowLayout';

export type BilingualLongPressPayload =
  | {
      kind: 'block';
      pageNum: number;
      blockId: string;
      sentences: SentenceItem[];
      fallbackSource: string;
    }
  | {
      kind: 'equation';
      pageNum: number;
      equation: EquationRefItem;
      blockId?: string;
    }
  | {
      kind: 'page';
      pageNum: number;
    };

export interface PdfBlockOverlay {
  block: BlockItem;
  sentences: SentenceItem[];
  normLeft: number;
  normTop: number;
  normWidth: number;
  normHeight: number;
}

export interface PdfSentenceOverlay {
  sentence: SentenceItem;
  blockId: string;
  rects: Array<[number, number, number, number]>;
}

export type NoiseKind = 'header_footer' | 'reference';

export type ProseParagraphKind =
  | 'heading'
  | 'subheading'
  | 'abstract'
  | 'caption'
  | 'continuation'
  | 'body';

export type PageRenderChunk =
  | { kind: 'media'; entry: FlowEntry }
  | { kind: 'heading_plain'; entry: FlowEntry }
  | {
      kind: 'entry';
      entry: FlowEntry;
      sentences: SentenceItem[];
      noiseKind: NoiseKind | null;
      chunkIndex: number;
      isFirstChunkForBlock: boolean;
    }
  | { kind: 'folded_hf'; key: string; count: number; pageNum: number }
  | { kind: 'folded_refs'; key: string; count: number; pageNum: number };

export interface PageDisplayPlan {
  chunks: PageRenderChunk[];
  hfCount: number;
  refCount: number;
}

export interface PageSentenceStats {
  total: number;
  translated: number;
}
