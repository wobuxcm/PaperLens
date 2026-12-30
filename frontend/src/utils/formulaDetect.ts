/**
 * Formula garble detection and vision-model LaTeX normalization utilities.
 * Zero-dependency, strict TypeScript.
 */

export interface GarbledFormulaResult {
  isLikelyGarbled: boolean;
  reason: string;
}

const REPLACEMENT_CHAR_RE = /\uFFFD/;
const PUA_CHAR_RE = /[\uE000-\uF8FF]/;
const CID_TOKEN_RE = /\(cid:\d+\)/i;
const CONTROL_CHAR_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

// Classic PDF Symbol/Times font encoding mojibake for parentheses/operators, e.g. ðxÞ
const SYMBOL_FONT_MOJIBAKE_RE = /ð[^ðÞ\n]{1,18}Þ/;

// Clean LaTeX indicators (must not be flagged as garbled unless PUA/replacement chars exist)
const LATEX_DELIM_RE =
  /\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|\\\([\s\S]+?\\\)|\$[^$\n]+\$/;
const LATEX_COMMAND_RE =
  /\\(?:frac|dfrac|tfrac|sum|int|iint|oint|prod|sqrt|alpha|beta|gamma|delta|epsilon|varepsilon|theta|vartheta|lambda|mu|nu|xi|pi|rho|sigma|tau|phi|varphi|psi|omega|Gamma|Delta|Theta|Lambda|Xi|Pi|Sigma|Phi|Psi|Omega|partial|nabla|infty|cdot|cdots|ldots|times|div|pm|mp|leq|geq|neq|approx|equiv|sim|propto|in|notin|subset|subseteq|cup|cap|forall|exists|to|rightarrow|leftarrow|Rightarrow|Leftrightarrow|mathbb|mathcal|mathbf|mathrm|mathit|text|operatorname|begin|end|left|right|hat|tilde|bar|vec|dot|ddot|overline|underline|lim|log|exp|sin|cos|tan|arg|max|min|sup|inf)\b/;

const ADVANCED_MATH_SYMBOL_RE =
  /[\u2200-\u22FF\u2190-\u21FF\u2A00-\u2AFF\u0370-\u03FF\u2070-\u209F]/;
const ANY_MATH_OPERATOR_RE =
  /[=+\-−×÷±·*/^_<>|∑∏∫∂∇√∞≈≠≤≥∈∉⊂⊃∪∩→←↔⇒⇔∀∃\u2200-\u22FF\u2190-\u21FF\u0370-\u03FF]/;
const SINGLE_SYMBOL_TOKEN_RE = /^[A-Za-z0-9\u0370-\u03FF]$/;
const PURE_MATH_OP_TOKEN_RE = /^[=+\-−×÷±·*/^_<>|()[\]{},.:;∑∏∫∂∇√∞≈≠≤≥∈∉⊂⊃∪∩→←↔⇒⇔∀∃]+$/;
const NORMAL_EN_WORD_RE = /^[A-Za-z]{4,}$/;
const CJK_CHAR_RE = /[\u4E00-\u9FFF]/g;

/**
 * Detect whether raw text extracted from a PDF region is likely a garbled math formula
 * (missing font mappings, PUA glyphs, CID codes, or fragmented single-character/symbol layout).
 * Clean LaTeX and ordinary English/Chinese prose return `{ isLikelyGarbled: false, reason: '' }`.
 */
export function detectGarbledFormulaText(text: string): GarbledFormulaResult {
  const trimmed = text.trim();
  if (!trimmed) {
    return { isLikelyGarbled: false, reason: '' };
  }

  // 1. Definitive font-mapping corruption signals (always garbled, even inside mixed text)
  if (REPLACEMENT_CHAR_RE.test(trimmed)) {
    return {
      isLikelyGarbled: true,
      reason: '检测到 PDF 字体编码缺失替换符（\uFFFD）',
    };
  }

  if (PUA_CHAR_RE.test(trimmed)) {
    return {
      isLikelyGarbled: true,
      reason: '检测到 PDF 私有区字形编码（公式字体映射丢失）',
    };
  }

  if (CID_TOKEN_RE.test(trimmed)) {
    return {
      isLikelyGarbled: true,
      reason: '检测到 PDF 未映射字形编号 (cid)',
    };
  }

  if (CONTROL_CHAR_RE.test(trimmed)) {
    return {
      isLikelyGarbled: true,
      reason: '检测到异常不可见控制字符（疑似公式编码损坏）',
    };
  }

  if (SYMBOL_FONT_MOJIBAKE_RE.test(trimmed)) {
    return {
      isLikelyGarbled: true,
      reason: '检测到旧版 Symbol 字体编码错位（如 ð...Þ）',
    };
  }

  // 2. Clean LaTeX fast-path: valid LaTeX commands or math delimiters are not garbled
  if (LATEX_DELIM_RE.test(trimmed) || LATEX_COMMAND_RE.test(trimmed)) {
    return { isLikelyGarbled: false, reason: '' };
  }

  // 3. Prose guard: CJK-dominant text without corruption markers is normal Chinese prose
  const cjkMatches = trimmed.match(CJK_CHAR_RE);
  const cjkCount = cjkMatches ? cjkMatches.length : 0;
  if (cjkCount >= 6 && cjkCount / trimmed.length >= 0.25) {
    return { isLikelyGarbled: false, reason: '' };
  }

  // 4. Token-level fragmentation analysis for spaced PDF formula text
  const tokens = trimmed.split(/\s+/).filter((t) => t.length > 0);
  if (tokens.length < 3) {
    return { isLikelyGarbled: false, reason: '' };
  }

  let singleSymbolCount = 0;
  let mathOpTokenCount = 0;
  let normalWordCount = 0;
  let hasAdvancedMath = ADVANCED_MATH_SYMBOL_RE.test(trimmed);
  let hasAnyMathOp = ANY_MATH_OPERATOR_RE.test(trimmed);

  for (const token of tokens) {
    const stripped = token.replace(/^[.,;:()[\]{}]+|[.,;:()[\]{}]+$/g, '');
    if (SINGLE_SYMBOL_TOKEN_RE.test(token)) {
      singleSymbolCount += 1;
    } else if (PURE_MATH_OP_TOKEN_RE.test(token)) {
      mathOpTokenCount += 1;
    } else if (NORMAL_EN_WORD_RE.test(stripped)) {
      normalWordCount += 1;
    }
  }

  const fragmentedRatio = (singleSymbolCount + mathOpTokenCount) / tokens.length;
  const normalWordRatio = normalWordCount / tokens.length;

  // Guard normal English prose that happens to cite an inline variable like "k = 5"
  if (normalWordCount >= 4 && normalWordRatio >= 0.35) {
    return { isLikelyGarbled: false, reason: '' };
  }

  // Signal A: Advanced Unicode math/Greek symbols mixed with fragmented single chars
  // e.g. "x i = 1 ∑ α", "∂ L ∂ θ = 0", "f ( x ) = ∑ i y i"
  if (
    hasAdvancedMath &&
    singleSymbolCount >= 2 &&
    fragmentedRatio >= 0.55
  ) {
    return {
      isLikelyGarbled: true,
      reason: '检测到零散单字符与数学符号混排（疑似 PDF 公式纯文本抽取失真）',
    };
  }

  // Signal B: Dense single-char + ASCII math operator soup without normal words
  // e.g. "f ( x ) = 1 / N * ( a 2 + b 2 )", "E = m c 2", "y i = w T x i + b"
  if (
    hasAnyMathOp &&
    tokens.length >= 4 &&
    singleSymbolCount >= 3 &&
    fragmentedRatio >= 0.68 &&
    normalWordRatio < 0.2
  ) {
    return {
      isLikelyGarbled: true,
      reason: '检测到高密度孤立字母与运算符碎片（疑似公式排版丢失）',
    };
  }

  // Signal C: Multi-line vertically shredded formula (superscripts/subscripts/limits split onto tiny lines)
  // e.g. "N\n∑\ni=1\nx\ni"
  const nonEmptyLines = trimmed
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (nonEmptyLines.length >= 4 && (hasAdvancedMath || hasAnyMathOp)) {
    let tinyMathLines = 0;
    for (const line of nonEmptyLines) {
      if (line.length <= 4 && !NORMAL_EN_WORD_RE.test(line)) {
        tinyMathLines += 1;
      }
    }
    if (tinyMathLines / nonEmptyLines.length >= 0.65 && normalWordCount <= 2) {
      return {
        isLikelyGarbled: true,
        reason: '检测到多行零碎公式上下标断行碎片',
      };
    }
  }

  return { isLikelyGarbled: false, reason: '' };
}

function unwrapOuterCodeFence(text: string): string {
  const match = text.match(/^```(?:latex|tex|math|markdown|md)?[ \t]*\n?([\s\S]*?)\n?```$/i);
  if (match && typeof match[1] === 'string') {
    return match[1].trim();
  }
  const tildeMatch = text.match(/^~~~(?:latex|tex|math|markdown|md)?[ \t]*\n?([\s\S]*?)\n?~~~$/i);
  if (tildeMatch && typeof tildeMatch[1] === 'string') {
    return tildeMatch[1].trim();
  }
  return text;
}

function unwrapSingleMathDelimiters(text: string): { unwrapped: string; changed: boolean } {
  if (text.startsWith('$$') && text.endsWith('$$') && text.length >= 4) {
    const inner = text.slice(2, -2).trim();
    // Only unwrap if there are no separate internal $$ blocks
    if (!inner.includes('$$')) {
      return { unwrapped: inner, changed: true };
    }
  }

  if (text.startsWith('\\[') && text.endsWith('\\]') && text.length >= 4) {
    const inner = text.slice(2, -2).trim();
    if (!inner.includes('\\[') && !inner.includes('\\]')) {
      return { unwrapped: inner, changed: true };
    }
  }

  if (text.startsWith('\\(') && text.endsWith('\\)') && text.length >= 4) {
    const inner = text.slice(2, -2).trim();
    if (!inner.includes('\\(') && !inner.includes('\\)')) {
      return { unwrapped: inner, changed: true };
    }
  }

  if (
    text.startsWith('$') &&
    text.endsWith('$') &&
    !text.startsWith('$$') &&
    !text.endsWith('$$') &&
    text.length >= 2
  ) {
    const inner = text.slice(1, -1).trim();
    if (!/(?<!\\)\$/.test(inner)) {
      return { unwrapped: inner, changed: true };
    }
  }

  return { unwrapped: text, changed: false };
}

/**
 * Clean up raw LaTeX returned by a vision model (stripping outer code fences and
 * redundant $/$$/\[/\] wrappers) into a canonical `$$\n...\n$$` display block.
 */
export function normalizeRecognizedLatex(raw: string): string {
  let cleaned = raw.replace(/\r\n?/g, '\n').trim();
  if (!cleaned) {
    return '';
  }

  // Strip up to 3 layers of outer fences or duplicate math delimiters
  for (let pass = 0; pass < 3; pass += 1) {
    const afterFence = unwrapOuterCodeFence(cleaned);
    const { unwrapped, changed } = unwrapSingleMathDelimiters(afterFence);
    const next = unwrapped.trim();
    if (next === cleaned && !changed) {
      break;
    }
    cleaned = next;
  }

  cleaned = cleaned.replace(/\n{3,}/g, '\n\n').trim();
  if (!cleaned) {
    return '';
  }

  // If the vision model returned multiple separate $$...$$ blocks, normalize each cleanly
  if (cleaned.includes('$$')) {
    const parts = cleaned
      .split(/\$\$/g)
      .map((part) => part.trim())
      .filter((part) => part.length > 0);
    if (parts.length > 0) {
      return parts.map((part) => `$$\n${part}\n$$`).join('\n\n');
    }
  }

  return `$$\n${cleaned}\n$$`;
}
