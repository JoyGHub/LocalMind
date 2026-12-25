import { Component, h, State, Prop, Watch } from '@stencil/core';
import { Message } from '../../types/interfaces';
import { WELCOME_MESSAGES } from '../../constants/constants';

const TEMPORARY_CHAT_WELCOME = 'Temporary chat';

@Component({
  tag: 'localmind-welcome',
  styleUrl: 'localmind-welcome.css',
  shadow: true,
  assetsDirs: ['assets'],
})
export class LocalMindWelcome {
  @Prop() chatHistory: Message[] = [];
  @Prop() attachedFiles: File[] = [];
  @Prop() isTemporary: boolean = false;
  @State() visibleIndices: number[] = [];

  text: string = '';
  private defaultText: string = '';
  private animationTimers: ReturnType<typeof setTimeout>[] = [];

  componentWillLoad() {
    const randomIndex = Math.floor(Math.random() * WELCOME_MESSAGES.length);
    this.defaultText = WELCOME_MESSAGES[randomIndex];
    this.text = this.isTemporary ? TEMPORARY_CHAT_WELCOME : this.defaultText;
  }

  componentDidLoad() {
    this.animateText();
  }

  disconnectedCallback() {
    this.clearAnimationTimers();
  }

  @Watch('isTemporary')
  handleIsTemporaryChange(isTemporary: boolean) {
    this.text = isTemporary ? TEMPORARY_CHAT_WELCOME : this.defaultText;
    this.visibleIndices = [];
    this.animateText();
  }

  private clearAnimationTimers() {
    this.animationTimers.forEach(timer => clearTimeout(timer));
    this.animationTimers = [];
  }

  animateText() {
    this.clearAnimationTimers();
    this.text.split('').forEach((_, index) => {
      const timer = setTimeout(() => {
        this.visibleIndices = [...this.visibleIndices, index];
      }, index * 15);
      this.animationTimers.push(timer);
    });
  }

  render() {
    if (this.chatHistory?.length || this.attachedFiles?.length) return null;

    return (
      <div>
        <div class="animated-text">
          {this.text.split('').map((letter, index) => (
            <span key={`${this.text}-${index}`} class={`letter ${this.visibleIndices.includes(index) ? 'visible' : ''}`}>
              {letter === ' ' ? '\u00A0' : letter}
            </span>
          ))}
        </div>
      </div>
    );
  }
}
