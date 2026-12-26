import { describe, expect, it, jest } from '@jest/globals';

jest.mock('html2pdf.js', () => ({}));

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
    expect(renderParts(getToolStatus({ function: { name: 'render_chart', arguments: { title: 'Quarterly Revenue' } } }, 'past').parts)).toBe('Created chart Quarterly Revenue');
    expect(renderParts(getToolStatus({ function: { name: 'plot_math', arguments: { title: 'Sine Wave' } } }, 'past').parts)).toBe('Plotted Sine Wave');
    expect(renderParts(getToolStatus({ function: { name: 'compress_image', arguments: { format: 'webp' } } }, 'past').parts)).toBe('Compressed image as WEBP');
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
});
