import { describe, expect, it, jest } from '@jest/globals';
import hljs from 'highlight.js';
import katex from 'katex';
import { MarkdownService, escapeHtml } from './markdown.service';

describe('MarkdownService security sanitization', () => {
  it('strips inline scripts, iframes, svgs, and event handler attributes', () => {
    const payload = [
      'Hello <script>alert(1)</script>',
      '<img src="https://example.com/a.png" onerror="fetch(\'http://localhost:5000/api/tools/execute_code\')">',
      '<svg onload="alert(2)"><circle cx="10" cy="10" r="5" /></svg>',
      '<iframe src="https://evil.example"></iframe>',
      '<a href="https://example.com" onclick="alert(3)">safe</a>',
    ].join('\n\n');

    const html = MarkdownService.render(payload);
    expect(html).not.toContain('<script');
    expect(html).not.toContain('alert(1)');
    expect(html).not.toContain('onerror');
    expect(html).not.toContain('<svg');
    expect(html).not.toContain('<iframe');
    expect(html).not.toContain('onclick');
    expect(html).toContain('Hello');
    expect(html).toContain('safe');
  });

  it('removes javascript: and data: link schemes and hardens https links', () => {
    const md = [
      '[bad js](javascript:alert(1))',
      '[bad data](data:text/html,<script>alert(1)</script>)',
      '[good](https://example.com/docs)',
    ].join(' ');

    const html = MarkdownService.render(md);
    expect(html).not.toMatch(/href\s*=\s*["']\s*javascript:/i);
    expect(html).not.toMatch(/href\s*=\s*["']\s*data:/i);
    expect(html).toContain('href="https://example.com/docs"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
  });

  it('prevents fenced code block info-string attribute/tag breakout', () => {
    const md = '```python" onclick="alert(1)"><img src=x onerror=alert(2)>\nprint("<script>x</script>")\n```';
    const html = MarkdownService.render(md);
    const host = document.createElement('div');
    host.innerHTML = html;

    expect(html).not.toContain('onclick');
    expect(html).not.toContain('onerror');
    expect(host.querySelector('script')).toBeNull();
    expect(host.querySelector('img')).toBeNull();
    expect(host.querySelector('localmind-code-download')).not.toBeNull();
    expect(host.querySelector('sl-copy-button')).not.toBeNull();
    expect(host.querySelector('code')?.textContent).toContain('print("<script>x</script>")');
  });

  it('safely escapes raw text when hljs or katex throws', () => {
    const hljsSpy = jest.spyOn(hljs, 'highlightAuto').mockImplementation(() => {
      throw new Error('boom');
    });
    const katexSpy = jest.spyOn(katex, 'renderToString').mockImplementation(() => {
      throw new Error('bad math');
    });

    try {
      const codeHtml = MarkdownService.render('```\n<img src=x onerror=alert(1)>\n```');
      const codeHost = document.createElement('div');
      codeHost.innerHTML = codeHtml;
      expect(codeHost.querySelector('img')).toBeNull();
      expect(codeHost.querySelector('code')?.innerHTML).toContain('&lt;img');

      const mathHtml = MarkdownService.render('$<img src=x onerror=alert(1)>$');
      const mathHost = document.createElement('div');
      mathHost.innerHTML = mathHtml;
      expect(mathHost.querySelector('img')).toBeNull();
      expect(mathHtml).toContain('&lt;img');
    } finally {
      hljsSpy.mockRestore();
      katexSpy.mockRestore();
    }
  });

  it('preserves legitimate markdown, syntax highlighting, KaTeX, copy button, and code download', () => {
    const md = [
      '# Title',
      '',
      'Inline math $E = mc^2$ works.',
      '',
      '```js',
      'const x = "a & b < c";',
      '```',
    ].join('\n');

    const html = MarkdownService.render(md);
    expect(html).toContain('<h1>Title</h1>');
    expect(html).toContain('katex');
    expect(html).toContain('<localmind-code-download');
    expect(html).toContain('extension="js"');
    expect(html).toContain('<sl-copy-button');
    expect(html).toContain('class="hljs js"');
    expect(escapeHtml(`a&b<c>"d"'e'`)).toBe('a&amp;b&lt;c&gt;&quot;d&quot;&#39;e&#39;');
  });

  it('renders block display math, \\sqrt SVGs, \\boxed, and \\(...\\)/\\[...\\] while still blocking raw Markdown SVGs and unsafe LaTeX', () => {
    const md = [
      '**Metoda:** Mutăm termenul liber.',
      '$$x^2 = 25 \\implies x = \\pm\\sqrt{25} = \\pm 5$$',
      '**Soluții:** $\\boxed{x_1 = -5, x_2 = 5}$',
      '',
      'Inline \\(3x\\) and display:',
      '\\[\\frac{1}{2}\\]',
      '',
      'Unsafe markdown SVG: <svg onload="alert(1)"><circle r="5"/></svg>',
      'Unsafe LaTeX link: $\\href{javascript:alert(1)}{click}$',
    ].join('\n');

    const html = MarkdownService.render(md);
    const host = document.createElement('div');
    host.innerHTML = html;

    // Display math broke out into its own block separate from Metoda and Soluții paragraphs
    const paragraphs = Array.from(host.querySelectorAll('p')).map(p => p.textContent || '');
    expect(paragraphs.some(text => text.includes('Metoda:') && !text.includes('Soluții:'))).toBe(true);
    expect(paragraphs.some(text => text.includes('Soluții:') && !text.includes('Metoda:'))).toBe(true);

    // KaTeX SVG radical for \sqrt{25} is preserved inside .katex-html
    const katexSvgs = host.querySelectorAll('.katex-html svg');
    expect(katexSvgs.length).toBeGreaterThan(0);

    // \boxed and \(...\) / \[...\] rendered via KaTeX
    expect(host.querySelector('.katex-html .fbox')).not.toBeNull();
    expect(host.querySelectorAll('.katex-display').length).toBe(2);

    // Raw Markdown SVG and unsafe LaTeX javascript: link remain blocked
    expect(html).not.toContain('onload=');
    expect(html).not.toContain('<circle');
    expect(html).not.toMatch(/href\s*=\s*["']\s*javascript:/i);
  });

  it('does not treat currency values as inline math', () => {
    const md = 'The price is $5 and $10 (or $5-$10), while $x^2 + 1$ is math.';
    const html = MarkdownService.render(md);
    const host = document.createElement('div');
    host.innerHTML = html;

    expect(host.querySelectorAll('.katex')).toHaveLength(1);
    expect(host.textContent).toContain('$5 and $10 (or $5-$10)');
  });

  it('renders header metadata (language badge, line count, and actions) for normal code blocks', () => {
    const md = ['```python', 'def add(a, b):', '    return a + b', '```', '', '```', 'plain line', '```'].join('\n');
    const html = MarkdownService.render(md);
    const host = document.createElement('div');
    host.innerHTML = html;

    const containers = host.querySelectorAll('.code-block-container');
    expect(containers).toHaveLength(2);

    expect(containers[0].querySelector('.language-tag')?.textContent).toBe('python');
    expect(containers[0].querySelector('.code-line-count')?.textContent).toBe('2 lines');
    expect(containers[0].querySelector('localmind-code-download')).not.toBeNull();
    expect(containers[0].querySelector('sl-copy-button')?.hasAttribute('hoist')).toBe(true);

    expect(containers[1].querySelector('.language-tag')?.textContent).toBe('text');
    expect(containers[1].querySelector('.code-line-count')?.textContent).toBe('1 line');
    expect(containers[0].querySelector('pre.code-block.has-line-numbers')).not.toBeNull();
    expect(containers[0].querySelectorAll('.code-line')).toHaveLength(2);
    expect(containers[1].querySelector('pre.code-block.has-line-numbers')).toBeNull();
    expect(containers[1].querySelectorAll('.code-line')).toHaveLength(0);
  });

  it('resolves explicit filenames into header + download and symbol-inferred filenames into download only', () => {
    const md = [
      '### `src/services/UserService.cs`',
      '',
      '```cs',
      'public class UserService',
      '{',
      '    public string GetName() => "Ada";',
      '}',
      '```',
      '',
      'Here is a helper class:',
      '',
      '```cs',
      'public class OrderProcessor',
      '{',
      '    public void Run() {}',
      '}',
      '```',
      '',
      '```ts title="utils/date.ts"',
      'export const today = () => new Date();',
      '```',
      '',
      '```python',
      '# scraper.py',
      'import urllib.request',
      '```',
    ].join('\n');

    const html = MarkdownService.render(md);
    const host = document.createElement('div');
    host.innerHTML = html;

    const containers = host.querySelectorAll('.code-block-container');
    expect(containers).toHaveLength(4);

    // 1. Explicit from preceding markdown heading -> shown in header AND passed to download
    expect(containers[0].querySelector('.code-filename')?.textContent).toBe('UserService.cs');
    expect(containers[0].querySelector('localmind-code-download')?.getAttribute('filename')).toBe('UserService.cs');
    expect(containers[0].querySelectorAll('.code-line')).toHaveLength(4);

    // 2. Symbol-inferred -> NOT shown in header, passed to download only
    expect(containers[1].querySelector('.code-filename')).toBeNull();
    expect(containers[1].querySelector('localmind-code-download')?.getAttribute('filename')).toBe('OrderProcessor.cs');
    expect(containers[1].querySelectorAll('.code-line')).toHaveLength(4);

    // 3. Explicit from fence title -> shown in header, 1-line block has no line numbers
    expect(containers[2].querySelector('.code-filename')?.textContent).toBe('date.ts');
    expect(containers[2].querySelector('localmind-code-download')?.getAttribute('filename')).toBe('date.ts');
    expect(containers[2].querySelector('pre.code-block.has-line-numbers')).toBeNull();

    // 4. Explicit from top comment -> shown in header AND passed to download
    expect(containers[3].querySelector('.code-filename')?.textContent).toBe('scraper.py');
    expect(containers[3].querySelector('localmind-code-download')?.getAttribute('filename')).toBe('scraper.py');
    expect(containers[3].querySelectorAll('.code-line')).toHaveLength(2);
  });

  it('omits copy and download buttons in plainCodeBlocks mode for fenced, indented, and raw code tags', () => {
    const md = [
      'Thinking about code:',
      '',
      '```python',
      'x = 1',
      'print(x)',
      '```',
      '',
      'And an indented block:',
      '',
      '    const y = 2;',
      '    return y;',
      '',
      'Raw tags: <localmind-code-download code="a" extension="js"></localmind-code-download><sl-copy-button value="b"></sl-copy-button>',
      '',
      'Math still works: $E = mc^2$.',
    ].join('\n');

    const html = MarkdownService.render(md, { plainCodeBlocks: true });
    const host = document.createElement('div');
    host.innerHTML = html;

    expect(host.querySelector('localmind-code-download')).toBeNull();
    expect(host.querySelector('sl-copy-button')).toBeNull();
    expect(host.querySelector('.code-block-container')).toBeNull();
    expect(host.querySelector('.code-header')).toBeNull();

    const plainBlocks = host.querySelectorAll('pre.code-block-plain > code');
    expect(plainBlocks).toHaveLength(2);
    expect(plainBlocks[0].textContent).toContain('print(x)');
    expect(plainBlocks[1].textContent).toContain('const y = 2;');
    expect(host.querySelector('.katex')).not.toBeNull();
  });
});
