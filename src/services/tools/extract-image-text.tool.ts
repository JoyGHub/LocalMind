import { ollamaService } from '../ollama.service';
import { ToolDefinition } from './tool.interface';
import { ConversationImageEntry, resolveConversationImage } from '../../utils/conversation-images';

interface ExtractImageTextArgs {
  image_id?: string;
  language?: string;
}

interface BackendOcrLine {
  text: string;
  confidence: number;
}

interface BackendOcrResponse {
  status: 'success';
  engine: string;
  language: string;
  width: number;
  height: number;
  confidence: number;
  characterCount: number;
  wordCount: number;
  lines: BackendOcrLine[];
  text: string;
}

const DEFAULT_LANGUAGE = 'auto';
const LANGUAGE_CODE_RE = /^[a-z]{2,12}(?:_[a-z]{2,6})?(?:\+[a-z]{2,12}(?:_[a-z]{2,6})?)*$/i;

function createAbortError(): Error {
  const error = new Error('The operation was aborted.');
  error.name = 'AbortError';
  return error;
}

function resolveTargetImage(
  entries: ConversationImageEntry[],
  activeImageId?: string,
  requestedId?: string,
): ConversationImageEntry | undefined {
  if (entries.length === 0) return undefined;

  if (typeof requestedId === 'string' && requestedId.trim()) {
    const trimmed = requestedId.trim();
    const byStaged = [...entries].reverse().find(entry => entry.stagedImageId === trimmed);
    if (byStaged) return byStaged;
    const byConv = resolveConversationImage(trimmed, entries);
    if (byConv) return byConv;
    return undefined;
  }

  if (activeImageId) {
    const activeMatch = [...entries].reverse().find(
      entry => entry.stagedImageId === activeImageId || entry.id === activeImageId,
    );
    if (activeMatch) return activeMatch;
  }

  return entries[entries.length - 1];
}

function normalizeLanguage(rawLanguage?: string): string {
  if (typeof rawLanguage !== 'string' || !rawLanguage.trim()) {
    return DEFAULT_LANGUAGE;
  }
  const normalized = rawLanguage.trim().toLowerCase();
  if (!LANGUAGE_CODE_RE.test(normalized)) {
    throw new Error(
      `Invalid OCR language code "${rawLanguage}". Use values such as "auto", "eng", "spa", "fra", "deu", "jpn", "kor", "rus", "ara", or combined codes like "eng+fra".`,
    );
  }
  return normalized;
}

async function fetchUrlAsBase64(url: string, signal?: AbortSignal): Promise<string> {
  const response = await fetch(url, { signal });
  if (!response.ok) {
    throw new Error(`Could not fetch source image (${response.status}).`);
  }
  const blob = await response.blob();
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error ?? new Error('Failed to encode image.'));
    reader.readAsDataURL(blob);
  });
}

async function callBackendOcr(
  payload: Record<string, string>,
  signal?: AbortSignal,
): Promise<BackendOcrResponse> {
  const response = await fetch(`${ollamaService.proxyUrl}/tools/extract_image_text`, {
    method: 'POST',
    signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    const errBody = await response.json().catch(() => ({}));
    const errMessage = typeof errBody?.error === 'string' ? errBody.error : `OCR request failed (${response.status}).`;
    throw new Error(errMessage);
  }

  return (await response.json()) as BackendOcrResponse;
}

export const extractImageTextTool: ToolDefinition = {
  name: 'extract_image_text',
  description:
    'Extract readable text (OCR) from an uploaded or previously generated image locally using RapidOCR (PP-OCR neural detector and recognizer). Handles dark mode, white text on colorful gradients, screenshots, memes, signs, and documents. Use this whenever the user asks to read, transcribe, copy, or extract text from an image.',
  parameters: {
    type: 'object',
    properties: {
      image_id: {
        type: 'string',
        description:
          'ID of the image in the conversation to extract text from (e.g., "img_1", "latest", "latest_upload", "latest_generated", or a filename). Defaults to the most recent image.',
      },
      language: {
        type: 'string',
        description:
          'Optional language hint (default "auto"). The built-in multilingual model handles English, Spanish, French, German, Italian, Portuguese, other Latin languages, Greek, Japanese, and Chinese offline. Use "rus"/"cyrillic", "kor"/"korean", "ara"/"arabic", "hin"/"devanagari", "tha"/"thai", "tam"/"tamil", or "tel"/"telugu" for those scripts.',
      },
    },
    required: [],
  },
  execute: async (args: ExtractImageTextArgs = {}, context) => {
    try {
      if (context?.signal?.aborted) {
        throw createAbortError();
      }

      const conversationImages = context?.conversationImages ?? [];
      const targetImage = resolveTargetImage(conversationImages, context?.activeImageId, args?.image_id);
      if (!targetImage) {
        return {
          status: 'error',
          message: args?.image_id
            ? `Image "${args.image_id}" was not found in this conversation.`
            : 'No uploaded or generated image was found in this conversation to extract text from.',
        };
      }

      const language = normalizeLanguage(args?.language);
      context?.onProgress?.({
        running: true,
        status: 'extracting text',
        imageId: targetImage.id,
      });

      const sourceImageId = targetImage.stagedImageId;
      let result: BackendOcrResponse;
      if (sourceImageId) {
        try {
          result = await callBackendOcr(
            { source_image_id: sourceImageId, language },
            context?.signal,
          );
        } catch (err: any) {
          if (err?.name === 'AbortError' || context?.signal?.aborted) {
            throw err;
          }
          const message = String(err?.message || '');
          if (message.toLowerCase().includes('not found') && targetImage.imageData) {
            const imageBase64 = targetImage.imageData.startsWith('data:')
              ? targetImage.imageData
              : await fetchUrlAsBase64(targetImage.imageData, context?.signal);
            result = await callBackendOcr(
              { image_base64: imageBase64, language },
              context?.signal,
            );
          } else {
            throw err;
          }
        }
      } else {
        const imageBase64 = targetImage.imageData.startsWith('data:')
          ? targetImage.imageData
          : await fetchUrlAsBase64(targetImage.imageData, context?.signal);
        result = await callBackendOcr(
          { image_base64: imageBase64, language },
          context?.signal,
        );
      }

      if (context?.signal?.aborted) {
        throw createAbortError();
      }

      const text = (result.text ?? '').trim();
      const confidence = Math.round(result.confidence ?? 0);
      const wordCount = result.wordCount ?? (text ? text.split(/\s+/).length : 0);
      const characterCount = result.characterCount ?? text.length;

      return {
        status: 'success',
        engine: result.engine || 'rapidocr',
        imageId: targetImage.id,
        ...(targetImage.fileName ? { fileName: targetImage.fileName } : {}),
        language: result.language || language,
        confidence,
        characterCount,
        wordCount,
        lines: result.lines ?? [],
        text,
        message: text
          ? `Extracted ${wordCount} word(s) (${characterCount} characters) from ${targetImage.id} at ${confidence}% confidence.`
          : `No readable text was detected in ${targetImage.id}.`,
      };
    } catch (error: any) {
      if (context?.signal?.aborted || error?.name === 'AbortError') {
        if (error?.name === 'AbortError') {
          throw error;
        }
        throw createAbortError();
      }
      return {
        status: 'error',
        message: error?.message || 'Failed to extract text from image.',
      };
    }
  },
};
