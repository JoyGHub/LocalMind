import { settingsState } from '../settings.service';
import { secretsService } from '../secrets.service';
import { serpApiService } from '../serpapi.service';
import { SerpApiLensType, SerpApiReverseImageResponse } from '../../types/interfaces';
import { ConversationImageEntry, resolveConversationImage } from '../../utils/conversation-images';
import { ToolDefinition } from './tool.interface';

interface ReverseImageSearchArgs {
  image_id?: string;
  search_type?: SerpApiLensType;
  max_results?: number;
}

const VALID_SEARCH_TYPES: SerpApiLensType[] = ['all', 'visual_matches', 'exact_matches'];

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
    return resolveConversationImage(trimmed, entries);
  }

  if (activeImageId) {
    const activeMatch = [...entries].reverse().find(
      entry => entry.stagedImageId === activeImageId || entry.id === activeImageId,
    );
    if (activeMatch) return activeMatch;
  }

  return entries[entries.length - 1];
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

function buildSummaryMessage(imageId: string, result: SerpApiReverseImageResponse): string {
  const kgTop = result.knowledgeGraph[0]?.title;
  const exactTop = result.exactMatches[0]?.title;
  const visualTop = result.visualMatches[0]?.title;
  const total = result.totalMatches;

  if (result.knowledgeGraph.length === 0 && total === 0) {
    return `No matching pages or visual matches were found for ${imageId}.`;
  }

  const parts: string[] = [];
  if (kgTop) parts.push(`top entity: "${kgTop}"`);
  if (result.exactMatches.length > 0) parts.push(`${result.exactMatches.length} exact match(es)`);
  if (result.visualMatches.length > 0) parts.push(`${result.visualMatches.length} visual match(es)`);
  if (!kgTop && exactTop) parts.push(`top exact match: "${exactTop}"`);
  else if (!kgTop && visualTop) parts.push(`top visual match: "${visualTop}"`);

  return `Found Google Lens results for ${imageId} (${parts.join(', ')}). Verify ambiguous results with search_web or fetch_web_page before answering.`;
}

export const reverseImageSearchTool: ToolDefinition = {
  name: 'reverse_image_search',
  description:
    'Identify an uploaded or previously generated image by running a Google Lens reverse image search via SerpApi. Works generically for characters, scenes, anime/movies/TV shows, artworks, memes, products, landmarks, plants/animals, book/album covers, and people. Uploads the image temporarily to SerpApi (auto-resized under 500 KB, 10-minute expiry). Use sparingly — each call consumes a limited SerpApi search credit (free tier is 250/month). Call it only when the user needs to identify an image or find its source and direct vision inspection or OCR is not enough. Prefer a single call with search_type "all" rather than separate exact_matches and visual_matches calls, avoid repeating it on the same image, and cross-check ambiguous matches or follow-up details with search_web or fetch_web_page.',
  parameters: {
    type: 'object',
    properties: {
      image_id: {
        type: 'string',
        description:
          'ID of the image in the conversation to search (e.g., "img_1", "latest", "latest_upload", "latest_generated", or a filename). Defaults to the most recent image.',
      },
      search_type: {
        type: 'string',
        enum: ['all', 'visual_matches', 'exact_matches'],
        description:
          'Optional Google Lens result mode: "all" (default from settings), "visual_matches" (similar images/items), or "exact_matches" (pages containing the exact image).',
      },
      max_results: {
        type: 'integer',
        description: 'Maximum results to return per match section (1–20; defaults to SerpApi settings).',
      },
    },
    required: [],
  },
  execute: async (args: ReverseImageSearchArgs = {}, context) => {
    try {
      if (context?.signal?.aborted) {
        throw createAbortError();
      }

      if (!settingsState.serpapiEnabled) {
        return {
          status: 'error',
          message: 'Reverse image search is disabled. Enable it in Settings -> Modules -> SerpApi.',
        };
      }

      if (!settingsState.serpapiApiKey?.trim() && !secretsService.isConfigured('serpapi_api_key')) {
        return {
          status: 'error',
          message: 'SerpApi API key is not configured. Add it in Settings -> Modules -> SerpApi.',
        };
      }

      const conversationImages = context?.conversationImages ?? [];
      const targetImage = resolveTargetImage(conversationImages, context?.activeImageId, args?.image_id);
      if (!targetImage) {
        return {
          status: 'error',
          message: args?.image_id
            ? `Image "${args.image_id}" was not found in this conversation.`
            : 'No uploaded or generated image was found in this conversation to search.',
        };
      }

      let searchType: SerpApiLensType | undefined;
      if (args?.search_type !== undefined) {
        const normalized = String(args.search_type).trim().toLowerCase() as SerpApiLensType;
        if (!VALID_SEARCH_TYPES.includes(normalized)) {
          return {
            status: 'error',
            message: `Invalid search_type "${args.search_type}". Use "all", "visual_matches", or "exact_matches".`,
          };
        }
        searchType = normalized;
      }

      let maxResults: number | undefined;
      if (args?.max_results !== undefined) {
        const parsed = Number(args.max_results);
        if (!Number.isInteger(parsed) || parsed < 1 || parsed > 20) {
          return {
            status: 'error',
            message: 'max_results must be an integer between 1 and 20.',
          };
        }
        maxResults = parsed;
      }

      context?.onProgress?.({
        running: true,
        status: 'searching image',
        imageId: targetImage.id,
      });

      const baseOptions = {
        ...(searchType ? { search_type: searchType } : {}),
        ...(maxResults !== undefined ? { max_results: maxResults } : {}),
      };

      const sourceImageId = targetImage.stagedImageId;
      let result: SerpApiReverseImageResponse;
      if (sourceImageId) {
        try {
          result = await serpApiService.reverseImageSearch(
            { source_image_id: sourceImageId, ...baseOptions },
            context?.signal,
          );
        } catch (err: any) {
          if (err?.name === 'AbortError' || context?.signal?.aborted) {
            throw err;
          }
          const msg = String(err?.message || '').toLowerCase();
          if (msg.includes('not found') && targetImage.imageData) {
            const imageBase64 = targetImage.imageData.startsWith('data:')
              ? targetImage.imageData
              : await fetchUrlAsBase64(targetImage.imageData, context?.signal);
            result = await serpApiService.reverseImageSearch(
              { image_base64: imageBase64, ...baseOptions },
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
        result = await serpApiService.reverseImageSearch(
          { image_base64: imageBase64, ...baseOptions },
          context?.signal,
        );
      }

      if (context?.signal?.aborted) {
        throw createAbortError();
      }

      return {
        ...result,
        imageId: targetImage.id,
        ...(targetImage.fileName ? { fileName: targetImage.fileName } : {}),
        message: buildSummaryMessage(targetImage.id, result),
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
        message: error?.message || 'Reverse image search failed.',
      };
    }
  },
};
