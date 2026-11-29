import { Message } from '../types/interfaces';

export interface ConversationImageEntry {
  id: string;
  source: 'upload' | 'generated';
  messageId: string;
  role: Message['role'];
  fileName?: string;
  mimeType?: string;
  prompt?: string;
  imageData: string;
}

export interface ConversationImageIndex {
  entries: ConversationImageEntry[];
  byMessageId: Map<string, ConversationImageEntry[]>;
}

const MIME_PREFIX_MAP: Array<[string, string]> = [
  ['iVBOR', 'image/png'],
  ['/9j/', 'image/jpeg'],
  ['UklGR', 'image/webp'],
  ['R0lGOD', 'image/gif'],
  ['Qk', 'image/bmp'],
  ['PHN2Z', 'image/svg+xml'],
  ['PD94b', 'image/svg+xml'],
];

/**
 * Infers a MIME type from raw base64 bytes and returns a valid `data:` URI.
 */
export function toImageDataUri(base64OrDataUri: string, preferredMime?: string): string {
  const trimmed = base64OrDataUri.trim();
  if (!trimmed || trimmed.startsWith('data:')) {
    return trimmed;
  }

  let mime = preferredMime && preferredMime.startsWith('image/') ? preferredMime : undefined;
  if (!mime) {
    const matched = MIME_PREFIX_MAP.find(([prefix]) => trimmed.startsWith(prefix));
    mime = matched ? matched[1] : 'image/png';
  }
  return `data:${mime};base64,${trimmed}`;
}

/**
 * Indexes all uploaded and generated images in chronological conversation order (`img_1`, `img_2`, ...).
 */
export function collectConversationImages(messages: Message[]): ConversationImageIndex {
  const entries: ConversationImageEntry[] = [];
  const byMessageId = new Map<string, ConversationImageEntry[]>();
  let counter = 0;

  for (const message of messages) {
    const messageEntries: ConversationImageEntry[] = [];

    if (Array.isArray(message.images) && message.images.length > 0) {
      const imageFiles = (message.attachedFiles ?? []).filter(file => file.type?.startsWith('image/'));

      message.images.forEach((rawImage, index) => {
        if (!rawImage || typeof rawImage !== 'string') return;
        const matchedFile = imageFiles[index] ?? message.attachedFiles?.[index];
        const mimeType = matchedFile?.type?.startsWith('image/') ? matchedFile.type : undefined;
        const entry: ConversationImageEntry = {
          id: `img_${++counter}`,
          source: 'upload',
          messageId: message.id,
          role: message.role,
          fileName: matchedFile?.name,
          mimeType,
          imageData: toImageDataUri(rawImage, mimeType),
        };
        entries.push(entry);
        messageEntries.push(entry);
      });
    }

    if (message.attachment?.type === 'generated-image' && message.attachment.url) {
      const entry: ConversationImageEntry = {
        id: `img_${++counter}`,
        source: 'generated',
        messageId: message.id,
        role: message.role,
        fileName: message.attachment.name,
        prompt: message.attachment.prompt,
        imageData: message.attachment.url,
      };
      entries.push(entry);
      messageEntries.push(entry);
    }

    if (messageEntries.length > 0) {
      byMessageId.set(message.id, messageEntries);
    }
  }

  return { entries, byMessageId };
}

function stripRefQuotes(value: string): string {
  return value.trim().replace(/^[`'"]+|[`'"]+$/g, '').trim();
}

/**
 * Resolves an image reference (such as `"img_1"`, `"latest"`, `"latest_upload"`, or a filename/URL)
 * against the conversation's indexed images.
 */
export function resolveConversationImage(reference: string, entries: ConversationImageEntry[]): ConversationImageEntry | undefined {
  const normalized = stripRefQuotes(reference);
  if (!normalized || entries.length === 0) return undefined;

  const lower = normalized.toLowerCase();
  if (lower === 'latest' || lower === 'last' || lower === 'most_recent') {
    return entries[entries.length - 1];
  }
  if (lower === 'latest_upload' || lower === 'last_upload') {
    return [...entries].reverse().find(entry => entry.source === 'upload');
  }
  if (lower === 'latest_generated' || lower === 'last_generated') {
    return [...entries].reverse().find(entry => entry.source === 'generated');
  }

  const numericOnly = /^\d+$/.test(lower) ? `img_${lower}` : lower;
  const byId = entries.find(entry => entry.id.toLowerCase() === numericOnly);
  if (byId) return byId;

  const byExactUrl = [...entries].reverse().find(entry => entry.imageData === normalized);
  if (byExactUrl) return byExactUrl;

  const baseName = normalized.split(/[\\/]/).pop()?.toLowerCase();
  if (baseName) {
    const byFileName = [...entries].reverse().find(entry => entry.fileName?.toLowerCase() === baseName);
    if (byFileName) return byFileName;
  }

  return undefined;
}

/**
 * Formats a compact image catalog for the LLM when the conversation contains images.
 */
export function formatConversationImagesContext(entries: ConversationImageEntry[]): string {
  if (entries.length === 0) return '';

  const lines = entries.map((entry, idx) => {
    const isLatest = idx === entries.length - 1;
    const origin = entry.source === 'upload' ? 'uploaded image' : 'generated image';
    const details: string[] = [];
    if (entry.fileName) details.push(`file: "${entry.fileName}"`);
    if (entry.prompt) {
      const shortPrompt = entry.prompt.length > 80 ? `${entry.prompt.slice(0, 77)}...` : entry.prompt;
      details.push(`prompt: "${shortPrompt}"`);
    }
    const detailSuffix = details.length > 0 ? ` (${details.join(', ')})` : '';
    return `- ${entry.id}: ${origin}${detailSuffix}${isLatest ? ' [most recent]' : ''}`;
  });

  return [
    'Images available in this conversation for image-to-image generation/editing via `generate_image` (`input_image` / `reference_images`):',
    ...lines,
  ].join('\n');
}
