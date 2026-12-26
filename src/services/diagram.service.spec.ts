import { newSpecPage } from '@stencil/core/testing';
import { describe, expect, it } from '@jest/globals';
import { sanitizeDiagramSvg } from './diagram.service';
import { LocalMindFullscreenDiagram } from '../components/localmind-message/localmind-fullscreen-diagram/localmind-fullscreen-diagram';

describe('Diagram SVG sanitization (Report 15)', () => {
  it('strips scripts, foreignObject, event handlers, javascript: links, and external CSS imports', () => {
    const maliciousSvg = [
      '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)">',
      '<style>@import url("https://evil.example/exfil.css"); .node { fill: #fff; background: url(https://evil.example/bg.png); marker-end: url(#arrowhead); }</style>',
      '<script>alert("xss")</script>',
      '<foreignObject width="100" height="50"><img src="x" onerror="alert(2)"></foreignObject>',
      '<a href="javascript:alert(3)"><text>Click</text></a>',
      '<a href="https://example.com/docs"><text>Safe Link</text></a>',
      '<g onclick="alert(4)"><rect width="10" height="10" /><text>Node A</text></g>',
      '</svg>',
    ].join('');

    const sanitized = sanitizeDiagramSvg(maliciousSvg);
    expect(sanitized).not.toMatch(/<script/i);
    expect(sanitized).not.toMatch(/<foreignObject/i);
    expect(sanitized).not.toMatch(/onerror\s*=/i);
    expect(sanitized).not.toMatch(/onload\s*=/i);
    expect(sanitized).not.toMatch(/onclick\s*=/i);
    expect(sanitized).not.toMatch(/javascript:/i);
    expect(sanitized).not.toMatch(/@import/i);
    expect(sanitized).not.toContain('https://evil.example/bg.png');
    expect(sanitized).toContain('url(#arrowhead)');
    expect(sanitized).toContain('Node A');
    expect(sanitized).toContain('https://example.com/docs');
  });

  it('sanitizes raw SVG markup passed to localmind-fullscreen-diagram', async () => {
    const page = await newSpecPage({
      components: [LocalMindFullscreenDiagram],
      html: '<localmind-fullscreen-diagram></localmind-fullscreen-diagram>',
    });

    page.rootInstance.svg =
      '<svg onload="alert(1)"><script>alert(2)</script><rect width="20" height="20" onclick="alert(3)"></rect><text>Clean</text></svg>';
    await page.waitForChanges();

    const html = page.root!.shadowRoot!.querySelector('.fullscreen-diagram')?.innerHTML || '';
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/onload/i);
    expect(html).not.toMatch(/onclick/i);
    expect(html).toContain('Clean');
  });
});
