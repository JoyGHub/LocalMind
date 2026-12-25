import { ToolDefinition } from './tool.interface';
import { getWeatherTool } from './get-weather.tool';
import { getWikipediaSummaryTool } from './get-wikipedia.tool';
import { getCountryInfoTool } from './get-country-info.tool';
import { getCryptoPriceTool } from './get-crypto-price.tool';
import { getWorldTimeTool } from './get-world-time.tool';
import { searchWebTool } from './search-web.tool';
import { getUserLatitudeAndLongitude } from './get-user-location.tool';
import { calculatorTool } from './calculator.tool';
import { convertUnitsTool } from './convert-units.tool';
import { generatePdfTool } from './generate-pdf.tool';
import { addMemoryTool } from './add-memory.tool';
import { searchMemoriesTool } from './search-memories.tool';
import { getAllMemoriesTool } from './get-all-memories.tool';
import { convertTimestampTool } from './convert-timestamp.tool';
import { searchNearbyPlacesTool, searchPlaceByQueryTool } from './search-places.tool';
import { executeCodeTool } from './execute-code.tool';
import { installCodeModuleTool } from './install-code-module.tool';
import { settingsState } from '../settings.service';
import { generateImageTool } from './generate-image.tool';
import { upscaleImageTool } from './upscale-image.tool';
import { getSystemInfoTool } from './system-info.tool';
import { fetchWebPageTool } from './fetch-web-page.tool';
import { askUserTool } from './ask-user.tool';
import { renderDiagramTool } from './render-diagram.tool';
import { extractImageTextTool } from './extract-image-text.tool';
import { extractVideoFramesTool } from './extract-video-frames.tool';
import { inspectFileTool } from './inspect-file.tool';
import { queryTabularDataTool } from './query-tabular-data.tool';
import { readDocumentTool } from './read-document.tool';
import { reverseImageSearchTool } from './reverse-image-search.tool';
import { searchDocumentTool } from './search-document.tool';
import { transcribeMediaTool } from './transcribe-media.tool';

export const AVAILABLE_TOOLS: ToolDefinition[] = [
  askUserTool,
  getUserLatitudeAndLongitude,
  getWorldTimeTool,
  searchWebTool,
  searchNearbyPlacesTool,
  searchPlaceByQueryTool,
  executeCodeTool,
  installCodeModuleTool,
  getWikipediaSummaryTool,
  getWeatherTool,
  getCountryInfoTool,
  getCryptoPriceTool,
  calculatorTool,
  convertUnitsTool,
  convertTimestampTool,
  generatePdfTool,
  addMemoryTool,
  searchMemoriesTool,
  getAllMemoriesTool,
  generateImageTool,
  upscaleImageTool,
  getSystemInfoTool,
  fetchWebPageTool,
  renderDiagramTool,
  extractImageTextTool,
  inspectFileTool,
  readDocumentTool,
  searchDocumentTool,
  queryTabularDataTool,
  transcribeMediaTool,
  extractVideoFramesTool,
  reverseImageSearchTool,
  // Planned / suggested tools:
  // searchConversationsTool, // Search past conversations & messages in IndexedDB
  // readLocalFileTool,       // Read files from a user-allowed local directory via backend
];

export const toolRegistry = new Map<string, ToolDefinition>(AVAILABLE_TOOLS.map(tool => [tool.name, tool]));

const toOllamaToolSchema = (tool: ToolDefinition) => ({
  type: 'function',
  function: {
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters,
  },
});

export const getOllamaToolsSchema = () =>
  AVAILABLE_TOOLS.filter(tool => {
    if (tool.name === 'add_memory') return settingsState.saveMemories;
    if (tool.name === 'search_memories' || tool.name === 'get_all_memories') return settingsState.readMemories;
    if (tool.name === 'generate_image') return settingsState.imageGenEnabled;
    if (tool.name === 'upscale_image') return settingsState.upscalerEnabled;
    if (tool.name === 'reverse_image_search') return settingsState.serpapiEnabled && Boolean(settingsState.serpapiApiKey?.trim());
    if (tool.name === 'get_user_latitude_and_longitude') return settingsState.geolocationEnabled;
    return true;
  }).map(toOllamaToolSchema);
