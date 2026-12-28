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
    expect(askUserTool.description).toContain(
      'Provide 2–4 short, mutually exclusive, directly clickable answers. Use allow_custom: true to let the user type a free-text answer in addition to the options.',
    );
    expect(askUserTool.parameters.required).toEqual(['question', 'options']);
    expect(askUserTool.parameters.properties.question.type).toBe('string');
    expect(askUserTool.parameters.properties.options).toMatchObject({
      type: 'array',
      items: {
        type: 'string',
        minLength: 1,
        maxLength: 240,
      },
      minItems: 2,
      maxItems: 4,
      uniqueItems: true,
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

  it('accepts 2 to 4 valid unique options and preserves allow_custom defaults', async () => {
    const twoOptions = await askUserTool.execute({
      question: '  Which format?  ',
      options: [' PDF ', 'Markdown'],
    });
    expect(twoOptions).toEqual({
      question: 'Which format?',
      options: ['PDF', 'Markdown'],
      allow_custom: true,
    });

    const maxOption = 'a'.repeat(240);
    const fourOptions = await askUserTool.execute({
      question: 'Pick a style?',
      options: ['Minimal', 'Bold', 'Playful', maxOption],
      allow_custom: false,
    });
    expect(fourOptions).toEqual({
      question: 'Pick a style?',
      options: ['Minimal', 'Bold', 'Playful', maxOption],
      allow_custom: false,
    });
  });

  it('rejects 0 or 1 option regardless of allow_custom', async () => {
    await expect(askUserTool.execute({ question: 'Which one?', options: [], allow_custom: true })).resolves.toEqual({
      error: 'options must contain between 2 and 4 items.',
    });
    await expect(askUserTool.execute({ question: 'Which one?', options: [], allow_custom: false })).resolves.toEqual({
      error: 'options must contain between 2 and 4 items.',
    });
    await expect(
      askUserTool.execute({ question: 'Which one?', options: ['Only choice'], allow_custom: true }),
    ).resolves.toEqual({
      error: 'options must contain between 2 and 4 items.',
    });
    await expect(
      askUserTool.execute({ question: 'Which one?', options: ['Only choice'], allow_custom: false }),
    ).resolves.toEqual({
      error: 'options must contain between 2 and 4 items.',
    });
  });

  it('rejects more than 4 options', async () => {
    await expect(
      askUserTool.execute({
        question: 'Pick a color?',
        options: ['Red', 'Blue', 'Green', 'Yellow', 'Purple'],
      }),
    ).resolves.toEqual({
      error: 'options must contain between 2 and 4 items.',
    });

    await expect(
      askUserTool.execute({
        question: 'Pick a number?',
        options: Array.from({ length: 12 }, (_, idx) => `Option ${idx + 1}`),
      }),
    ).resolves.toEqual({
      error: 'options must contain between 2 and 4 items.',
    });
  });

  it('rejects empty, overly long, non-string, or duplicate options and blank questions', async () => {
    await expect(
      askUserTool.execute({ question: 'Pick one?', options: ['Valid', '   '] }),
    ).resolves.toEqual({
      error: 'Each option must be a non-empty string between 1 and 240 characters.',
    });

    await expect(
      askUserTool.execute({ question: 'Pick one?', options: ['Valid', 'a'.repeat(241)] }),
    ).resolves.toEqual({
      error: 'Each option must be at most 240 characters long.',
    });

    await expect(
      askUserTool.execute({ question: 'Pick one?', options: ['PDF', ' PDF '] }),
    ).resolves.toEqual({
      error: 'options must contain unique items without duplicates.',
    });

    await expect(
      askUserTool.execute({ question: '   ', options: ['PDF', 'Markdown'] }),
    ).resolves.toEqual({
      error: 'question must be a non-empty string.',
    });
  });

  it('normalizes JSON-stringified options arrays and returns a clear type error for non-array strings', async () => {
    const parsedFromString = await askUserTool.execute({
      question: 'Which Lisbon neighborhood?',
      options: '["Alfama", "Baixa/Chiado", "Bairro Alto"]',
      allow_custom: 'false',
    });
    expect(parsedFromString).toEqual({
      question: 'Which Lisbon neighborhood?',
      options: ['Alfama', 'Baixa/Chiado', 'Bairro Alto'],
      allow_custom: false,
    });

    await expect(
      askUserTool.execute({
        question: 'Which neighborhood?',
        options: 'Alfama or Baixa',
      }),
    ).resolves.toEqual({
      error: 'options must be a JSON array of 2 to 4 strings (e.g. ["Option A", "Option B"]), not a string or other type.',
    });
  });
});
