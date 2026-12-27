import { describe, expect, it } from '@jest/globals';
import { formatCodeBlockLinesHtml, splitHighlightedHtmlIntoLines } from './code-lines';

describe('code-lines utilities', () => {
  it('balances multi-line highlight.js spans across line breaks', () => {
    const highlighted = '<span class="hljs-comment">/* line 1\nline 2\nline 3 */</span>\n<span class="hljs-keyword">const</span> x = 1;';
    const lines = splitHighlightedHtmlIntoLines(highlighted);

    expect(lines).toEqual([
      '<span class="hljs-comment">/* line 1</span>',
      '<span class="hljs-comment">line 2</span>',
      '<span class="hljs-comment">line 3 */</span>',
      '<span class="hljs-keyword">const</span> x = 1;',
    ]);
  });

  it('preserves nested spans across CRLF line breaks', () => {
    const highlighted = '<span class="a">outer <span class="b">inner\r\nnext</span> end</span>';
    const lines = splitHighlightedHtmlIntoLines(highlighted);

    expect(lines).toEqual([
      '<span class="a">outer <span class="b">inner</span></span>',
      '<span class="a"><span class="b">next</span> end</span>',
    ]);
  });

  it('keeps single-line code blocks without line number wrappers', () => {
    const res = formatCodeBlockLinesHtml('<span class="hljs-built_in">npm</span> install', 'npm install');
    expect(res).toEqual({
      html: '<span class="hljs-built_in">npm</span> install',
      lineCount: 1,
      hasLineNumbers: false,
    });
  });

  it('wraps multi-line (2+) code blocks in .code-line and .code-line-content spans including blank lines', () => {
    const res = formatCodeBlockLinesHtml('line 1\n\nline 3', 'line 1\n\nline 3');
    expect(res.hasLineNumbers).toBe(true);
    expect(res.lineCount).toBe(3);
    expect(res.html).toBe(
      '<span class="code-line"><span class="code-line-content">line 1</span></span>' +
        '<span class="code-line"><span class="code-line-content"></span></span>' +
        '<span class="code-line"><span class="code-line-content">line 3</span></span>',
    );
  });
});
