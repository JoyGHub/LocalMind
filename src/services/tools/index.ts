import { ToolDefinition } from './tool.interface';
import { expandToolsTool, registerExpandToolsProvider } from './expand-tools.tool';
import { isToolAlwaysLoaded, resolveToolMetadata, TOOL_CATEGORY_ORDER } from './tool-metadata';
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
import { renderMapTool } from './render-map.tool';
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
import { inspect3dModelTool } from './inspect-3d-model.tool';
import { imageToStlTool } from './image-to-stl.tool';
import { search3dModelsTool } from './search-3d-models.tool';
import { slice3dModelTool } from './slice-3d-model.tool';
import { inspect3mfTool } from './inspect-3mf.tool';
import { patch3mfSettingsTool } from './patch-3mf-settings.tool';

export const AVAILABLE_TOOLS: ToolDefinition[] = [
  expandToolsTool,
  askUserTool,
  getUserLatitudeAndLongitude,
  getWorldTimeTool,
  searchWebTool,
  searchNearbyPlacesTool,
  searchPlaceByQueryTool,
  renderMapTool,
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
  inspect3dModelTool,
  imageToStlTool,
  search3dModelsTool,
  slice3dModelTool,
  inspect3mfTool,
  patch3mfSettingsTool,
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

export type OllamaToolSchema = ReturnType<typeof toOllamaToolSchema>;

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

export const isToolEnabled = (tool: ToolDefinition, options?: { isCloudModel?: boolean }): boolean => {
  if (tool.name === expandToolsTool.name) {
    return false;
  }
  if (options?.isCloudModel && settingsState.blockLocalToolsOnCloud && CLOUD_LOCAL_RESTRICTED_TOOLS.has(tool.name)) {
    return false;
  }
  if (tool.name === 'add_memory' || tool.name === 'update_memory' || tool.name === 'delete_memory') {
    return settingsState.saveMemories;
  }
  if (tool.name === 'search_memories' || tool.name === 'get_all_memories') return settingsState.readMemories;
  if (tool.name === 'generate_image') return settingsState.imageGenEnabled;
  if (tool.name === 'upscale_image') return settingsState.upscalerEnabled;
  if (
    tool.name === 'inspect_3d_model' ||
    tool.name === 'image_to_stl' ||
    tool.name === 'search_3d_models' ||
    tool.name === 'slice_3d_model' ||
    tool.name === 'inspect_3mf' ||
    tool.name === 'patch_3mf_settings'
  ) {
    return settingsState.printingEnabled;
  }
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
};

/**
 * Returns all currently enabled real tools (excluding the `expand_tools` meta-tool),
 * respecting user settings and cloud privacy restrictions.
 */
export const getEnabledTools = (options?: { isCloudModel?: boolean }): ToolDefinition[] =>
  AVAILABLE_TOOLS.filter(tool => isToolEnabled(tool, options));

registerExpandToolsProvider(getEnabledTools);

/**
 * Returns full Ollama JSON schemas for all currently enabled real tools.
 */
export const getOllamaToolsSchema = (options?: { isCloudModel?: boolean }): OllamaToolSchema[] =>
  getEnabledTools(options).map(toOllamaToolSchema);

/**
 * Returns the active subset of Ollama JSON schemas for an outgoing request:
 * - `expand_tools` meta-tool (when deferred tools exist and `includeExpandTools !== false`)
 * - Core (`alwaysLoaded`) enabled tools
 * - Any deferred enabled tools previously expanded via `expand_tools`, in append-only order
 *   for KV-cache prefix stability.
 */
export const getActiveOllamaToolsSchema = (options?: {
  isCloudModel?: boolean;
  expandedToolNames?: Iterable<string>;
  includeExpandTools?: boolean;
}): OllamaToolSchema[] => {
  const enabledTools = getEnabledTools(options);
  const alwaysLoadedTools: ToolDefinition[] = [];
  const deferredTools: ToolDefinition[] = [];
  const enabledByName = new Map<string, ToolDefinition>();

  for (const tool of enabledTools) {
    enabledByName.set(tool.name, tool);
    if (isToolAlwaysLoaded(tool)) {
      alwaysLoadedTools.push(tool);
    } else {
      deferredTools.push(tool);
    }
  }

  const activeTools: ToolDefinition[] = [];
  const addedNames = new Set<string>();

  if (deferredTools.length > 0 && options?.includeExpandTools !== false) {
    activeTools.push(expandToolsTool);
    addedNames.add(expandToolsTool.name);
  }

  for (const tool of alwaysLoadedTools) {
    if (!addedNames.has(tool.name)) {
      activeTools.push(tool);
      addedNames.add(tool.name);
    }
  }

  if (options?.expandedToolNames) {
    for (const rawName of options.expandedToolNames) {
      if (!rawName || addedNames.has(rawName)) continue;
      const tool = enabledByName.get(rawName);
      if (tool) {
        activeTools.push(tool);
        addedNames.add(tool.name);
      }
    }
  }

  return activeTools.map(toOllamaToolSchema);
};

/**
 * Builds a compact, deterministic system-prompt index of all enabled deferred tools
 * (names + crisp one-line summaries grouped by category, with zero JSON schemas).
 * Kept immutable across expansion rounds to preserve KV-cache prefix stability.
 */
export const buildDeferredToolsCatalog = (options?: { isCloudModel?: boolean }): string => {
  const deferredTools = getEnabledTools(options).filter(tool => !isToolAlwaysLoaded(tool));
  if (deferredTools.length === 0) return '';

  const byCategory = new Map<string, Array<{ name: string; summary: string }>>();
  for (const tool of deferredTools) {
    const meta = resolveToolMetadata(tool);
    const list = byCategory.get(meta.category) ?? [];
    list.push({ name: tool.name, summary: meta.shortDescription });
    byCategory.set(meta.category, list);
  }

  const orderedCategories = [
    ...TOOL_CATEGORY_ORDER.filter(cat => byCategory.has(cat)),
    ...Array.from(byCategory.keys())
      .filter(cat => !TOOL_CATEGORY_ORDER.includes(cat as any))
      .sort(),
  ];

  const catalogLines: string[] = [
    'On-demand tools: Additional tools are listed below without their full parameter schemas to save context. When a task needs any listed tool that is not already loaded, call `expand_tools` first with exact tool names in `tools` (preferred) or a category in `categories`, then call the loaded tool on the next step. Never guess parameters for an unloaded tool, and never claim a capability listed below is unavailable without checking this list and expanding it first. For simple greetings or questions needing no tools, reply directly without calling `expand_tools`.',
    'Available deferred tools (by category):',
  ];

  for (const category of orderedCategories) {
    const items = byCategory.get(category)!;
    catalogLines.push(`[${category}]`);
    for (const item of items) {
      catalogLines.push(`- ${item.name}: ${item.summary}`);
    }
  }

  return catalogLines.join('\n');
};

export { expandToolsTool } from './expand-tools.tool';
export { isToolAlwaysLoaded, resolveToolMetadata, TOOL_CATALOG_METADATA, TOOL_CATEGORY_ORDER } from './tool-metadata';
