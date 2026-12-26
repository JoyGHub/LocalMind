import { Component, Element, Event, EventEmitter, h, Prop, State } from '@stencil/core';
import type { Message } from '../../../types/interfaces';
import { getAskUserAnswerMessage } from '../../../utils/ask-user';

@Component({
  tag: 'localmind-question-card',
  styleUrl: 'localmind-question-card.css',
  shadow: true,
})
export class LocalMindQuestionCard {
  @Element() el!: HTMLElement;

  @Prop() question = '';
  @Prop() options: string[] = [];
  @Prop() allowCustom = true;
  @Prop() assistantMessage!: Message;
  @Prop() history: Message[] = [];

  @Event({ bubbles: true, composed: true }) userQuestionAnswered!: EventEmitter<{ answer: string; assistantMessageId: string }>;

  @State() customAnswer = '';
  @State() submittedAnswer?: string;
  customInputEl?: (HTMLElement & { value: string }) | null;

  componentDidLoad() {
    this.bindCustomInput();
  }

  disconnectedCallback() {
    this.customInputEl?.removeEventListener('sl-input', this.boundHandleCustomInput);
    this.customInputEl?.removeEventListener('keydown', this.boundHandleCustomKeyDown);
  }

  bindCustomInput() {
    const input = this.el.shadowRoot?.querySelector('sl-input') as (HTMLElement & { value: string }) | null;
    if (this.customInputEl === input) return;

    this.customInputEl?.removeEventListener('sl-input', this.boundHandleCustomInput);
    this.customInputEl?.removeEventListener('keydown', this.boundHandleCustomKeyDown);
    this.customInputEl = input;
    this.customInputEl?.addEventListener('sl-input', this.boundHandleCustomInput);
    this.customInputEl?.addEventListener('keydown', this.boundHandleCustomKeyDown);
  }

  getSavedAnswer(): string | undefined {
    const savedAnswer = getAskUserAnswerMessage(this.history, this.assistantMessage)?.content;
    if (!savedAnswer) return undefined;
    try {
      const parsed: unknown = JSON.parse(savedAnswer);
      if (typeof parsed === 'object' && parsed !== null && 'answer' in parsed && typeof parsed.answer === 'string') {
        return parsed.answer;
      }
    } catch {
      return savedAnswer;
    }
    return undefined;
  }

  handleAnswer(answer: string) {
    const trimmedAnswer = answer.trim();
    if (!trimmedAnswer || this.submittedAnswer || this.getSavedAnswer()) return;

    this.submittedAnswer = trimmedAnswer;
    this.userQuestionAnswered.emit({ answer: trimmedAnswer, assistantMessageId: this.assistantMessage.id });
  }

  boundHandleCustomInput = (event: Event) => {
    const input = event.target as HTMLInputElement & { value: string };
    this.customAnswer = input.value;
  };

  boundHandleCustomKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      this.handleAnswer(this.customAnswer);
    }
  };

  render() {
    const savedAnswer = this.getSavedAnswer();
    const selectedAnswer = this.submittedAnswer || savedAnswer;
    const locked = Boolean(selectedAnswer);

    return (
      <section class={{ 'question-card': true, 'question-card-locked': locked }} aria-label="Clarifying question">
        <div class="question-heading">
          <div class="question-icon-box" aria-hidden="true">
            <sl-icon name="question-circle"></sl-icon>
          </div>
          <p>{this.question}</p>
        </div>
        {locked ? (
          <div class="selected-answer" aria-label="Selected answer">
            <sl-icon name="check-circle-fill" aria-hidden="true"></sl-icon>
            <span>{selectedAnswer}</span>
          </div>
        ) : (
          <div class="question-body">
            {this.options.length > 0 && (
              <div class="question-options">
                {this.options.map((option, index) => (
                  <button
                    key={`${index}-${option}`}
                    type="button"
                    class="question-option"
                    onClick={() => this.handleAnswer(option)}
                  >
                    <span class="option-number">{index + 1}.</span>
                    <span class="option-label">{option}</span>
                    <sl-icon class="option-arrow" name="arrow-right" aria-hidden="true"></sl-icon>
                  </button>
                ))}
              </div>
            )}
            {this.allowCustom && (
              <form
                class="custom-answer"
                onSubmit={event => {
                  event.preventDefault();
                  this.handleAnswer(this.customAnswer);
                }}
              >
                <sl-input
                  aria-label="Other answer"
                  placeholder="Type your own answer..."
                  size="small"
                  value={this.customAnswer}
                ></sl-input>
                <sl-button
                  class="submit-custom-btn"
                  size="small"
                  variant="primary"
                  disabled={!this.customAnswer.trim()}
                  aria-label="Submit custom answer"
                  onClick={() => this.handleAnswer(this.customAnswer)}
                >
                  <sl-icon name="arrow-return-left" aria-hidden="true"></sl-icon>
                </sl-button>
              </form>
            )}
            <div class="question-footer">
              <button type="button" class="decide-option" onClick={() => this.handleAnswer('Decide for me')}>
                <sl-icon name="stars" aria-hidden="true"></sl-icon>
                <span>Decide for me</span>
              </button>
            </div>
          </div>
        )}
      </section>
    );
  }
}
