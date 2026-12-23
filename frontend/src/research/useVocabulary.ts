import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { SentenceItem, WordGlossToken } from '../types/paper';
import { getMastered, postHits, type Hit } from './api';

export const termKey = (value: string) => value.normalize('NFKC').toLowerCase().replace(/’/g, "'")
  .replace(/\s+/g, ' ').replace(/^[\s:;'".,!?()[\]{}]+|[\s:;'".,!?()[\]{}]+$/g, '');

export function useVocabulary(onError: (message: string) => void) {
  const [mastered, setMastered] = useState<Set<string>>(new Set());
  const pending = useRef(new Map<string, Hit[]>());
  const inflight = useRef(new Set<Promise<void>>());
  const timer = useRef<number | null>(null);
  const refresh = useCallback(() => {
    void getMastered().then((items) => {
      setMastered((old) => old.size === items.length && items.every((t) => old.has(t)) ? old : new Set(items));
    }).catch(() => onError('无法读取已掌握词，暂时显示全部词注。'));
  }, [onError]);
  const flush = useCallback(async () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    for (const [id, hits] of pending.current) {
      pending.current.delete(id);
      while (hits.length) {
        const group = hits.splice(0, 100);
        const request = postHits(id, group).then(() => undefined).catch(() => {
          onError('部分生词记录未保存，请检查本地服务。');
        });
        inflight.current.add(request);
        void request.finally(() => inflight.current.delete(request));
      }
    }
    await Promise.all(inflight.current);
  }, [onError]);
  const record = useCallback((id: string, hits: Hit[]) => {
    if (!hits.length) return;
    const group = pending.current.get(id) ?? [];
    for (const hit of hits) {
      const term = termKey(hit.term);
      if (!term || term.length > 100 || mastered.has(term)) continue;
      group.push({ ...hit, term, zh: hit.zh.slice(0, 295), context: hit.context.slice(0, 470) });
    }
    pending.current.set(id, group);
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void flush(), 300);
  }, [flush, mastered]);
  const recordGloss = useCallback((s: SentenceItem, tokens: WordGlossToken[]) => {
    const unique = new Map<string, Hit>();
    for (const t of tokens) {
      const term = termKey(t.lemma || t.word);
      if (t.is_punctuation || term.length < 2 || unique.has(term)) continue;
      unique.set(term, { term, zh: t.zh, page_num: s.page_num, mode: 'gloss', context: s.source_text });
    }
    record(s.paper_id, [...unique.values()]);
  }, [record]);

  useEffect(() => {
    refresh();
    const pagehide = () => void flush();
    const visibility = () => { if (document.hidden) pagehide(); else refresh(); };
    window.addEventListener('pagehide', pagehide);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      window.removeEventListener('pagehide', pagehide);
      document.removeEventListener('visibilitychange', visibility);
      pagehide();
    };
  }, [flush, refresh]);
  return useMemo(() => ({ mastered, refresh, record, recordGloss, flush }), [mastered, refresh, record, recordGloss, flush]);
}
