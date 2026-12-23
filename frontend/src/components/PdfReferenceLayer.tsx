import React, { useEffect, useMemo, useState } from 'react';
import { requestJson } from '../api/client';
import type { PaperReferencesResponse, ReferenceHoverPayload } from '../types/paper';
import { tokenizeReferenceSegments } from '../utils/referenceLinks';

interface Line { text: string; boxes: [number, number, number, number][] }
export interface ReferenceEvents {
  hover: (ref: ReferenceHoverPayload) => void;
  leave: () => void;
  click: (ref: ReferenceHoverPayload) => void;
}
const coordsByDocument = new WeakMap<PaperReferencesResponse, Map<number, Promise<Line[]>>>();

function readLines(index: PaperReferencesResponse, page: number) {
  let cache = coordsByDocument.get(index);
  if (!cache) {
    cache = new Map();
    coordsByDocument.set(index, cache);
  }
  const stored = cache.get(page);
  if (stored) return stored;
  const work = requestJson<Line[]>(`/api/papers/${encodeURIComponent(index.paper_id)}/reference-lines?page=${page}`)
    .catch(err => { cache.delete(page); throw err; });
  cache.set(page, work);
  return work;
}

export const PdfReferenceLayer = React.memo(function PdfReferenceLayer({ index, page, events }: {
  index: PaperReferencesResponse; page: number; events: ReferenceEvents;
}) {
  const [lines, setLines] = useState<Line[]>([]);
  useEffect(() => {
    let current = true;
    void readLines(index, page).then(result => { if (current) setLines(result); })
      .catch(() => { if (current) setLines([]); });
    return () => { current = false; };
  }, [page, index]);
  const links = useMemo(() => lines.flatMap(({ text, boxes }) => {
    let offset = 0;
    return tokenizeReferenceSegments(text, index).flatMap(seg => {
      const start = offset;
      offset += Array.from(seg.text).length;
      if (seg.type !== 'ref') return [];
      const glyphs = boxes.slice(start, offset);
      const x = Math.max(0, Math.min(...glyphs.map(b => b[0])));
      const y = Math.max(0, Math.min(...glyphs.map(b => b[1])));
      const right = Math.min(1, Math.max(...glyphs.map(b => b[2])));
      const bottom = Math.min(1, Math.max(...glyphs.map(b => b[3])));
      if (!(x < right && y < bottom) || bottom-y > .12 || right-x > .5) return [];
      return [{ ...seg, x, y, width:right-x, height:bottom-y }];
    });
  }), [index, lines]);

  return <>{links.map(({kind, label, text, x, y, width, height}, i) => {
    const locate = (elem: HTMLElement) => {
      const rect = elem.getBoundingClientRect();
      return { kind, label, anchorX: rect.left + rect.width/2, anchorY: rect.bottom };
    };
    return <button type="button" className="pl-pdf-link" key={i} aria-label={`预览 ${text}`}
      data-ref-kind={kind} data-ref-label={label}
      style={{ left: x*100+'%', top: y*100+'%', width: width*100+'%', height:height*100+'%' }}
      onPointerDown={e => e.stopPropagation()}
      onPointerUp={e => e.stopPropagation()}
      onPointerEnter={e => { if (e.pointerType !== 'touch') events.hover(locate(e.currentTarget)); }}
      onPointerLeave={events.leave}
      onFocus={e => { if (e.currentTarget.matches(':focus-visible')) events.hover(locate(e.currentTarget)); }}
      onBlur={events.leave}
      onClick={e => { e.stopPropagation(); events.click(locate(e.currentTarget)); }}
    />;
  })}</>;
});
