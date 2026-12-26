import { afterAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { generatePdfTool } from './generate-pdf.tool';
import { settingsState } from '../settings.service';

describe('generate_pdf tool', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    settingsState.pdfBrowserPath = '';
    jest.restoreAllMocks();
  });

  afterAll(() => {
    globalThis.fetch = originalFetch;
  });

  it('infers blank mode when called with empty args and returns a pdf attachment', async () => {
    const fetchMock = jest.fn<typeof fetch>().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        status: 'success',
        fileName: 'empty.pdf',
        storedFileName: 'pdf_abc123.pdf',
        url: '/api/files/pdf_abc123.pdf',
        sizeBytes: 1240,
        pageCount: 2,
        warnings: [],
      }),
    } as Response);
    globalThis.fetch = fetchMock;

    const result: any = await generatePdfTool.execute({ pages: 2, filename: 'empty.pdf' });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
    expect(body.mode).toBe('blank');
    expect(body.pages).toBe(2);
    expect(result.status).toBe('success');
    expect(result.pageCount).toBe(2);
    expect(result.attachment).toMatchObject({
      type: 'pdf',
      name: 'empty.pdf',
      url: '/api/files/pdf_abc123.pdf',
      pageCount: 2,
      storedFileName: 'pdf_abc123.pdf',
    });
  });

  it('allows single-word markdown content and forwards conversation images', async () => {
    const fetchMock = jest.fn<typeof fetch>().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        status: 'success',
        fileName: 'word.pdf',
        storedFileName: 'pdf_word.pdf',
        url: '/api/files/pdf_word.pdf',
        sizeBytes: 2048,
        pageCount: 1,
        warnings: [],
      }),
    } as Response);
    globalThis.fetch = fetchMock;

    const result: any = await generatePdfTool.execute(
      { content: 'Hello', filename: 'word.pdf', margins: '0mm', page_size: 'Letter' },
      {
        conversationImages: [
          {
            id: 'img_1',
            source: 'generated',
            messageId: 'm1',
            role: 'user',
            imageData: '/api/image-gen/images/pic.png',
          },
        ],
      },
    );

    const body = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
    expect(body.mode).toBe('markdown');
    expect(body.html).toContain('Hello');
    expect(body.margins).toBe('0mm');
    expect(body.page_size).toBe('Letter');
    expect(body.image_map).toMatchObject({ img_1: '/api/image-gen/images/pic.png' });
    expect(result.status).toBe('success');
  });

  it('supports custom HTML + CSS mode and surfaces backend errors cleanly', async () => {
    globalThis.fetch = jest.fn<typeof fetch>().mockResolvedValue({
      ok: false,
      status: 400,
      json: async () => ({ error: 'No Chromium browser found.' }),
    } as Response);

    const result: any = await generatePdfTool.execute({
      mode: 'html',
      html: '<div>Custom</div>',
      css: 'body { margin: 0; }',
    });

    expect(result.error).toContain('No Chromium browser found.');
  });
});
