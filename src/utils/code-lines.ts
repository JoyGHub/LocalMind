const SPAN_OR_NEWLINE_REGEX = /<(\/?)span([^>]*)>|\r?\n/gi;

/**
 * Splits syntax-highlighted HTML (containing nested `<span>` tags from highlight.js)
 * into balanced per-line HTML strings by closing open spans before each newline and
 * reopening them on the next line.
 */
export function splitHighlightedHtmlIntoLines(html: string): string[] {
  const lines: string[] = [];
  const openTags: string[] = [];
  let currentLine = '';
  let lastIndex = 0;

  SPAN_OR_NEWLINE_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = SPAN_OR_NEWLINE_REGEX.exec(html)) !== null) {
    const matchIndex = match.index;
    if (matchIndex > lastIndex) {
      currentLine += html.slice(lastIndex, matchIndex);
    }

    const token = match[0];
    if (token === '\n' || token === '\r\n') {
      if (openTags.length > 0) {
        currentLine += '</span>'.repeat(openTags.length);
      }
      lines.push(currentLine);
      currentLine = openTags.join('');
    } else if (match[1] === '/') {
      if (openTags.length > 0) {
        openTags.pop();
        currentLine += '</span>';
      }
    } else {
      const openTag = `<span${match[2]}>`;
      openTags.push(openTag);
      currentLine += openTag;
    }

    lastIndex = SPAN_OR_NEWLINE_REGEX.lastIndex;
  }

  if (lastIndex < html.length) {
    currentLine += html.slice(lastIndex);
  }
  if (openTags.length > 0) {
    currentLine += '</span>'.repeat(openTags.length);
  }
  lines.push(currentLine);

  return lines;
}

export interface FormattedCodeLines {
  html: string;
  lineCount: number;
  hasLineNumbers: boolean;
}

/**
 * Wraps multi-line (2+ lines) highlighted code into per-line spans for CSS line-number
 * gutters while keeping 1-line blocks untouched.
 */
export function formatCodeBlockLinesHtml(highlightedHtml: string, trimmedText: string): FormattedCodeLines {
  if (trimmedText.length === 0) {
    return { html: highlightedHtml, lineCount: 0, hasLineNumbers: false };
  }

  const lineCount = trimmedText.split(/\r?\n/).length;
  if (lineCount < 2) {
    return { html: highlightedHtml, lineCount, hasLineNumbers: false };
  }

  const htmlLines = splitHighlightedHtmlIntoLines(highlightedHtml);
  const wrapped = htmlLines
    .map(lineHtml => `<span class="code-line"><span class="code-line-content">${lineHtml}</span></span>`)
    .join('');

  return {
    html: wrapped,
    lineCount: htmlLines.length,
    hasLineNumbers: true,
  };
}
