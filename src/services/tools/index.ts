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
import { updateMemoryTool } from './update-memory.tool';
import { deleteMemoryTool } from './delete-memory.tool';
import { searchMemoriesTool } from './search-memories.tool';
import { getAllMemoriesTool } from './get-all-memories.tool';
import { convertTimestampTool } from './convert-timestamp.tool';
import { searchNearbyPlacesTool, searchPlaceByQueryTool } from './search-places.tool';
import { executeCodeTool } from './execute-code.tool';
import { installCodeModuleTool } from './install-code-module.tool';
import { settingsState } from '../settings.service';
import { secretsService } from '../secrets.service';
import { generateImageTool } from './generate-image.tool';
import { upscaleImageTool } from './upscale-image.tool';
import { getSystemInfoTool } from './system-info.tool';
import { fetchWebPageTool } from './fetch-web-page.tool';
import { askUserTool } from './ask-user.tool';
import { renderDiagramTool } from './render-diagram.tool';
import { renderChartTool } from './render-chart.tool';
import { plotMathTool } from './plot-math.tool';
import { renderWidgetTool } from './render-widget.tool';
import { renderDiffTool } from './render-diff.tool';
import { compressImageTool } from './compress-image.tool';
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
  updateMemoryTool,
  deleteMemoryTool,
  searchMemoriesTool,
  getAllMemoriesTool,
  generateImageTool,
  upscaleImageTool,
  compressImageTool,
  getSystemInfoTool,
  fetchWebPageTool,
  renderDiagramTool,
  renderChartTool,
  plotMathTool,
  renderWidgetTool,
  renderDiffTool,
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

const getExecuteCodeDescription = (): string => {
  if (settingsState.codeExecutionSandboxMode === 'wasm') {
    return 'Run a short Python or JavaScript code snippet inside an isolated browser WebAssembly sandbox (Pyodide for Python, Web Worker for JavaScript) with no host filesystem or network access. Use this to calculate, test, verify, debug code, or analyze attached files (pass files: ["file_1", ...] to mount read-only copies under ./inputs/<filename>). Set language exactly to "python" or "javascript". For Python, standard library plus prebuilt Pyodide scientific packages (numpy, pandas, scipy, matplotlib, sympy, etc.) are loaded automatically on import; subprocess, pip, and network libraries (such as requests) are unavailable. If the user denies an execution request, do not silently retry execute_code; ask how they want to proceed.';
  }
  const packageGuidance = settingsState.allowPackageInstall
    ? 'Use install_code_module first when a third-party package is missing; never run pip, uv, or npm inside execute_code.'
    : 'Package installation is disabled; use only the standard library or already-installed playground packages. Never attempt to run pip, uv, or npm inside execute_code.';
  return `Run a short Python or JavaScript code snippet and inspect its stdout, stderr, exit code, and errors. Use this to calculate, test, verify, debug code, or analyze attached files with custom scripts (pass files: ["file_1", ...] to mount read-only copies under ./inputs/<filename>). Set language exactly to "python" or "javascript". ${packageGuidance} Each run starts in a fresh temporary working directory. If the user denies an execution request, do not silently retry execute_code; ask how they want to proceed.`;
};

const toOllamaToolSchema = (tool: ToolDefinition) => ({
  type: 'function',
  function: {
    name: tool.name,
    description: tool.name === 'execute_code' ? getExecuteCodeDescription() : tool.description,
    parameters: tool.parameters,
  },
});

export const CLOUD_LOCAL_RESTRICTED_TOOLS = new Set([
  'add_memory',
  'update_memory',
  'delete_memory',
  'search_memories',
  'get_all_memories',
  'get_system_info',
  'inspect_file',
  'read_document',
  'search_document',
  'query_tabular_data',
  'transcribe_media',
  'extract_video_frames',
  'extract_image_text',
]);

export const getOllamaToolsSchema = (options?: { isCloudModel?: boolean }) =>
  AVAILABLE_TOOLS.filter(tool => {
    if (options?.isCloudModel && settingsState.blockLocalToolsOnCloud && CLOUD_LOCAL_RESTRICTED_TOOLS.has(tool.name)) {
      return false;
    }
    if (tool.name === 'add_memory' || tool.name === 'update_memory' || tool.name === 'delete_memory') {
      return settingsState.saveMemories;
    }
    if (tool.name === 'search_memories' || tool.name === 'get_all_memories') return settingsState.readMemories;
    if (tool.name === 'generate_image') return settingsState.imageGenEnabled;
    if (tool.name === 'upscale_image') return settingsState.upscalerEnabled;
    if (tool.name === 'reverse_image_search') {
      return settingsState.serpapiEnabled && (Boolean(settingsState.serpapiApiKey?.trim()) || secretsService.isConfigured('serpapi_api_key'));
    }
    if (tool.name === 'get_user_latitude_and_longitude') return settingsState.geolocationEnabled;
    if (tool.name === 'render_widget') return settingsState.interactiveWidgetsEnabled;
    if (tool.name === 'generate_pdf') return settingsState.pdfGenerationEnabled;
    if (tool.name === 'execute_code') return settingsState.codeExecutionEnabled;
    if (tool.name === 'install_code_module') {
      return (
        settingsState.codeExecutionEnabled &&
        settingsState.allowPackageInstall &&
        settingsState.codeExecutionSandboxMode !== 'wasm'
      );
    }
    return true;
  }).map(toOllamaToolSchema);
