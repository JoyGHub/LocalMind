import { ToolCall } from '../types/interfaces';

export type StatusPart = { text: string; emphasis?: boolean };

export interface ToolStatus {
  icon: string;
  parts: StatusPart[];
}

export type ToolStatusTense = 'present' | 'past';

function getText(args: Record<string, any> | undefined, key: string): string | undefined {
  const value = args?.[key];
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function formatUrlDetail(rawUrl: string | undefined): string | undefined {
  if (!rawUrl) return undefined;
  try {
    const parsed = new URL(rawUrl);
    const pathname = parsed.pathname && parsed.pathname !== '/' ? parsed.pathname : '';
    return `${parsed.host}${pathname}`;
  } catch {
    return rawUrl;
  }
}

export function formatCodeLanguageLabel(language: string | undefined): string | undefined {
  if (!language) return undefined;
  const normalized = language.trim().toLowerCase();
  if (!normalized) return undefined;
  if (normalized === 'python') return 'Python';
  if (normalized === 'javascript') return 'JavaScript';
  return language.trim();
}

function formatScaleLabel(rawScale: unknown): string | undefined {
  if (typeof rawScale === 'number' && Number.isFinite(rawScale)) {
    return `${rawScale}x`;
  }
  if (typeof rawScale === 'string' && rawScale.trim()) {
    return `${rawScale.trim().replace(/x$/i, '')}x`;
  }
  return undefined;
}

function buildStatus(
  icon: string,
  parts: StatusPart[],
  tense: ToolStatusTense,
): ToolStatus {
  return {
    icon,
    parts: tense === 'present' ? [...parts, { text: '…' }] : parts,
  };
}

function withDetail(
  icon: string,
  prefix: string,
  detail: string | undefined,
  fallback: string,
  tense: ToolStatusTense,
): ToolStatus {
  return buildStatus(
    icon,
    [
      { text: prefix },
      { text: detail || fallback, emphasis: Boolean(detail) },
    ],
    tense,
  );
}

export function getToolStatus(call: ToolCall, tense: ToolStatusTense = 'present'): ToolStatus {
  const name = call?.function?.name ?? '';
  const args = call?.function?.arguments ?? {};
  const isPresent = tense === 'present';

  switch (name) {
    case 'search_web':
      return withDetail('search', isPresent ? 'Searching for ' : 'Searched for ', getText(args, 'query'), 'information', tense);
    case 'fetch_web_page':
      return withDetail('globe', isPresent ? 'Reading ' : 'Read ', formatUrlDetail(getText(args, 'url')), 'the requested web page', tense);
    case 'inspect_file':
      return withDetail('file-earmark-search', isPresent ? 'Inspecting ' : 'Inspected ', getText(args, 'file_id'), 'the attached file', tense);
    case 'read_document':
      return withDetail('file-earmark-text', isPresent ? 'Reading ' : 'Read ', getText(args, 'file_id'), 'the attached document', tense);
    case 'search_document':
      return withDetail('search', isPresent ? 'Searching files for ' : 'Searched files for ', getText(args, 'query'), 'matches', tense);
    case 'query_tabular_data':
      return withDetail('table', isPresent ? 'Querying ' : 'Queried ', getText(args, 'file_id'), 'the attached dataset', tense);
    case 'transcribe_media':
      return withDetail('mic', isPresent ? 'Transcribing ' : 'Transcribed ', getText(args, 'file_id'), 'the attached media', tense);
    case 'extract_video_frames':
      return withDetail('film', isPresent ? 'Extracting frames from ' : 'Extracted frames from ', getText(args, 'file_id'), 'the attached video', tense);
    case 'extract_image_text':
      return withDetail('card-text', isPresent ? 'Reading text in ' : 'Read text in ', getText(args, 'image_id'), 'the image', tense);
    case 'reverse_image_search':
      return withDetail('image', isPresent ? 'Searching the web for ' : 'Searched the web for ', getText(args, 'image_id'), 'the image', tense);
    case 'search_place_by_query':
      return withDetail('geo-alt', isPresent ? 'Finding places matching ' : 'Found places matching ', getText(args, 'query'), 'your search', tense);
    case 'search_nearby_places':
      return withDetail('geo-alt', isPresent ? 'Finding nearby ' : 'Found nearby ', getText(args, 'category'), 'places', tense);
    case 'get_weather':
      return withDetail('cloud-sun', isPresent ? 'Getting weather for ' : 'Got weather for ', getText(args, 'location'), 'your location', tense);
    case 'get_country_info':
      return withDetail('globe', isPresent ? 'Getting info on ' : 'Got info on ', getText(args, 'country_name'), 'the requested country', tense);
    case 'get_wikipedia_summary':
      return withDetail('book', isPresent ? 'Looking up ' : 'Looked up ', getText(args, 'topic'), 'that topic', tense);
    case 'get_world_time':
      return withDetail('clock', isPresent ? 'Checking the time in ' : 'Checked the time in ', getText(args, 'timezone'), 'the requested location', tense);
    case 'get_crypto_price':
      return withDetail('currency-bitcoin', isPresent ? 'Checking the price of ' : 'Checked the price of ', getText(args, 'coin_id'), 'that cryptocurrency', tense);
    case 'search_memories':
      return withDetail(
        'journal-text',
        isPresent ? 'Searching your memories for ' : 'Searched memories for ',
        getText(args, 'query'),
        'relevant details',
        tense,
      );
    case 'get_all_memories':
      return buildStatus(
        'journal-text',
        [{ text: isPresent ? 'Retrieving your saved memories' : 'Retrieved saved memories' }],
        tense,
      );
    case 'add_memory':
      return buildStatus('bookmark-plus', [{ text: isPresent ? 'Saving a memory' : 'Saved a memory' }], tense);
    case 'update_memory':
      return buildStatus('pencil-square', [{ text: isPresent ? 'Updating a memory' : 'Updated a memory' }], tense);
    case 'delete_memory':
      return buildStatus('trash', [{ text: isPresent ? 'Deleting a memory' : 'Deleted a memory' }], tense);
    case 'generate_pdf_report':
      return withDetail('file-earmark-pdf', isPresent ? 'Generating a PDF about ' : 'Generated a PDF about ', getText(args, 'title'), 'your topic', tense);
    case 'generate_image': {
      const inputImage = getText(args, 'input_image');
      if (inputImage) {
        return withDetail('image', isPresent ? 'Editing ' : 'Edited ', inputImage, 'your image', tense);
      }
      return withDetail('image', isPresent ? 'Generating an image of ' : 'Generated an image of ', getText(args, 'prompt'), 'your description', tense);
    }
    case 'upscale_image':
      return withDetail('arrows-angle-expand', isPresent ? 'Upscaling image ' : 'Upscaled image ', formatScaleLabel(args?.scale), 'locally', tense);
    case 'compress_image': {
      const rawFormat = getText(args, 'format');
      const formatLabel = rawFormat ? rawFormat.toUpperCase() : undefined;
      if (formatLabel) {
        return withDetail('file-earmark-zip', isPresent ? 'Compressing image as ' : 'Compressed image as ', formatLabel, 'image', tense);
      }
      return buildStatus('file-earmark-zip', [{ text: isPresent ? 'Compressing image' : 'Compressed image' }], tense);
    }
    case 'render_diagram':
      return withDetail('diagram-3', isPresent ? 'Creating diagram ' : 'Created diagram ', getText(args, 'title'), 'diagram', tense);
    case 'render_chart':
      return withDetail('bar-chart-line', isPresent ? 'Creating chart ' : 'Created chart ', getText(args, 'title'), 'chart', tense);
    case 'plot_math':
      return withDetail('graph-up', isPresent ? 'Plotting ' : 'Plotted ', getText(args, 'title'), 'math function', tense);
    case 'render_widget':
      return withDetail('window', isPresent ? 'Building widget ' : 'Built widget ', getText(args, 'title'), 'interactive widget', tense);
    case 'render_diff':
      return withDetail('file-diff', isPresent ? 'Creating diff ' : 'Created diff ', getText(args, 'title'), 'diff', tense);
    case 'calculator': {
      const expression = getText(args, 'expression');
      if (expression) {
        return withDetail('calculator', isPresent ? 'Calculating ' : 'Calculated ', expression, '', tense);
      }
      return buildStatus('calculator', [{ text: isPresent ? 'Calculating' : 'Calculated' }], tense);
    }
    case 'convert_units': {
      const from = getText(args, 'from_unit');
      const to = getText(args, 'to_unit');
      return buildStatus(
        'arrow-left-right',
        [
          { text: isPresent ? 'Converting ' : 'Converted ' },
          { text: from || 'one unit', emphasis: Boolean(from) },
          { text: ' to ' },
          { text: to || 'another unit', emphasis: Boolean(to) },
        ],
        tense,
      );
    }
    case 'convert_timestamp_to_date':
      return buildStatus('calendar3', [{ text: isPresent ? 'Converting timestamp' : 'Converted timestamp' }], tense);
    case 'get_user_latitude_and_longitude':
      return buildStatus('geo-alt', [{ text: isPresent ? 'Getting your location' : 'Got your location' }], tense);
    case 'get_system_info':
      return buildStatus('cpu', [{ text: isPresent ? 'Inspecting system info' : 'Inspected system info' }], tense);
    case 'execute_code':
      return withDetail(
        'terminal',
        isPresent ? 'Running ' : 'Ran ',
        formatCodeLanguageLabel(getText(args, 'language')),
        'code',
        tense,
      );
    case 'install_code_module':
      return withDetail('box-seam', isPresent ? 'Installing ' : 'Installed ', getText(args, 'package'), 'package', tense);
    case 'ask_user':
      return withDetail('question-circle', isPresent ? 'Asking ' : 'Asked ', getText(args, 'question'), 'a clarifying question', tense);
    default: {
      const readableName = name.replace(/_/g, ' ').trim() || 'tool';
      return buildStatus('gear', [{ text: `${isPresent ? 'Running' : 'Ran'} ${readableName}` }], tense);
    }
  }
}

export function getToolLiveLabel(call: ToolCall, progress?: unknown): StatusPart[] {
  const name = call?.function?.name ?? '';
  if (progress && typeof progress === 'object') {
    const payload = progress as Record<string, unknown>;
    if (name === 'generate_image') {
      const step = typeof payload.step === 'number' && Number.isFinite(payload.step) ? payload.step : undefined;
      const totalStepsRaw = payload.totalSteps ?? payload.total_steps;
      const totalSteps = typeof totalStepsRaw === 'number' && Number.isFinite(totalStepsRaw) ? totalStepsRaw : undefined;
      if (step !== undefined && totalSteps !== undefined && totalSteps > 0) {
        const inputImage = getText(call.function.arguments, 'input_image');
        const verb = inputImage ? 'Editing image' : 'Generating image';
        return [{ text: `${verb} (${Math.round(step)}/${Math.round(totalSteps)})…` }];
      }
    }
    if (name === 'upscale_image') {
      const rawPercent = payload.percent ?? payload.progress;
      if (typeof rawPercent === 'number' && Number.isFinite(rawPercent)) {
        const clamped = Math.max(0, Math.min(100, Math.round(rawPercent)));
        return [{ text: `Upscaling image (${clamped}%)…` }];
      }
    }
  }

  return getToolStatus(call, 'present').parts;
}
