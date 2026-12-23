import React from 'react';

function renderInlineMarkdown(text: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  const pattern = /(\*\*[^*]+\*\*|`[^`]+`|\*[^*]+\*)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null = pattern.exec(text);
  let keyIdx = 0;

  while (match !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith('**') && token.endsWith('**')) {
      nodes.push(<strong key={`b-${keyIdx++}`}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith('`') && token.endsWith('`')) {
      nodes.push(<code key={`c-${keyIdx++}`}>{token.slice(1, -1)}</code>);
    } else if (token.startsWith('*') && token.endsWith('*')) {
      nodes.push(<em key={`i-${keyIdx++}`}>{token.slice(1, -1)}</em>);
    }
    lastIndex = match.index + token.length;
    match = pattern.exec(text);
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

export function renderMarkdownNodes(markdown: string): React.ReactNode[] {
  const lines = markdown.split(/\r?\n/);
  const elements: React.ReactNode[] = [];
  let listItems: React.ReactNode[] = [];
  let quoteLines: string[] = [];
  let keyCounter = 0;

  const flushList = (): void => {
    if (listItems.length > 0) {
      elements.push(<ul key={`ul-${keyCounter++}`}>{listItems}</ul>);
      listItems = [];
    }
  };

  const flushQuote = (): void => {
    if (quoteLines.length > 0) {
      elements.push(
        <blockquote key={`bq-${keyCounter++}`}>
          {quoteLines.map((line, idx) => (
            <p key={`bqp-${idx}`}>{renderInlineMarkdown(line)}</p>
          ))}
        </blockquote>,
      );
      quoteLines = [];
    }
  };

  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    if (!line.trim()) {
      flushList();
      flushQuote();
      continue;
    }

    if (line.startsWith('> ')) {
      flushList();
      quoteLines.push(line.slice(2));
      continue;
    }
    flushQuote();

    if (/^[-*]\s+/.test(line)) {
      listItems.push(
        <li key={`li-${keyCounter++}`}>{renderInlineMarkdown(line.replace(/^[-*]\s+/, ''))}</li>,
      );
      continue;
    }
    flushList();

    if (line.startsWith('### ')) {
      elements.push(<h4 key={`h4-${keyCounter++}`}>{renderInlineMarkdown(line.slice(4))}</h4>);
    } else if (line.startsWith('## ')) {
      elements.push(<h3 key={`h3-${keyCounter++}`}>{renderInlineMarkdown(line.slice(3))}</h3>);
    } else if (line.startsWith('# ')) {
      elements.push(<h2 key={`h2-${keyCounter++}`}>{renderInlineMarkdown(line.slice(2))}</h2>);
    } else if (/^---+$/.test(line.trim())) {
      elements.push(<hr key={`hr-${keyCounter++}`} />);
    } else {
      elements.push(<p key={`p-${keyCounter++}`}>{renderInlineMarkdown(line)}</p>);
    }
  }

  flushList();
  flushQuote();
  return elements;
}
