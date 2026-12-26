import { newSpecPage } from '@stencil/core/testing';
import { describe, expect, it, jest } from '@jest/globals';
import { ChatTurn } from '../../utils/chat-turns';
import { LocalmindChatNavigator, TurnSelectDetail } from './localmind-chat-navigator';

function makeTurns(count: number): ChatTurn[] {
  const baseTs = Date.now();
  return Array.from({ length: count }, (_, index) => ({
    id: `u-${index + 1}`,
    index,
    targetMessageId: `u-${index + 1}`,
    messageIds: [`u-${index + 1}`, `a-${index + 1}`],
    promptPreview: `Prompt number ${index + 1}`,
    responsePreview: `Assistant response preview for turn ${index + 1}`,
    responseIsPlaceholder: false,
    timestamp: baseTs - (count - index) * 60_000,
  }));
}

describe('localmind-chat-navigator', () => {
  it('renders nothing when there are fewer than 2 turns', async () => {
    const page = await newSpecPage({
      components: [LocalmindChatNavigator],
      html: `<localmind-chat-navigator></localmind-chat-navigator>`,
    });

    const root = page.root as HTMLLocalmindChatNavigatorElement;
    expect(root.shadowRoot?.querySelector('.dot-rail')).toBeNull();

    root.turns = makeTurns(1);
    await page.waitForChanges();
    expect(root.shadowRoot?.querySelector('.dot-rail')).toBeNull();
  });

  it('renders one dot per turn when 2+ turns exist and marks the active turn', async () => {
    const page = await newSpecPage({
      components: [LocalmindChatNavigator],
      html: `<localmind-chat-navigator></localmind-chat-navigator>`,
    });

    const root = page.root as HTMLLocalmindChatNavigatorElement;
    const turns = makeTurns(4);
    root.turns = turns;
    root.activeTurnId = 'u-3';
    await page.waitForChanges();

    const dots = page.root?.shadowRoot?.querySelectorAll<HTMLButtonElement>('.turn-dot');
    expect(dots?.length).toBe(4);
    expect(dots?.[2].classList.contains('active')).toBe(true);
    expect(dots?.[2].getAttribute('aria-current')).toBe('true');
    expect(dots?.[0].classList.contains('active')).toBe(false);
    expect(page.root?.shadowRoot?.querySelector('.turn-preview')).toBeNull();
  });

  it('shows the preview card on dot hover with prompt, response, counter, and timestamp, then hides on mouse leave', async () => {
    const page = await newSpecPage({
      components: [LocalmindChatNavigator],
      html: `<localmind-chat-navigator></localmind-chat-navigator>`,
    });

    const root = page.root as HTMLLocalmindChatNavigatorElement;
    root.turns = makeTurns(9);
    root.activeTurnId = 'u-8';
    await page.waitForChanges();

    const dots = page.root?.shadowRoot?.querySelectorAll<HTMLButtonElement>('.turn-dot')!;
    dots[3].dispatchEvent(new MouseEvent('mouseenter'));
    await page.waitForChanges();

    const preview = page.root?.shadowRoot?.querySelector('.turn-preview');
    expect(preview).not.toBeNull();
    expect(preview?.querySelector('.turn-preview-prompt')?.textContent).toBe('Prompt number 4');
    expect(preview?.querySelector('.turn-preview-response')?.textContent).toBe(
      'Assistant response preview for turn 4',
    );
    expect(preview?.querySelector('.turn-preview-counter')?.textContent).toBe('4 of 9');
    expect(preview?.querySelector('.turn-preview-time')?.textContent?.trim().length).toBeGreaterThan(0);
    expect(dots[3].classList.contains('previewed')).toBe(true);

    const rail = page.root?.shadowRoot?.querySelector('.dot-rail')!;
    rail.dispatchEvent(new MouseEvent('mouseleave'));
    await page.waitForChanges();

    expect(page.root?.shadowRoot?.querySelector('.turn-preview')).toBeNull();
  });

  it('emits turnSelectEvent on dot click without leaving preview stuck via pointer focus', async () => {
    const page = await newSpecPage({
      components: [LocalmindChatNavigator],
      html: `<localmind-chat-navigator></localmind-chat-navigator>`,
    });

    const onSelect = jest.fn();
    page.root?.addEventListener('turnSelectEvent', (e: Event) => {
      onSelect((e as CustomEvent<TurnSelectDetail>).detail);
    });

    const root = page.root as HTMLLocalmindChatNavigatorElement;
    root.turns = makeTurns(3);
    root.activeTurnId = 'u-3';
    await page.waitForChanges();

    const dots = page.root?.shadowRoot?.querySelectorAll<HTMLButtonElement>('.turn-dot')!;
    dots[1].dispatchEvent(new MouseEvent('mouseenter'));
    dots[1].dispatchEvent(new Event('pointerdown'));
    dots[1].dispatchEvent(new FocusEvent('focus'));
    dots[1].click();
    await page.waitForChanges();

    expect(onSelect).toHaveBeenCalledWith({
      turnId: 'u-2',
      messageId: 'u-2',
      index: 1,
    });

    const rail = page.root?.shadowRoot?.querySelector('.dot-rail')!;
    rail.dispatchEvent(new MouseEvent('mouseleave'));
    await page.waitForChanges();

    expect(page.root?.shadowRoot?.querySelector('.turn-preview')).toBeNull();
  });

  it('supports keyboard focus preview and ArrowUp/ArrowDown/Escape navigation', async () => {
    const page = await newSpecPage({
      components: [LocalmindChatNavigator],
      html: `<localmind-chat-navigator></localmind-chat-navigator>`,
    });

    const root = page.root as HTMLLocalmindChatNavigatorElement;
    root.turns = makeTurns(3);
    root.activeTurnId = 'u-1';
    await page.waitForChanges();

    const dots = page.root?.shadowRoot?.querySelectorAll<HTMLButtonElement>('.turn-dot')!;
    dots[0].dispatchEvent(new FocusEvent('focus'));
    await page.waitForChanges();

    expect(page.root?.shadowRoot?.querySelector('.turn-preview-counter')?.textContent).toBe('1 of 3');

    dots[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' }));
    await page.waitForChanges();
    expect(page.root?.shadowRoot?.querySelector('.turn-preview-counter')?.textContent).toBe('2 of 3');

    dots[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await page.waitForChanges();
    expect(page.root?.shadowRoot?.querySelector('.turn-preview')).toBeNull();
  });

  it('resets preview state when switching conversations', async () => {
    const page = await newSpecPage({
      components: [LocalmindChatNavigator],
      html: `<localmind-chat-navigator></localmind-chat-navigator>`,
    });

    const root = page.root as HTMLLocalmindChatNavigatorElement;
    root.conversationKey = 'conv-1';
    root.turns = makeTurns(3);
    await page.waitForChanges();

    const dots = root.shadowRoot?.querySelectorAll<HTMLButtonElement>('.turn-dot')!;
    dots[0].dispatchEvent(new MouseEvent('mouseenter'));
    await page.waitForChanges();
    expect(root.shadowRoot?.querySelector('.turn-preview')).not.toBeNull();

    root.conversationKey = 'conv-2';
    await page.waitForChanges();
    expect(root.shadowRoot?.querySelector('.turn-preview')).toBeNull();
  });
});
