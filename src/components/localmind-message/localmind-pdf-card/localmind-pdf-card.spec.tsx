import { describe, expect, it, jest } from '@jest/globals';
import { newSpecPage } from '@stencil/core/testing';
import { LocalMindPdfCard } from './localmind-pdf-card';

jest.mock('../../../utils/pdf-viewer', () => ({
  fetchPdfBytes: jest.fn(async () => new Uint8Array([37, 80, 68, 70])),
  loadPdfJs: jest.fn(async () => ({
    getDocument: () => ({
      promise: Promise.resolve({
        numPages: 3,
        getPage: async () => ({
          getViewport: () => ({ width: 595, height: 842 }),
          render: () => ({ promise: Promise.resolve() }),
        }),
        destroy: async () => undefined,
      }),
    }),
  })),
  downloadPdfAttachment: jest.fn(async () => undefined),
  openPdfInNewTab: jest.fn(async () => undefined),
}));

describe('localmind-pdf-card', () => {
  it('renders filename, page count, size, and emits fullscreenPdfRequested on click', async () => {
    const page = await newSpecPage({
      components: [LocalMindPdfCard],
      html: '<localmind-pdf-card></localmind-pdf-card>',
    });

    const emitSpy = jest.fn();
    page.root!.addEventListener('fullscreenPdfRequested', emitSpy);
    page.rootInstance.pdf = {
      type: 'pdf',
      name: 'invoice.pdf',
      url: '/api/files/pdf_123.pdf',
      size: '14.2 KB',
      pageCount: 3,
    };
    await page.waitForChanges();

    expect(page.root!.shadowRoot!.querySelector('.pdf-name')?.textContent?.trim()).toBe('invoice.pdf');
    expect(page.root!.shadowRoot!.querySelector('.pdf-subtitle')?.textContent).toContain('3 pages');
    expect(page.root!.shadowRoot!.querySelector('.pdf-subtitle')?.textContent).toContain('14.2 KB');

    const fullscreenBtn = page.root!.shadowRoot!.querySelector<HTMLButtonElement>('button[aria-label="View PDF fullscreen"]');
    expect(fullscreenBtn).toBeTruthy();
    fullscreenBtn!.click();
    expect(emitSpy).toHaveBeenCalledTimes(1);
  });
});
