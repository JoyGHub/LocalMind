import { Message } from '../types/interfaces';
import { getMessageAttachments } from './message-parts';

export interface ConversationImageEntry {
  id: string;
  source: 'upload' | 'generated';
  messageId: string;
  role: Message['role'];
  fileName?: string;
  mimeType?: string;
  prompt?: string;
  imageData: string;
  stagedImageId?: string;
  width?: number;
  height?: number;
  isExtractedFrame?: boolean;
  frameTimeLabel?: string;
  frameSourceName?: string;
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

export function extractServerImageId(urlOrName?: string): string | undefined {
  if (!urlOrName) return undefined;
  const trimmed = urlOrName.trim();
  const match = trimmed.match(/\/api\/(?:upscale|image-gen)\/(?:uploads|images)\/([^/?#]+)$/i);
  if (match?.[1]) {
    return match[1];
  }
  if (!trimmed.includes('/') && !trimmed.includes('\\') && !trimmed.startsWith('data:')) {
    return trimmed;
  }
  return undefined;
}

const LOCAL_SERVER_IMAGE_PATH_RE =
  /^(?:https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?)?(\/api\/(?:image-gen\/images|upscale\/(?:images|uploads))\/[^/?#]+)(?:[?#].*)?$/i;

/**
 * Extracts a normalized local backend image path (`/api/image-gen/images/...`,
 * `/api/upscale/images/...`, or `/api/upscale/uploads/...`) if the input points to one.
 */
export function normalizeLocalServerImagePath(urlOrPath?: string): string | undefined {
  if (!urlOrPath || typeof urlOrPath !== 'string') return undefined;
  const trimmed = urlOrPath.trim();
  if (!trimmed || trimmed.startsWith('data:') || trimmed.length > 512) return undefined;
  const match = trimmed.match(LOCAL_SERVER_IMAGE_PATH_RE);
  return match?.[1];
}

/**
 * Collects all deduplicated local backend image paths referenced by a list of messages
 * (generated/edited images, upscaled images, staged uploads, and tool result attachments).
 */
export function extractServerImagePathsFromMessages(messages: Message[]): string[] {
  const paths: string[] = [];
  const seen = new Set<string>();

  const addRef = (rawRef?: string) => {
    const normalized = normalizeLocalServerImagePath(rawRef);
    if (normalized && !seen.has(normalized)) {
      seen.add(normalized);
      paths.push(normalized);
    }
  };

  for (const message of messages) {
    for (const attachment of getMessageAttachments(message)) {
      if (attachment.type === 'generated-image') {
        if (attachment.url) {
          addRef(attachment.url);
        } else if (attachment.name && !attachment.name.includes('/') && !attachment.name.includes('\\')) {
          addRef(`/api/image-gen/images/${attachment.name}`);
        }
      }
    }

    if (Array.isArray(message.stagedImages)) {
      for (const staged of message.stagedImages) {
        if (staged.imageUrl) {
          addRef(staged.imageUrl);
        } else if (staged.fileName && !staged.fileName.includes('/') && !staged.fileName.includes('\\')) {
          addRef(`/api/upscale/uploads/${staged.fileName}`);
        } else if (staged.imageId && !staged.imageId.includes('/') && !staged.imageId.includes('\\')) {
          addRef(`/api/upscale/uploads/${staged.imageId}`);
        }
      }
    }

    if (Array.isArray(message.images)) {
      for (const img of message.images) {
        addRef(img);
      }
    }

    if (message.role === 'tool' && typeof message.content === 'string' && message.content.includes('generated-image')) {
      try {
        const parsed = JSON.parse(message.content);
        if (parsed?.attachment?.type === 'generated-image') {
          if (typeof parsed.attachment.url === 'string') {
            addRef(parsed.attachment.url);
          } else if (typeof parsed.attachment.name === 'string' && !parsed.attachment.name.includes('/') && !parsed.attachment.name.includes('\\')) {
            addRef(`/api/image-gen/images/${parsed.attachment.name}`);
          }
        }
      } catch {
        // Ignore non-JSON tool payloads.
      }
    }

    if (message.role === 'tool' && message.name === 'extract_video_frames' && typeof message.content === 'string') {
      try {
        const parsed = JSON.parse(message.content);
        if (Array.isArray(parsed?.frames)) {
          for (const frame of parsed.frames) {
            if (typeof frame?.imageUrl === 'string') {
              addRef(frame.imageUrl);
            } else if (typeof frame?.fileName === 'string' && !frame.fileName.includes('/') && !frame.fileName.includes('\\')) {
              addRef(`/api/upscale/uploads/${frame.fileName}`);
            }
          }
        }
      } catch {
        // Ignore non-JSON tool payloads.
      }
    }
  }

  return paths;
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
        const matchedStaged = message.stagedImages?.[index];
        const mimeType = matchedFile?.type?.startsWith('image/') ? matchedFile.type : undefined;
        const entry: ConversationImageEntry = {
          id: `img_${++counter}`,
          source: 'upload',
          messageId: message.id,
          role: message.role,
          fileName: matchedFile?.name ?? matchedStaged?.fileName,
          mimeType,
          imageData: toImageDataUri(rawImage, mimeType),
          ...(matchedStaged?.imageId ? { stagedImageId: matchedStaged.imageId } : {}),
          ...(matchedStaged?.width ? { width: matchedStaged.width } : {}),
          ...(matchedStaged?.height ? { height: matchedStaged.height } : {}),
        };
        entries.push(entry);
        messageEntries.push(entry);
      });
    }

    for (const attachment of getMessageAttachments(message)) {
      if (attachment.type === 'generated-image' && attachment.url) {
        const stagedImageId = extractServerImageId(attachment.url) ?? extractServerImageId(attachment.name);
        const entry: ConversationImageEntry = {
          id: `img_${++counter}`,
          source: 'generated',
          messageId: message.id,
          role: message.role,
          fileName: attachment.name,
          prompt: attachment.prompt,
          imageData: attachment.url,
          ...(stagedImageId ? { stagedImageId } : {}),
          ...(attachment.width ? { width: attachment.width } : {}),
          ...(attachment.height ? { height: attachment.height } : {}),
        };
        entries.push(entry);
        messageEntries.push(entry);
      }
    }

    if (message.role === 'tool' && message.name === 'extract_video_frames' && typeof message.content === 'string') {
      try {
        const parsed = JSON.parse(message.content);
        if (Array.isArray(parsed?.frames)) {
          const sourceLabel = typeof parsed.originalName === 'string' && parsed.originalName ? parsed.originalName : parsed.fileName;
          for (const frame of parsed.frames) {
            if (!frame || typeof frame.imageUrl !== 'string' || !frame.imageUrl) continue;
            const stagedImageId = typeof frame.imageId === 'string' ? frame.imageId : extractServerImageId(frame.imageUrl);
            const formattedTime = typeof frame.formattedTime === 'string' && frame.formattedTime.trim() ? frame.formattedTime.trim() : undefined;
            const timeLabel = formattedTime ? `at ${formattedTime}` : undefined;
            const descParts = ['extracted frame', timeLabel, sourceLabel ? `from ${sourceLabel}` : undefined].filter(Boolean);
            const entry: ConversationImageEntry = {
              id: `img_${++counter}`,
              source: 'upload',
              messageId: message.id,
              role: message.role,
              fileName: typeof frame.fileName === 'string' ? frame.fileName : undefined,
              prompt: descParts.join(' '),
              imageData: frame.imageUrl,
              isExtractedFrame: true,
              ...(formattedTime ? { frameTimeLabel: formattedTime } : {}),
              ...(typeof sourceLabel === 'string' && sourceLabel.trim() ? { frameSourceName: sourceLabel.trim() } : {}),
              ...(stagedImageId ? { stagedImageId } : {}),
              ...(typeof frame.width === 'number' ? { width: frame.width } : {}),
              ...(typeof frame.height === 'number' ? { height: frame.height } : {}),
            };
            entries.push(entry);
            messageEntries.push(entry);
          }
        }
      } catch {
        // Ignore non-JSON tool payloads.
      }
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
 * Returns a human-readable display label for a conversation image entry:
 * - Extracted video frames: `"frame at 00:01.5"` (or `"frame at 00:01.5 (video.mp4)"` when frames from multiple videos exist)
 * - Uploaded/generated images: their real `fileName` when available
 */
export function getImageDisplayLabel(
  entry: ConversationImageEntry,
  allEntries?: ConversationImageEntry[],
): string | undefined {
  if (entry.isExtractedFrame) {
    const baseLabel = entry.frameTimeLabel ? `frame at ${entry.frameTimeLabel}` : 'extracted frame';
    if (entry.frameSourceName && Array.isArray(allEntries)) {
      const distinctSources = new Set(
        allEntries
          .filter(item => item.isExtractedFrame && item.frameSourceName)
          .map(item => item.frameSourceName),
      );
      if (distinctSources.size > 1) {
        return `${baseLabel} (${entry.frameSourceName})`;
      }
    }
    return baseLabel;
  }

  const fileName = entry.fileName?.trim();
  return fileName || undefined;
}

/**
 * Formats a compact image catalog for the LLM when the conversation contains images.
 */
export function formatConversationImagesContext(
  entries: ConversationImageEntry[],
  options: {
    includeImageGen?: boolean;
    includeUpscaler?: boolean;
    includeCompress?: boolean;
    includeOcr?: boolean;
    includeReverseImageSearch?: boolean;
    includeImageToStl?: boolean;
  } = {
    includeImageGen: true,
    includeUpscaler: false,
    includeCompress: false,
    includeOcr: false,
    includeReverseImageSearch: false,
    includeImageToStl: false,
  },
): string {
  if (entries.length === 0) return '';

  const includeImageGen = options.includeImageGen ?? true;
  const includeUpscaler = options.includeUpscaler ?? false;
  const includeCompress = options.includeCompress ?? false;
  const includeOcr = options.includeOcr ?? false;
  const includeReverseImageSearch = options.includeReverseImageSearch ?? false;
  const includeImageToStl = options.includeImageToStl ?? false;

  const lines = entries.map((entry, idx) => {
    const isLatest = idx === entries.length - 1;
    const origin = entry.source === 'upload' ? 'uploaded image' : 'generated image';
    const details: string[] = [];
    if (entry.fileName) details.push(`file: "${entry.fileName}"`);
    if (entry.width && entry.height) details.push(`${entry.width}x${entry.height}`);
    if (entry.stagedImageId && includeUpscaler) details.push(`stagedId: "${entry.stagedImageId}"`);
    if (entry.prompt) {
      const shortPrompt = entry.prompt.length > 80 ? `${entry.prompt.slice(0, 77)}...` : entry.prompt;
      details.push(`prompt: "${shortPrompt}"`);
    }
    const detailSuffix = details.length > 0 ? ` (${details.join(', ')})` : '';
    return `- ${entry.id}: ${origin}${detailSuffix}${isLatest ? ' [most recent]' : ''}`;
  });

  const capabilities: string[] = [];
  if (includeImageGen) {
    capabilities.push('image-to-image generation/editing via `generate_image` (`input_image` / `reference_images`)');
  }
  if (includeUpscaler) {
    const active = entries[entries.length - 1];
    const activeLabel = active.stagedImageId || active.id;
    const dimsLabel = active.width && active.height ? ` (${active.width}x${active.height})` : '';
    capabilities.push(`AI upscaling via \`upscale_image\` (active image id: "${activeLabel}"${dimsLabel})`);
  }
  if (includeCompress) {
    capabilities.push('local compression, resizing, and format conversion via `compress_image` (`image_id`)');
  }
  if (includeOcr) {
    capabilities.push('text extraction (OCR) via `extract_image_text` (`image_id`)');
  }
  if (includeReverseImageSearch) {
    capabilities.push('visual identification / reverse image search via `reverse_image_search` (`image_id`)');
  }
  if (includeImageToStl) {
    capabilities.push('3D printable STL conversion (relief, lithophane, coaster, keychain) via `image_to_stl` (`image_id`)');
  }

  const header =
    capabilities.length > 0
      ? `Images available in this conversation for ${capabilities.join(' and ')} (use the img_N IDs for tool calls, but refer to images by their actual filenames or frame timestamps in your replies to the user):`
      : 'Images available in this conversation (refer to images by their actual filenames or frame timestamps in your replies to the user rather than internal IDs like img_1):';

  return [header, ...lines].join('\n');
}
