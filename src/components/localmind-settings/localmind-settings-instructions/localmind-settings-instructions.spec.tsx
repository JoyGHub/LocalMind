import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { newSpecPage } from '@stencil/core/testing';

jest.mock('../../../services/settings.service', () => {
  const state = {
    language: 'English',
    instructions: [] as string[],
  };
  return {
    settingsState: state,
    settingsService: {
      updateSetting: jest.fn((key: string, value: unknown) => {
        (state as Record<string, unknown>)[key] = value;
      }),
      saveSettings: jest.fn(() => {
        state.instructions = (state.instructions ?? []).filter(instruction => instruction.trim().length > 0);
      }),
    },
  };
});

import { settingsService, settingsState } from '../../../services/settings.service';
import { LocalMindSettingsInstructions } from './localmind-settings-instructions';

describe('localmind-settings-instructions', () => {
  beforeEach(() => {
    settingsState.language = 'English';
    settingsState.instructions = ['Be concise', 'Use bullet points'];
    jest.clearAllMocks();
  });

  it('renders native textareas with delete buttons inline to the right', async () => {
    const page = await newSpecPage({
      components: [LocalMindSettingsInstructions],
      html: '<localmind-settings-instructions></localmind-settings-instructions>',
    });

    const rows = page.root!.shadowRoot!.querySelectorAll('.instruction-row');
    expect(rows.length).toBe(2);

    rows.forEach((row, index) => {
      const textarea = row.querySelector('textarea');
      const deleteBtn = row.querySelector('.instruction-delete');

      expect(textarea).not.toBeNull();
      expect(row.querySelector('sl-textarea')).toBeNull();
      expect(deleteBtn).not.toBeNull();
      expect(textarea!.getAttribute('value')).toBe(settingsState.instructions[index]);
      expect(row.firstElementChild).toBe(textarea);
      expect(textarea!.nextElementSibling).toBe(deleteBtn);
    });
  });

  it('adds and deletes instructions', async () => {
    const page = await newSpecPage({
      components: [LocalMindSettingsInstructions],
      html: '<localmind-settings-instructions></localmind-settings-instructions>',
    });

    const addBtn = page.root!.shadowRoot!.querySelector('.instruction-add') as HTMLElement;
    addBtn.click();
    await page.waitForChanges();

    expect(page.root!.shadowRoot!.querySelectorAll('.instruction-row').length).toBe(3);
    expect(settingsService.updateSetting).toHaveBeenCalledWith('instructions', ['Be concise', 'Use bullet points', '']);

    const firstDeleteBtn = page.root!.shadowRoot!.querySelector('.instruction-delete') as HTMLElement;
    firstDeleteBtn.click();
    await page.waitForChanges();

    expect(page.root!.shadowRoot!.querySelectorAll('.instruction-row').length).toBe(2);
    expect(settingsState.instructions).toEqual(['Use bullet points', '']);
  });
});
