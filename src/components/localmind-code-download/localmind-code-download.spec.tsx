import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { newSpecPage } from '@stencil/core/testing';
import { LocalMindCodeDownload } from './localmind-code-download';

describe('localmind-code-download', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('uses explicit sanitized filename for tooltip, aria-label, and download attribute', async () => {
    const page = await newSpecPage({
      components: [LocalMindCodeDownload],
      html: `<localmind-code-download code="${encodeURIComponent('public class Program {}')}" extension="cs" filename="Program.cs"></localmind-code-download>`,
    });

    const tooltip = page.root?.shadowRoot?.querySelector('sl-tooltip');
    const button = page.root?.shadowRoot?.querySelector('button.download-btn') as HTMLButtonElement | null;
    expect(tooltip?.getAttribute('content')).toBe('Download Program.cs');
    expect(button?.getAttribute('aria-label')).toBe('Download Program.cs');

    const createObjectURL = jest.fn(() => 'blob:mock');
    const revokeObjectURL = jest.fn();
    (URL as any).createObjectURL = createObjectURL;
    (URL as any).revokeObjectURL = revokeObjectURL;

    let downloadedName = '';
    const origCreateElement = document.createElement.bind(document);
    jest.spyOn(document, 'createElement').mockImplementation(((tagName: string, options?: any) => {
      const el = origCreateElement(tagName, options);
      if (tagName.toLowerCase() === 'a') {
        (el as HTMLAnchorElement).click = jest.fn(() => {
          downloadedName = (el as HTMLAnchorElement).download;
        });
      }
      return el;
    }) as typeof document.createElement);

    button?.click();
    expect(downloadedName).toBe('Program.cs');
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:mock');
  });

  it('falls back to snippet.<ext> when filename is omitted or unsafe', async () => {
    const page = await newSpecPage({
      components: [LocalMindCodeDownload],
      html: `<localmind-code-download code="${encodeURIComponent('Write-Host hi')}" extension="powershell" filename="../../CON.ps1"></localmind-code-download>`,
    });

    const tooltip = page.root?.shadowRoot?.querySelector('sl-tooltip');
    const button = page.root?.shadowRoot?.querySelector('button.download-btn');
    expect(tooltip?.getAttribute('content')).toBe('Download snippet.ps1');
    expect(button?.getAttribute('aria-label')).toBe('Download snippet.ps1');
  });
});
