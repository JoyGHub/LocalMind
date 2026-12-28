import { describe, expect, it } from '@jest/globals';

import { AVAILABLE_TOOLS } from '../services/tools';
import { getToolLiveLabel, getToolStatus } from './tool-status';

const renderParts = (parts: Array<{ text: string; emphasis?: boolean }>) => parts.map(part => part.text).join('');

describe('tool-status', () => {
  it('provides non-default labels in both tenses for all registered tools except ask_user', () => {
    for (const tool of AVAILABLE_TOOLS) {
      if (tool.name === 'ask_user') continue;
      const call = { function: { name: tool.name, arguments: {} } };
      const present = renderParts(getToolStatus(call, 'present').parts);
      const past = renderParts(getToolStatus(call, 'past').parts);
      const fallbackName = tool.name.replace(/_/g, ' ');

      expect(present).not.toBe(`Running ${fallbackName}…`);
      expect(past).not.toBe(`Ran ${fallbackName}`);
      expect(present.endsWith('…')).toBe(true);
      expect(past.endsWith('…')).toBe(false);
    }
  });

  it('formats detailed arguments, URLs, languages, and unit conversions', () => {
    const search = getToolStatus({ function: { name: 'search_web', arguments: { query: 'ramen tokyo' } } }, 'past');
    expect(renderParts(search.parts)).toBe('Searched for ramen tokyo');
    expect(search.parts.find(part => part.emphasis)?.text).toBe('ramen tokyo');

    const fetchPage = getToolStatus(
      { function: { name: 'fetch_web_page', arguments: { url: 'https://example.com/docs/guide?tab=1#top' } } },
      'present',
    );
    expect(renderParts(fetchPage.parts)).toBe('Reading example.com/docs/guide…');

    const runCode = getToolStatus({ function: { name: 'execute_code', arguments: { language: 'python', code: 'print(1)' } } }, 'past');
    expect(renderParts(runCode.parts)).toBe('Ran Python');

    const convert = getToolStatus({ function: { name: 'convert_units', arguments: { from_unit: 'km', to_unit: 'mi' } } }, 'present');
    expect(renderParts(convert.parts)).toBe('Converting km to mi…');
    expect(convert.parts.filter(part => part.emphasis).map(part => part.text)).toEqual(['km', 'mi']);

    const editImage = getToolStatus({ function: { name: 'generate_image', arguments: { input_image: 'img_1', prompt: 'watercolor' } } }, 'past');
    expect(renderParts(editImage.parts)).toBe('Edited img_1');

    const askPresent = getToolStatus({ function: { name: 'ask_user', arguments: { question: 'Favorite color?' } } }, 'present');
    const askPast = getToolStatus({ function: { name: 'ask_user', arguments: { question: 'Favorite color?' } } }, 'past');
    expect(renderParts(askPresent.parts)).toBe('Asking Favorite color?…');
    expect(renderParts(askPast.parts)).toBe('Asked Favorite color?');

    expect(renderParts(getToolStatus({ function: { name: 'update_memory', arguments: {} } }, 'present').parts)).toBe('Updating a memory…');
    expect(renderParts(getToolStatus({ function: { name: 'update_memory', arguments: {} } }, 'past').parts)).toBe('Updated a memory');
    expect(renderParts(getToolStatus({ function: { name: 'delete_memory', arguments: {} } }, 'present').parts)).toBe('Deleting a memory…');
    expect(renderParts(getToolStatus({ function: { name: 'delete_memory', arguments: {} } }, 'past').parts)).toBe('Deleted a memory');
    expect(renderParts(getToolStatus({ function: { name: 'render_diff', arguments: { title: 'Config update' } } }, 'past').parts)).toBe('Created diff Config update');
    expect(renderParts(getToolStatus({ function: { name: 'render_map', arguments: { title: 'Lisbon Highlights' } } }, 'past').parts)).toBe('Created map Lisbon Highlights');
    expect(renderParts(getToolStatus({ function: { name: 'render_chart', arguments: { title: 'Quarterly Revenue' } } }, 'past').parts)).toBe('Created chart Quarterly Revenue');
    expect(renderParts(getToolStatus({ function: { name: 'plot_math', arguments: { title: 'Sine Wave' } } }, 'past').parts)).toBe('Plotted Sine Wave');
    expect(renderParts(getToolStatus({ function: { name: 'compress_image', arguments: { format: 'webp' } } }, 'past').parts)).toBe('Compressed image as WEBP');
    expect(
      renderParts(getToolStatus({ function: { name: 'expand_tools', arguments: { tools: ['get_weather'] } } }, 'present').parts),
    ).toBe('Loading tool get_weather…');
    expect(
      renderParts(
        getToolStatus({ function: { name: 'expand_tools', arguments: { tools: ['get_weather', 'calculator', 'convert_units'] } } }, 'past').parts,
      ),
    ).toBe('Loaded tools get_weather, calculator (+1 more)');
  });

  it('handles unknown tools and missing arguments cleanly', () => {
    const unknownPresent = getToolStatus({ function: { name: 'custom_lookup', arguments: {} } }, 'present');
    const unknownPast = getToolStatus({ function: { name: 'custom_lookup', arguments: {} } }, 'past');
    expect(renderParts(unknownPresent.parts)).toBe('Running custom lookup…');
    expect(renderParts(unknownPast.parts)).toBe('Ran custom lookup');
  });

  it('enriches live labels for image generation and upscaling progress', () => {
    expect(
      renderParts(
        getToolLiveLabel(
          { function: { name: 'generate_image', arguments: { prompt: 'lighthouse' } } },
          { step: 12, totalSteps: 20 },
        ),
      ),
    ).toBe('Generating image (12/20)…');

    expect(
      renderParts(
        getToolLiveLabel({ function: { name: 'upscale_image', arguments: { scale: 2 } } }, { percent: 64.4 }),
      ),
    ).toBe('Upscaling image (64%)…');
  });

  it('resolves attached file and image IDs to actual filenames and readable frame timestamps', () => {
    const files = [
      {
        id: 'file_1',
        messageId: 'u1',
        role: 'user' as const,
        fileId: 'vid1',
        fileName: 'vid1.mp4',
        originalName: '2026-11-04-102730615.mp4',
        fileUrl: '/api/files/vid1.mp4',
        extension: 'mp4',
        mimeType: 'video/mp4',
        category: 'video' as const,
        sizeBytes: 639_642,
      },
      {
        id: 'file_2',
        messageId: 'u2',
        role: 'user' as const,
        fileId: 'doc1',
        fileName: 'doc1.pdf',
        originalName: 'Q4 Report.pdf',
        fileUrl: '/api/files/doc1.pdf',
        extension: 'pdf',
        mimeType: 'application/pdf',
        category: 'document' as const,
        sizeBytes: 2048,
      },
    ];

    const images = [
      {
        id: 'img_1',
        source: 'upload' as const,
        messageId: 't-frames',
        role: 'tool' as const,
        fileName: 'abc123.jpg',
        imageData: 'http://localhost:5000/api/upscale/uploads/abc123.jpg',
        stagedImageId: 'abc123',
        isExtractedFrame: true,
        frameTimeLabel: '00:01.5',
        frameSourceName: '2026-11-04-102730615.mp4',
      },
      {
        id: 'img_2',
        source: 'upload' as const,
        messageId: 'u3',
        role: 'user' as const,
        fileName: 'receipt.png',
        imageData: 'data:image/png;base64,iVBORw0KGgo=',
      },
    ];

    const ctx = { files, images };

    expect(
      renderParts(getToolStatus({ function: { name: 'inspect_file', arguments: { file_id: 'file_1' } } }, 'past', ctx).parts),
    ).toBe('Inspected 2026-11-04-102730615.mp4');
    expect(
      renderParts(getToolStatus({ function: { name: 'transcribe_media', arguments: { file_id: 'file_1' } } }, 'past', ctx).parts),
    ).toBe('Transcribed 2026-11-04-102730615.mp4');
    expect(
      renderParts(
        getToolStatus({ function: { name: 'extract_video_frames', arguments: { file_id: 'file_1' } } }, 'past', ctx).parts,
      ),
    ).toBe('Extracted frames from 2026-11-04-102730615.mp4');
    expect(
      renderParts(getToolStatus({ function: { name: 'read_document', arguments: { file_id: 'file_2' } } }, 'past', ctx).parts),
    ).toBe('Read Q4 Report.pdf');
    expect(
      renderParts(
        getToolStatus(
          { function: { name: 'search_document', arguments: { file_id: 'file_2', query: 'revenue' } } },
          'past',
          ctx,
        ).parts,
      ),
    ).toBe('Searched Q4 Report.pdf for revenue');
    expect(
      renderParts(
        getToolStatus({ function: { name: 'query_tabular_data', arguments: { file_id: 'latest' } } }, 'present', ctx).parts,
      ),
    ).toBe('Querying Q4 Report.pdf…');

    expect(
      renderParts(
        getToolStatus({ function: { name: 'extract_image_text', arguments: { image_id: 'img_1' } } }, 'past', ctx).parts,
      ),
    ).toBe('Read text in frame at 00:01.5');
    expect(
      renderParts(
        getToolStatus({ function: { name: 'reverse_image_search', arguments: { image_id: 'img_1' } } }, 'past', ctx).parts,
      ),
    ).toBe('Searched the web for frame at 00:01.5');
    expect(
      renderParts(
        getToolStatus({ function: { name: 'extract_image_text', arguments: { image_id: 'img_2' } } }, 'past', ctx).parts,
      ),
    ).toBe('Read text in receipt.png');
    expect(
      renderParts(
        getToolStatus({ function: { name: 'generate_image', arguments: { input_image: 'img_2', prompt: 'sketch' } } }, 'past', ctx).parts,
      ),
    ).toBe('Edited receipt.png');
    expect(
      renderParts(getToolStatus({ function: { name: 'inspect_file', arguments: { file_id: 'img_1' } } }, 'past', ctx).parts),
    ).toBe('Inspected frame at 00:01.5');
  });
});
