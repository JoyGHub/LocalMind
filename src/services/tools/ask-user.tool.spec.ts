import { describe, expect, it, jest } from '@jest/globals';

jest.mock('../settings.service', () => ({
  settingsState: {
    saveMemories: true,
    readMemories: true,
    imageGenEnabled: true,
    upscalerEnabled: true,
  },
}));
jest.mock('marked', () => ({ marked: jest.fn() }));
jest.mock('dompurify', () => ({
  __esModule: true,
  default: { sanitize: (html: string) => html },
}));
jest.mock('html2pdf.js', () => ({
  __esModule: true,
  default: jest.fn(),
}));

import { askUserTool } from './ask-user.tool';
import { AVAILABLE_TOOLS, getOllamaToolsSchema, toolRegistry } from './index';

describe('askUserTool', () => {
  it('defines the question, choices, and optional custom-answer schema', () => {
    expect(askUserTool.name).toBe('ask_user');
    expect(askUserTool.description).toMatch(/clarifying question/i);
    expect(askUserTool.parameters.required).toEqual(['question', 'options']);
    expect(askUserTool.parameters.properties.question.type).toBe('string');
    expect(askUserTool.parameters.properties.options).toMatchObject({
      type: 'array',
      items: { type: 'string' },
      minItems: 2,
      maxItems: 4,
    });
    expect(askUserTool.parameters.properties.allow_custom).toMatchObject({
      type: 'boolean',
      default: true,
    });
  });

  it('is included in the registry and Ollama tools schema', () => {
    expect(AVAILABLE_TOOLS).toContain(askUserTool);
    expect(toolRegistry.get('ask_user')).toBe(askUserTool);
    expect(getOllamaToolsSchema().some(tool => tool.function.name === 'ask_user')).toBe(true);
  });
});
