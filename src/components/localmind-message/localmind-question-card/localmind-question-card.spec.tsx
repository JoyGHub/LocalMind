import { newSpecPage } from '@stencil/core/testing';
import { describe, expect, it, jest } from '@jest/globals';
import type { Message } from '../../../types/interfaces';
import { LocalMindQuestionCard } from './localmind-question-card';

const assistantMessage: Message = {
  id: 'assistant-question',
  role: 'assistant',
  content: '',
  timestamp: 1,
  workflowId: 'workflow-1',
  tool_calls: [
    {
      function: {
        name: 'ask_user',
        arguments: { question: 'Which format?', options: ['PDF', 'Markdown'] },
      },
    },
  ],
};

const createPage = async (history: Message[] = []) => {
  const page = await newSpecPage({
    components: [LocalMindQuestionCard],
    html: '<localmind-question-card></localmind-question-card>',
  });
  page.rootInstance.assistantMessage = assistantMessage;
  page.rootInstance.question = 'Which format?';
  page.rootInstance.options = ['PDF', 'Markdown'];
  page.rootInstance.history = history;
  await page.waitForChanges();
  return page;
};

describe('localmind-question-card', () => {
  it('renders numbered options and emits the chosen option', async () => {
    const page = await createPage();
    const answered = jest.fn();
    page.root!.addEventListener('userQuestionAnswered', answered);

    const options = page.root!.shadowRoot!.querySelectorAll<HTMLElement>('.question-option');
    expect(options).toHaveLength(2);
    expect(options[0].textContent).toContain('1.');
    expect(options[0].textContent).toContain('PDF');
    options[1].click();
    await page.waitForChanges();

    expect(answered).toHaveBeenCalledTimes(1);
    expect((answered.mock.calls[0][0] as CustomEvent).detail).toEqual({
      answer: 'Markdown',
      assistantMessageId: 'assistant-question',
    });
  });

  it('submits a custom answer on Enter', async () => {
    const page = await createPage();
    const answered = jest.fn();
    page.root!.addEventListener('userQuestionAnswered', answered);

    const input = page.root!.shadowRoot!.querySelector('sl-input') as HTMLElement & { value: string };
    input.value = 'Plain text';
    input.dispatchEvent(new CustomEvent('sl-input', { bubbles: true, composed: true }));
    await page.waitForChanges();
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, composed: true, cancelable: true }));

    expect(answered).toHaveBeenCalledTimes(1);
    expect((answered.mock.calls[0][0] as CustomEvent).detail.answer).toBe('Plain text');
  });

  it('submits a custom answer with the button', async () => {
    const page = await createPage();
    const answered = jest.fn();
    page.root!.addEventListener('userQuestionAnswered', answered);

    const input = page.root!.shadowRoot!.querySelector('sl-input') as HTMLElement & { value: string };
    input.value = 'Use Svelte';
    input.dispatchEvent(new CustomEvent('sl-input', { bubbles: true, composed: true }));
    await page.waitForChanges();
    page.root!.shadowRoot!.querySelector('[aria-label="Submit custom answer"]')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));

    expect(answered).toHaveBeenCalledTimes(1);
    expect((answered.mock.calls[0][0] as CustomEvent).detail.answer).toBe('Use Svelte');
  });

  it('offers Decide for me as a quick answer', async () => {
    const page = await createPage();
    const answered = jest.fn();
    page.root!.addEventListener('userQuestionAnswered', answered);

    page.root!.shadowRoot!.querySelector('.decide-option')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));

    expect((answered.mock.calls[0][0] as CustomEvent).detail.answer).toBe('Decide for me');
  });

  it('locks the card and highlights the answer from a following tool message', async () => {
    const history: Message[] = [
      assistantMessage,
      {
        id: 'ask-user-answer',
        conversationId: 'conversation-1',
        role: 'tool',
        name: 'ask_user',
        content: JSON.stringify({ answer: 'PDF' }),
        timestamp: 2,
        workflowId: 'workflow-1',
      },
    ];
    const page = await createPage(history);

    expect(page.root!.shadowRoot!.querySelector('.question-option')).toBeNull();
    expect(page.root!.shadowRoot!.querySelector('.selected-answer')?.textContent).toContain('PDF');
    expect(page.root!.shadowRoot!.querySelector('.custom-answer')).toBeNull();
  });
});
