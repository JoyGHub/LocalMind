import { beforeEach, describe, expect, it, jest } from '@jest/globals';

jest.mock('../diagram.service', () => ({
  validateDiagram: jest.fn(),
}));

jest.mock('../settings.service', () => ({
  settingsState: {
    saveMemories: true,
    readMemories: true,
    imageGenEnabled: true,
    upscalerEnabled: true,
  },
}));

jest.mock('nanoid', () => ({
  nanoid: () => 'test-id',
}));

jest.mock('marked', () => ({
  marked: jest.fn(),
}));

jest.mock('dompurify', () => ({
  __esModule: true,
  default: { sanitize: (html: string) => html },
}));

jest.mock('html2pdf.js', () => ({
  __esModule: true,
  default: jest.fn(),
}));

jest.mock('../ollama.service', () => ({
  ollamaService: {
    proxyUrl: 'http://localhost:5000/api',
  },
}));

import { validateDiagram } from '../diagram.service';
import { AVAILABLE_TOOLS, getOllamaToolsSchema, toolRegistry } from './index';
import { renderDiagramTool } from './render-diagram.tool';

describe('renderDiagramTool', () => {
  const validateDiagramMock = jest.mocked(validateDiagram);

  beforeEach(() => {
    validateDiagramMock.mockReset();
    validateDiagramMock.mockResolvedValue(undefined);
  });

  it('registers in the tool list, registry, and Ollama schema', () => {
    expect(AVAILABLE_TOOLS).toContain(renderDiagramTool);
    expect(toolRegistry.get('render_diagram')).toBe(renderDiagramTool);
    expect(getOllamaToolsSchema().some(tool => tool.function.name === 'render_diagram')).toBe(true);
  });

  it('validates Mermaid code and returns a diagram attachment', async () => {
    const result = await renderDiagramTool.execute({
      title: 'Service flow',
      mermaid_code: 'flowchart LR\n  web --> api',
    });

    expect(validateDiagramMock).toHaveBeenCalledWith('flowchart LR\n  web --> api');
    expect(result.attachment).toEqual({
      type: 'diagram',
      title: 'Service flow',
      mermaidCode: 'flowchart LR\n  web --> api',
    });
  });

  it('returns a useful error when Mermaid parsing fails', async () => {
    validateDiagramMock.mockRejectedValue(new Error('Unexpected token'));

    const result = await renderDiagramTool.execute({
      title: 'Broken diagram',
      mermaid_code: 'not mermaid',
    });

    expect(result.error).toBe('Invalid Mermaid diagram: Unexpected token');
    expect(result.attachment).toBeUndefined();
  });

  it('rejects missing title or diagram code without parsing', async () => {
    expect(await renderDiagramTool.execute({ title: '  ', mermaid_code: 'flowchart LR' })).toEqual({
      error: 'A diagram title is required.',
    });
    expect(await renderDiagramTool.execute({ title: 'Diagram', mermaid_code: ' ' })).toEqual({
      error: 'Mermaid diagram code is required.',
    });
    expect(validateDiagramMock).not.toHaveBeenCalled();
  });
});
