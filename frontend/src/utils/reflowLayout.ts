import type { BlockItem, EquationRefItem, FigureRefItem, PageSize, PaperReferencesResponse, SentenceItem } from '../types/paper';

type Entry = { block: BlockItem; blockSentences: SentenceItem[] };
export type FlowEntry = Entry & { figure?: FigureRefItem; equation?: EquationRefItem; fragments?: Entry[] };

type Rect = [number, number, number, number];
function inside(b: Rect, target: Rect) {
  const w = Math.max(0, Math.min(b[2],target[2])-Math.max(b[0],target[0]));
  const h = Math.max(0, Math.min(b[3],target[3])-Math.max(b[1],target[1]));
  return w*h > .68 * (b[2]-b[0])*(b[3]-b[1]);
}

// Group only fragments whose printed boxes fall inside the extracted object.
// Original sentence IDs remain accessible in an expandable transcript, so that
// searches, human edits, notes and exports continue to address the same data.
export function flowEntries(entries: Entry[], page: number, size: PageSize | undefined,
                            index: PaperReferencesResponse | null | undefined): FlowEntry[] {
  if (!size || !index) return entries;
  const equations = index.equations.filter(e => e.page_num === page && e.bbox && e.crop_url);
  const figures = index.figures.filter(e => e.page_num === page && e.kind==='figure' && e.bbox && e.crop_url && !e.label.startsWith('P'));
  const out: FlowEntry[] = [];
  const represented = new Set<string>();
  const runs = new Map<string, FlowEntry>();
  for (const entry of entries) {
    const { block } = entry;
    const [x,y,r,b] = block.bbox;
    const rect: Rect = [x/size.width,y/size.height,r/size.width,b/size.height];
    if (block.id.startsWith('plx-')) { out.push(entry); continue; }
    if (block.block_type==='figure' && !entry.blockSentences.length) {
      const fig = figures.find(f => f.image_url === block.image_url || (f.bbox && inside(rect,f.bbox)));
      if (fig) {
        if (!represented.has(fig.id)) {
          out.push({ ...entry, figure:fig });
          represented.add(fig.id);
        }
        continue;
      }
      if (rect[1] < .065 && rect[3] < .115 && rect[2]-rect[0] > .35 &&
          index.figures.some(f => f.kind === 'figure' && !f.label.startsWith('P'))) continue;
    }
    const text = block.source_text;
    const mathLike = block.block_type !== 'figure' && text.length <= 260 &&
      !/[\u4e00-\u9fff]{3,}|[a-z]{4,}\s+[a-z]{3,}/i.test(text);
    const eq = mathLike && equations.find(q => q.bbox && inside(rect,q.bbox));
    if (!eq) { out.push(entry); continue; }
    const group = runs.get(eq.id);
    if (group) group.fragments?.push(entry);
    else {
      const first: FlowEntry = { ...entry, equation:eq, fragments:[entry] };
      out.push(first);
      runs.set(eq.id, first);
    }
  }
  return out;
}
