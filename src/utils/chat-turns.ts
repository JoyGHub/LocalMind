import { Message, MessageAttachment } from '../types/interfaces';
import { getMessageAttachments } from './message-parts';

export interface ChatTurn {
  id: string;
  index: number;
  targetMessageId: string;
  messageIds: string[];
  promptPreview: string;
  responsePreview: string;
  responseIsPlaceholder: boolean;
  timestamp: number;
}

export interface TurnGeometry {
  id: string;
  top: number;
  bottom: number;
}

export interface ActiveTurnScrollMetrics {
  containerTop: number;
  containerHeight: number;
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}

const MAX_PREVIEW_CHARS = 240;
const TOP_SNAP_THRESHOLD_PX = 4;
const BOTTOM_SNAP_THRESHOLD_PX = 8;

function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function truncatePreview(text: string, maxLength: number = MAX_PREVIEW_CHARS): string {
  if (text.length <= maxLength) return text;
  const sliced = text.slice(0, maxLength).trimEnd();
  return `${sliced}…`;
}

export function stripMarkdownForPreview(markdown: string): string {
  if (!markdown) return '';

  let text = markdown
    // Replace code fences with their inner text (remove ```lang markers)
    .replace(/```[^\n]*\n?([\s\S]*?)```/g, (_match, inner: string) => ` ${inner} `)
    // Inline code
    .replace(/`([^`]+)`/g, '$1')
    // Images: keep alt text if non-empty
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    // Markdown links: keep label
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    // Reference links
    .replace(/\[([^\]]+)\]\[[^\]]*\]/g, '$1')
    // Headings
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    // Blockquotes
    .replace(/^\s{0,3}>\s?/gm, '')
    // Horizontal rules
    .replace(/^\s*([-*_])\s*\1\s*\1[\s-*_]*$/gm, ' ')
    // Task checkboxes & list markers
    .replace(/^\s*[-*+]\s+\[[ xX]\]\s+/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/^\s*\d+\.\s+/gm, '')
    // Table pipes
    .replace(/^\s*\|?(\s*:?-{2,}:?\s*\|)+\s*$/gm, ' ')
    .replace(/\|/g, ' ')
    // Bold, italic, strikethrough
    .replace(/(\*\*|__)(.*?)\1/g, '$2')
    .replace(/~~(.*?)~~/g, '$1')
    .replace(/(^|[\s([{"'])([*_])(?=\S)(.*?)(?<=\S)\2(?=$|[\s.,!?;:)\]}"'])/g, '$1$3')
    // Remove leftover unclosed code fence markers
    .replace(/```[^\n]*/g, ' ');

  text = collapseWhitespace(text);
  return truncatePreview(text);
}

function buildUserPromptPreview(message: Message): string {
  const cleaned = collapseWhitespace(message.content || '');
  if (cleaned) {
    return truncatePreview(cleaned);
  }

  const attachedFiles = message.attachedFiles ?? [];
  if (attachedFiles.length === 1) {
    return truncatePreview(attachedFiles[0].name || 'Attached file');
  }
  if (attachedFiles.length > 1) {
    const first = attachedFiles[0].name || 'File';
    return truncatePreview(`${first} (+${attachedFiles.length - 1} more)`);
  }

  const imagesCount = message.images?.length ?? 0;
  if (imagesCount === 1) {
    return 'Attached image';
  }
  if (imagesCount > 1) {
    return `${imagesCount} attached images`;
  }

  return 'Message';
}

function summarizeAttachments(attachments: MessageAttachment[], mapCount: number): string {
  if (attachments.length > 0) {
    const generatedImages = attachments.filter(
      (att): att is Extract<MessageAttachment, { type: 'generated-image' }> => att.type === 'generated-image',
    );
    if (generatedImages.length === 1) return generatedImages[0].compression ? 'Compressed image' : 'Generated image';
    if (generatedImages.length > 1) return `Generated ${generatedImages.length} images`;

    const diagram = attachments.find((att): att is Extract<MessageAttachment, { type: 'diagram' }> => att.type === 'diagram');
    if (diagram) {
      const title = collapseWhitespace(diagram.title || '');
      return title ? truncatePreview(`Diagram: ${title}`) : 'Rendered diagram';
    }

    const chart = attachments.find((att): att is Extract<MessageAttachment, { type: 'chart' }> => att.type === 'chart');
    if (chart) {
      const title = collapseWhitespace(chart.title || '');
      return title ? truncatePreview(`Chart: ${title}`) : 'Rendered chart';
    }

    const mathPlot = attachments.find((att): att is Extract<MessageAttachment, { type: 'math-plot' }> => att.type === 'math-plot');
    if (mathPlot) {
      const title = collapseWhitespace(mathPlot.title || '');
      return title ? truncatePreview(`Math plot: ${title}`) : 'Rendered math plot';
    }

    const diff = attachments.find((att): att is Extract<MessageAttachment, { type: 'diff' }> => att.type === 'diff');
    if (diff) {
      const title = collapseWhitespace(diff.title || '');
      return title ? truncatePreview(`Diff: ${title}`) : 'Rendered diff';
    }

    const widget = attachments.find((att): att is Extract<MessageAttachment, { type: 'widget' }> => att.type === 'widget');
    if (widget) {
      const title = collapseWhitespace(widget.title || '');
      return title ? truncatePreview(`Widget: ${title}`) : 'Interactive widget';
    }

    const pdf = attachments.find((att): att is Extract<MessageAttachment, { type: 'pdf' }> => att.type === 'pdf');
    if (pdf) {
      const name = collapseWhitespace(pdf.name || '');
      return name ? truncatePreview(`PDF: ${name}`) : 'Generated PDF report';
    }
  }

  if (mapCount > 0) {
    return mapCount === 1 ? 'Map result' : `${mapCount} map results`;
  }

  return '';
}

function buildAssistantResponsePreview(
  assistantMessages: Message[],
  options: { isLastTurn: boolean; isStreaming: boolean },
): { text: string; isPlaceholder: boolean } {
  const rawContents = assistantMessages
    .map(msg => stripMarkdownForPreview(msg.content || ''))
    .filter(text => text.length > 0);

  if (rawContents.length > 0) {
    return {
      text: truncatePreview(rawContents.join(' ')),
      isPlaceholder: false,
    };
  }

  const allAttachments: MessageAttachment[] = [];
  let mapCount = 0;
  let hasAskUser = false;
  let hasToolCalls = false;
  let hasThinking = false;

  for (const msg of assistantMessages) {
    const msgAttachments = getMessageAttachments(msg);
    allAttachments.push(...msgAttachments);
    mapCount += msgAttachments.filter(att => att.type === 'map').length;
    mapCount += msg.mapWidgets?.length ?? 0;
    mapCount += msg.parts?.filter(part => part.type === 'map').length ?? 0;
    if (msg.tool_calls?.some(call => call.function?.name === 'ask_user')) {
      hasAskUser = true;
    }
    if (msg.tool_calls?.length || msg.parts?.some(part => part.type === 'tool_call')) {
      hasToolCalls = true;
    }
    if (msg.thinking?.trim() || msg.parts?.some(part => part.type === 'thinking' && part.content.trim().length > 0)) {
      hasThinking = true;
    }
  }

  const attachmentSummary = summarizeAttachments(allAttachments, mapCount);
  if (attachmentSummary) {
    return { text: attachmentSummary, isPlaceholder: true };
  }

  if (options.isLastTurn && options.isStreaming) {
    return {
      text: hasToolCalls ? 'Working on response…' : 'Thinking…',
      isPlaceholder: true,
    };
  }

  if (hasAskUser) {
    return { text: 'Waiting for your answer', isPlaceholder: true };
  }

  if (hasToolCalls) {
    return { text: 'Tool activity', isPlaceholder: true };
  }

  if (hasThinking) {
    return { text: 'Thought process only', isPlaceholder: true };
  }

  return { text: '', isPlaceholder: true };
}

export function buildChatTurns(
  displayMessages: Message[],
  options?: { isGenerating?: boolean },
): ChatTurn[] {
  const rawTurns: Array<{
    userMessage: Message;
    assistantMessages: Message[];
  }> = [];

  for (const message of displayMessages) {
    if (message.role === 'user') {
      rawTurns.push({
        userMessage: message,
        assistantMessages: [],
      });
    } else if (message.role === 'assistant' && rawTurns.length > 0) {
      rawTurns[rawTurns.length - 1].assistantMessages.push(message);
    }
  }

  const isStreaming = Boolean(options?.isGenerating);
  const lastIndex = rawTurns.length - 1;

  return rawTurns.map((entry, index) => {
    const { userMessage, assistantMessages } = entry;
    const response = buildAssistantResponsePreview(assistantMessages, {
      isLastTurn: index === lastIndex,
      isStreaming,
    });

    const timestamp =
      typeof userMessage.timestamp === 'number' && Number.isFinite(userMessage.timestamp) && userMessage.timestamp > 0
        ? userMessage.timestamp
        : (assistantMessages[0]?.timestamp ?? 0);

    return {
      id: userMessage.id,
      index,
      targetMessageId: userMessage.id,
      messageIds: [userMessage.id, ...assistantMessages.map(msg => msg.id)],
      promptPreview: buildUserPromptPreview(userMessage),
      responsePreview: response.text,
      responseIsPlaceholder: response.isPlaceholder,
      timestamp,
    };
  });
}

export function formatTurnTimestamp(timestamp: number, now: number = Date.now(), locale?: string): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) {
    return '';
  }

  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) {
    return '';
  }

  const reference = new Date(now);
  const timeText = date.toLocaleTimeString(locale, {
    hour: 'numeric',
    minute: '2-digit',
  });

  const isSameDay =
    date.getFullYear() === reference.getFullYear() &&
    date.getMonth() === reference.getMonth() &&
    date.getDate() === reference.getDate();

  if (isSameDay) {
    return timeText;
  }

  const isSameYear = date.getFullYear() === reference.getFullYear();
  const dateText = date.toLocaleDateString(
    locale,
    isSameYear
      ? { month: 'short', day: 'numeric' }
      : { month: 'short', day: 'numeric', year: 'numeric' },
  );

  return `${dateText}, ${timeText}`;
}

export function findActiveTurnId(
  turns: TurnGeometry[],
  metrics: ActiveTurnScrollMetrics,
): string | null {
  if (turns.length === 0) return null;
  if (turns.length === 1) return turns[0].id;

  const maxScrollTop = Math.max(0, metrics.scrollHeight - metrics.clientHeight);
  const distanceFromBottom = Math.max(0, maxScrollTop - metrics.scrollTop);

  // If chat doesn't overflow vertically, default to the latest turn
  if (maxScrollTop <= 1) {
    return turns[turns.length - 1].id;
  }

  // Snapped to the very top
  if (metrics.scrollTop <= TOP_SNAP_THRESHOLD_PX) {
    return turns[0].id;
  }

  // Snapped to the very bottom
  if (distanceFromBottom <= BOTTOM_SNAP_THRESHOLD_PX) {
    return turns[turns.length - 1].id;
  }

  // Anchor reading line near the upper third of the scroll viewport
  const anchorY = metrics.containerTop + Math.min(180, Math.max(72, metrics.containerHeight * 0.3));

  let activeId = turns[0].id;
  for (const turn of turns) {
    if (turn.top <= anchorY && turn.bottom >= anchorY) {
      return turn.id;
    }
    if (turn.top <= anchorY) {
      activeId = turn.id;
    } else {
      break;
    }
  }

  return activeId;
}
