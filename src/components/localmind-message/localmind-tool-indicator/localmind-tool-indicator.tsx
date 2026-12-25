import { Component, h, Prop } from '@stencil/core';
import { ToolCall } from '../../../types/interfaces';

type ToolStatusPart = { text: string; emphasis?: boolean };
type ToolStatus = { icon: string; parts: ToolStatusPart[] };

function getToolStatus(call: ToolCall): ToolStatus {
  const args = call.function.arguments;
  const getText = (key: string) => {
    const value = args[key];
    return typeof value === 'string' && value.trim() ? value.trim() : undefined;
  };
  const withDetail = (icon: string, prefix: string, detail: string | undefined, fallback: string) => ({
    icon,
    parts: [{ text: prefix }, { text: detail || fallback, emphasis: Boolean(detail) }, { text: '...' }],
  });

  switch (call.function.name) {
    case 'search_web':
      return withDetail('search', 'Searching for ', getText('query'), 'information');
    case 'fetch_web_page':
      return withDetail('globe', 'Reading ', getText('url'), 'the requested web page');
    case 'inspect_file':
      return withDetail('file-earmark-search', 'Inspecting ', getText('file_id'), 'the attached file');
    case 'read_document':
      return withDetail('file-earmark-text', 'Reading ', getText('file_id'), 'the attached document');
    case 'search_document':
      return withDetail('search', 'Searching files for ', getText('query'), 'matches');
    case 'query_tabular_data':
      return withDetail('table', 'Querying ', getText('file_id'), 'the attached dataset');
    case 'transcribe_media':
      return withDetail('mic', 'Transcribing ', getText('file_id'), 'the attached media');
    case 'extract_video_frames':
      return withDetail('film', 'Extracting frames from ', getText('file_id'), 'the attached video');
    case 'search_place_by_query':
      return withDetail('geo-alt', 'Finding places matching ', getText('query'), 'your search');
    case 'search_nearby_places':
      return withDetail('geo-alt', 'Finding nearby ', getText('category'), 'places');
    case 'get_weather':
      return withDetail('cloud-sun', 'Getting weather for ', getText('location'), 'your location');
    case 'get_country_info':
      return withDetail('globe', 'Getting info on ', getText('country_name'), 'the requested country');
    case 'get_wikipedia_summary':
      return withDetail('book', 'Looking up ', getText('topic'), 'that topic');
    case 'get_world_time':
      return withDetail('clock', 'Checking the time in ', getText('timezone'), 'the requested location');
    case 'get_crypto_price':
      return withDetail('currency-bitcoin', 'Checking the price of ', getText('coin_id'), 'that cryptocurrency');
    case 'search_memories':
      return withDetail('journal-text', 'Searching your memories for ', getText('query'), 'relevant details');
    case 'generate_pdf_report':
      return withDetail('file-earmark-pdf', 'Generating a PDF about ', getText('title'), 'your topic');
    case 'generate_image': {
      const inputImage = getText('input_image');
      if (inputImage) {
        return withDetail('image', `Editing ${inputImage}: `, getText('prompt'), 'your image');
      }
      return withDetail('image', 'Generating an image of ', getText('prompt'), 'your description');
    }
    case 'upscale_image': {
      const rawScale = args?.scale;
      const scaleLabel =
        typeof rawScale === 'number' && Number.isFinite(rawScale)
          ? `${rawScale}x`
          : typeof rawScale === 'string' && rawScale.trim()
            ? `${rawScale.trim().replace(/x$/i, '')}x`
            : undefined;
      return withDetail('arrows-angle-expand', 'Upscaling image ', scaleLabel, 'locally');
    }
    case 'calculator':
      return { icon: 'calculator', parts: [{ text: 'Calculating...' }] };
    case 'convert_units': {
      const from = getText('from_unit');
      const to = getText('to_unit');
      return {
        icon: 'arrow-left-right',
        parts: [
          { text: 'Converting from ' },
          { text: from || 'one unit', emphasis: Boolean(from) },
          { text: ' to ' },
          { text: to || 'another unit', emphasis: Boolean(to) },
          { text: '...' },
        ],
      };
    }
    case 'convert_timestamp_to_date':
      return { icon: 'calendar3', parts: [{ text: 'Converting timestamp...' }] };
    case 'get_user_latitude_and_longitude':
      return { icon: 'geo-alt', parts: [{ text: 'Getting your location...' }] };
    case 'get_all_memories':
      return { icon: 'journal-text', parts: [{ text: 'Retrieving your saved memories...' }] };
    case 'add_memory':
      return { icon: 'bookmark-plus', parts: [{ text: 'Saving a memory...' }] };
    default:
      return {
        icon: 'gear',
        parts: [{ text: `Running ${call.function.name.replace(/_/g, ' ')}...` }],
      };
  }
}

@Component({
  tag: 'localmind-tool-indicator',
  styleUrl: 'localmind-tool-indicator.css',
  shadow: true,
})
export class LocalMindToolIndicator {
  @Prop() call!: ToolCall;

  render() {
    if (!this.call) return null;
    const status = getToolStatus(this.call);

    return (
      <div class="tool-indicator">
        <sl-icon name={status.icon} aria-hidden="true"></sl-icon>
        <span>{status.parts.map(part => (part.emphasis ? <strong>{part.text}</strong> : part.text))}</span>
      </div>
    );
  }
}
