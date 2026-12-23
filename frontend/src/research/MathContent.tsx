import { useEffect, useRef } from 'react';
import katex from 'katex';
import 'katex/dist/katex.min.css';
import type { ContentKind } from './api';

export function MathText({ text, inline = false }: { text: string; inline?: boolean }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const formula = text.trim().replace(/^(?:\${1,2}|\\\[|\\\()|(?:\${1,2}|\\\]|\\\))$/g, '');
    try {
      katex.render(formula, node, {
        throwOnError: true, displayMode: !inline, trust: false, strict: 'ignore',
        maxExpand: 500, maxSize: 25, output: 'htmlAndMathml',
      });
      node.removeAttribute('data-error');
    } catch {
      node.textContent = text;
      node.dataset.error = 'true';
    }
  }, [text, inline]);
  return <span ref={ref} className={inline ? 'pl-inline-math' : 'pl-formula'} />;
}

export function WithMath({ text }: { text: string }) {
  return <>{text.split(/(\$\$[\s\S]*?\$\$|\$[^$\n]+\$|\\\([\s\S]*?\\\)|\\\[[\s\S]*?\\\])/g).map((s, i) =>
    i % 2 ? <MathText text={s} key={i} inline={!(s.startsWith('$$') || s.startsWith('\\['))}/> : s)}</>;
}

export default function MathContent({ kind, text }: { kind: ContentKind; text: string }) {
  if (kind === 'formula') return <MathText text={text}/>;
  if (kind === 'table') {
    const rows = text.split(/\r?\n/).filter(s => s.includes('|')).map(s => s.trim().replace(/^\||\|$/g, '')
      .split(/(?<!\\)\|/).map(item => item.trim().replace(/\\\|/g, '|')));
    if (rows.length >= 2 && rows[1]?.every(s => /^:?-{2,}:?$/.test(s))) {
      return <div className="pl-table-frame"><table><thead><tr>
        {rows[0]?.map((t, i) => <th key={i}><WithMath text={t}/></th>)}
      </tr></thead><tbody>{rows.slice(2).map((row, i) => <tr key={i}>
        {row.map((s, j) => <td key={j}><WithMath text={s}/></td>)}
      </tr>)}</tbody></table></div>;
    }
  }
  return <div className="pl-pre"><WithMath text={text}/></div>;
}
