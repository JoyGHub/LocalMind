import { Component, h, Method, State } from '@stencil/core';
import { settingsService, settingsState } from '../../../services/settings.service';
import { t } from '../../../services/i18n.service';
import { LocalMindSettings } from '../../../types/interfaces';

@Component({
  tag: 'localmind-settings-instructions',
  styleUrl: 'localmind-settings-instructions.css',
  shadow: true,
})
export class LocalMindSettingsInstructions {
  @State() formValues: Partial<LocalMindSettings> = {};

  instructionInputEls: Array<HTMLTextAreaElement | undefined> = [];
  private shouldFocusLast = false;

  componentWillLoad() {
    this.formValues = {
      instructions: settingsState.instructions ?? [],
    };
  }

  componentDidRender() {
    this.instructionInputEls.forEach(el => this.autoResizeTextarea(el));
    if (this.shouldFocusLast) {
      this.shouldFocusLast = false;
      const lastEl = this.instructionInputEls[this.instructionInputEls.length - 1];
      lastEl?.focus?.();
    }
  }

  autoResizeTextarea(el: HTMLTextAreaElement | undefined) {
    if (!el) return;
    el.style.height = 'auto';
    if (el.scrollHeight > 0) {
      const borderHeight = Math.max(0, el.offsetHeight - el.clientHeight);
      el.style.height = `${el.scrollHeight + borderHeight}px`;
    }
  }

  addInstruction() {
    const instructions = [...this.getInstructionValues(), ''];
    this.shouldFocusLast = true;
    this.formValues = { ...this.formValues, instructions };
    settingsService.updateSetting('instructions', instructions);
  }

  deleteInstruction(index: number) {
    const instructions = this.getInstructionValues().filter((_, instructionIndex) => instructionIndex !== index);
    this.instructionInputEls = [];
    this.formValues = { ...this.formValues, instructions };
    settingsService.updateSetting('instructions', instructions);
  }

  getInstructionValues() {
    return (this.formValues.instructions ?? []).map((instruction, index) => this.instructionInputEls[index]?.value ?? instruction);
  }

  @Method()
  async commitCurrentValues() {
    const values: Partial<LocalMindSettings> = {
      instructions: this.getInstructionValues(),
    };
    this.formValues = values;
    settingsService.updateSetting('instructions', values.instructions!);
    return values;
  }

  render() {
    const locale = settingsState.language || 'English';
    const instructions = this.formValues.instructions ?? [];

    return (
      <div class="settings-section">
        <div class="settings-header">{t('tabInstructions', locale)}</div>

        <div class="setting-row toolbar-row">
          <div class="toolbar-content">
            <div class="toolbar-title-group">
              <span class="toolbar-description">{t('settingDescriptionInstructions', locale)}</span>
              {instructions.length > 0 && <code class="setting-param">{instructions.length}</code>}
            </div>
            <sl-button size="small" variant="default" class="instruction-add" onClick={() => this.addInstruction()}>
              <sl-icon slot="prefix" name="plus-lg"></sl-icon>
              {t('addInstruction', locale)}
            </sl-button>
          </div>
          <div class="reset-btn-slot reset-btn-spacer" aria-hidden="true"></div>
        </div>

        <div class="setting-row">
          <div class="instructions-card">
            {instructions.length > 0 ? (
              <div class="instructions-list">
                {instructions.map((instruction, index) => (
                  <div class="instruction-row" key={index}>
                    <textarea
                      class="instruction-textarea"
                      aria-label={`${t('instructionLabel', locale)} ${index + 1}`}
                      placeholder={`${t('instructionLabel', locale)} ${index + 1}…`}
                      rows={1}
                      ref={(el: HTMLTextAreaElement | undefined) => (this.instructionInputEls[index] = el)}
                      value={instruction}
                      onInput={event => this.autoResizeTextarea(event.currentTarget as HTMLTextAreaElement)}
                    ></textarea>
                    <sl-icon-button
                      name="trash"
                      label={`${t('deleteInstruction', locale)} ${index + 1}`}
                      class="instruction-delete"
                      onClick={() => this.deleteInstruction(index)}
                    ></sl-icon-button>
                  </div>
                ))}
              </div>
            ) : (
              <div class="empty-state">{t('emptyInstructions', locale)}</div>
            )}
          </div>
          <div class="reset-btn-slot reset-btn-spacer" aria-hidden="true"></div>
        </div>
      </div>
    );
  }
}
