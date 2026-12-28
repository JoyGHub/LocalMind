import type { ToolCategory, ToolDefinition } from './tool.interface';

export interface ToolCatalogMetadata {
  category: ToolCategory;
  shortDescription: string;
  alwaysLoaded?: boolean;
}

/**
 * Stable category ordering used when rendering the compact deferred tool catalog
 * so the system prompt prefix stays deterministic for KV caching.
 */
export const TOOL_CATEGORY_ORDER: readonly ToolCategory[] = [
  'web',
  'files',
  'code',
  'visuals',
  'images',
  'printing',
  'memory',
  'places',
  'utilities',
  'interaction',
  'system',
];

/**
 * Two-tier tool classification and compact catalog metadata.
 *
 * Tools marked `alwaysLoaded: true` have their full JSON schemas included in the
 * initial top-level `tools` array on every request. All other enabled tools appear
 * only as one-line entries in the compact deferred catalog until expanded via
 * `expand_tools`.
 */
export const TOOL_CATALOG_METADATA: Record<string, ToolCatalogMetadata> = {
  // Meta
  expand_tools: {
    category: 'meta',
    shortDescription: 'Load full schemas for deferred tools or categories on demand',
    alwaysLoaded: true,
  },

  // Web & live lookups
  search_web: {
    category: 'web',
    shortDescription: 'Search the web for current information, news, or references',
    alwaysLoaded: true,
  },
  fetch_web_page: {
    category: 'web',
    shortDescription: 'Fetch and extract readable Markdown/text content from a web URL',
  },
  get_wikipedia_summary: {
    category: 'web',
    shortDescription: 'Look up a Wikipedia article summary for factual topics',
  },
  get_weather: {
    category: 'web',
    shortDescription: 'Get current weather conditions for a location',
  },
  get_country_info: {
    category: 'web',
    shortDescription: 'Get country facts (capital, population, languages, borders, currency)',
  },
  get_crypto_price: {
    category: 'web',
    shortDescription: 'Get the real-time USD price of a cryptocurrency',
  },

  // Files, documents, tabular data & media
  inspect_file: {
    category: 'files',
    shortDescription: 'Inspect metadata, outline, schema, or sample of an attached file/image',
  },
  read_document: {
    category: 'files',
    shortDescription: 'Read paginated text and tables from attached PDF, DOCX, PPTX, EPUB, or text files',
  },
  search_document: {
    category: 'files',
    shortDescription: 'Search text or regex across attached files or active project sources',
  },
  query_tabular_data: {
    category: 'files',
    shortDescription: 'Run SQL queries on attached CSV, Excel, ODS, Parquet, JSON, or SQLite files',
  },
  transcribe_media: {
    category: 'files',
    shortDescription: 'Transcribe speech with timestamps from an attached audio or video file',
  },
  extract_video_frames: {
    category: 'files',
    shortDescription: 'Extract image frames from an attached video or animated GIF',
  },

  // Code execution
  execute_code: {
    category: 'code',
    shortDescription: 'Run Python or JavaScript code in a sandbox (requires user approval)',
  },
  install_code_module: {
    category: 'code',
    shortDescription: 'Install a Python or JavaScript package for code execution (requires approval)',
  },

  // Visuals & documents
  render_diagram: {
    category: 'visuals',
    shortDescription: 'Render an inline Mermaid diagram card',
  },
  render_chart: {
    category: 'visuals',
    shortDescription: 'Render an interactive statistical or business chart card inline',
  },
  plot_math: {
    category: 'visuals',
    shortDescription: 'Plot interactive 2D/3D math functions with symbolic analysis',
  },
  render_widget: {
    category: 'visuals',
    shortDescription: 'Render a custom interactive offline HTML/CSS/JS widget inline',
  },
  render_diff: {
    category: 'visuals',
    shortDescription: 'Render a side-by-side or unified visual code diff card',
  },
  generate_pdf: {
    category: 'visuals',
    shortDescription: 'Generate a downloadable native vector PDF from Markdown or HTML/CSS',
  },

  // Images
  generate_image: {
    category: 'images',
    shortDescription: 'Generate or edit an image locally with stable-diffusion.cpp',
  },
  upscale_image: {
    category: 'images',
    shortDescription: 'Upscale and enhance an uploaded or generated image locally',
  },
  compress_image: {
    category: 'images',
    shortDescription: 'Compress, resize, or convert a local image (WebP, JPEG, PNG)',
  },
  extract_image_text: {
    category: 'images',
    shortDescription: 'Extract readable text (OCR) from an image locally',
  },
  reverse_image_search: {
    category: 'images',
    shortDescription: 'Identify an image via Google Lens reverse search (requires approval)',
  },

  // 3D Printing
  inspect_3d_model: {
    category: 'printing',
    shortDescription: 'Inspect an attached .stl, .3mf, .obj, or .glb file for printability and preview it',
  },
  image_to_stl: {
    category: 'printing',
    shortDescription: 'Convert a conversation image into a printable STL relief, lithophane, coaster, or keychain',
  },
  search_3d_models: {
    category: 'printing',
    shortDescription: 'Search Printables, Thingiverse, and 3D model sites for printable designs',
    alwaysLoaded: true,
  },
  slice_3d_model: {
    category: 'printing',
    shortDescription: 'Slice a 3D model via local slicer CLI (or approximate estimate) for time and filament',
  },
  inspect_3mf: {
    category: 'printing',
    shortDescription: 'Inspect embedded slicer settings in a .3mf archive and diagnose print issues',
  },
  patch_3mf_settings: {
    category: 'printing',
    shortDescription: 'Safely patch allowlisted .3mf slicer settings into a new _fixed.3mf copy',
  },

  // Memory
  search_memories: {
    category: 'memory',
    shortDescription: 'Search saved user memories for a specific fact',
  },
  get_all_memories: {
    category: 'memory',
    shortDescription: 'Return all saved user memories once for a complete overview',
  },
  add_memory: {
    category: 'memory',
    shortDescription: 'Save a useful, stable user fact or preference to memory',
  },
  update_memory: {
    category: 'memory',
    shortDescription: 'Update an existing saved memory by its ID',
  },
  delete_memory: {
    category: 'memory',
    shortDescription: 'Permanently delete a saved memory by its ID (requires approval)',
  },

  // Places & location
  get_user_latitude_and_longitude: {
    category: 'places',
    shortDescription: "Get the user's approximate latitude and longitude",
  },
  search_nearby_places: {
    category: 'places',
    shortDescription: 'Find nearby OpenStreetMap places around coordinates (data only)',
  },
  search_place_by_query: {
    category: 'places',
    shortDescription: 'Search OpenStreetMap places by name or address (data only)',
  },
  render_map: {
    category: 'places',
    shortDescription: 'Render a curated interactive map card with pinned locations',
  },

  // Math, units & time utilities
  calculator: {
    category: 'utilities',
    shortDescription: 'Evaluate numeric math expressions with mathjs',
  },
  convert_units: {
    category: 'utilities',
    shortDescription: 'Convert measurements between SI, Imperial, and physics units',
  },
  convert_timestamp_to_date: {
    category: 'utilities',
    shortDescription: 'Convert a Unix millisecond timestamp to a calendar date and time',
  },
  get_world_time: {
    category: 'utilities',
    shortDescription: 'Get the current local time, date, and timezone details',
  },

  // Interaction
  ask_user: {
    category: 'interaction',
    shortDescription: 'Ask one focused clarifying question with clickable options when details are missing',
  },

  // System
  get_system_info: {
    category: 'system',
    shortDescription: 'Inspect local CPU, GPU/VRAM, RAM, storage, OS, and installed runtimes',
  },
};

export function resolveToolMetadata(tool: ToolDefinition): ToolCatalogMetadata {
  const registered = TOOL_CATALOG_METADATA[tool.name];
  const fallbackSummary = (tool.description || '')
    .split(/(?<=[.!?])\s+/)[0]
    ?.trim()
    .slice(0, 120);

  return {
    category: tool.category ?? registered?.category ?? 'utilities',
    shortDescription: tool.shortDescription ?? registered?.shortDescription ?? fallbackSummary ?? tool.name,
    alwaysLoaded: tool.alwaysLoaded ?? registered?.alwaysLoaded ?? false,
  };
}

export function isToolAlwaysLoaded(tool: ToolDefinition): boolean {
  return Boolean(resolveToolMetadata(tool).alwaysLoaded);
}
