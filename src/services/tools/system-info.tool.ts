import { ollamaService } from '../ollama.service';
import { ToolDefinition, ToolExecutionContext } from './tool.interface';

export interface CpuInfo {
  model: string | null;
  architecture: string | null;
  physical_cores: number | null;
  logical_cores: number | null;
  max_clock_mhz: number | null;
  current_load_percent: number | null;
}

export interface GpuInfo {
  name: string;
  vendor: string | null;
  vram_total_mb: number | null;
  vram_free_mb: number | null;
  driver_version: string | null;
  cuda_version: string | null;
}

export interface MemoryInfo {
  ram_total_mb: number | null;
  ram_available_mb: number | null;
  ram_used_percent: number | null;
  swap_total_mb: number | null;
  swap_free_mb: number | null;
}

export interface StorageInfo {
  mount: string;
  filesystem: string | null;
  total_gb: number | null;
  free_gb: number | null;
}

export interface DisplayInfo {
  name: string | null;
  resolution: string | null;
  refresh_rate_hz: number | null;
  hdr_supported: boolean | null;
}

export interface GraphicsApisInfo {
  directx_version: string | null;
  directx_feature_level: string | null;
  vulkan_version: string | null;
  opengl_version: string | null;
  metal_support: string | null;
}

export interface SoftwareEnvironmentInfo {
  os_name: string;
  os_version: string;
  os_build: string | null;
  hostname: string | null;
  uptime_seconds: number | null;
  runtimes: Record<string, string | null>; // e.g. python, node, npm, git, ollama, ffmpeg, docker, rustc, dotnet
  gpu_sdks: Record<string, string | null>; // e.g. cuda, rocm, vulkan_sdk
  installed_packages_count: number | null;
}

export interface SystemInfoData {
  collected_at: string;
  cpu: CpuInfo;
  gpus: GpuInfo[];
  memory: MemoryInfo;
  storage: StorageInfo[];
  displays: DisplayInfo[];
  graphics_apis: GraphicsApisInfo;
  software: SoftwareEnvironmentInfo;
}

export interface SystemInfoResult {
  categories: string[];
  info: SystemInfoData | null;
  summary_text: string;
  success: boolean;
  error: string | null;
  duration_ms: number;
  running?: boolean;
}

const ALL_CATEGORIES = ['cpu', 'gpu', 'memory', 'storage', 'display', 'graphics_apis', 'software'] as const;

const createInitialResult = (categories: string[]): SystemInfoResult => ({
  categories,
  info: null,
  summary_text: '',
  success: false,
  error: null,
  duration_ms: 0,
  running: true,
});

const parseStreamEvent = (line: string, state: SystemInfoResult, onProgress?: (res: SystemInfoResult) => void): SystemInfoResult | undefined => {
  if (!line.startsWith('data:')) return undefined;
  const event = JSON.parse(line.slice(5).trimStart());

  if (event.type === 'started') {
    onProgress?.({ ...state });
    return undefined;
  }

  if (event.type === 'output' && typeof event.text === 'string') {
    state.summary_text += event.text;
    onProgress?.({ ...state });
    return undefined;
  }

  if (event.type === 'complete' && event.result && typeof event.result === 'object') {
    const completed: SystemInfoResult = { ...event.result, running: false };
    onProgress?.(completed);
    return completed;
  }

  throw new Error('System info stream returned an invalid event.');
};

const getSystemInfo = async (args: Record<string, unknown>, context?: ToolExecutionContext): Promise<SystemInfoResult> => {
  const requestedCategories = Array.isArray(args.categories) ? args.categories.map(String).filter(c => (ALL_CATEGORIES as readonly string[]).includes(c)) : [...ALL_CATEGORIES];
  const categories = requestedCategories.length > 0 ? requestedCategories : [...ALL_CATEGORIES];

  const response = await fetch(`${ollamaService.proxyUrl}/tools/get_system_info`, {
    method: 'POST',
    signal: context?.signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      categories,
      include_software_versions: args.include_software_versions !== false,
    }),
  });

  if (!response.ok) {
    const errBody = await response.json().catch(() => ({}));
    throw new Error(errBody.error || `System info lookup failed: ${response.statusText}`);
  }

  if (!response.body) {
    throw new Error('System info response did not include a stream.');
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const output = createInitialResult(categories);
  let finalResult: SystemInfoResult | undefined;
  let buffer = '';

  try {
    while (true) {
      const { done, value } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';

      for (const line of lines) {
        const completed = parseStreamEvent(line, output, context?.onProgress);
        if (completed) finalResult = completed;
      }

      if (done) {
        if (buffer) {
          const completed = parseStreamEvent(buffer, output, context?.onProgress);
          if (completed) finalResult = completed;
        }
        break;
      }
    }
  } finally {
    reader.releaseLock();
  }

  if (!finalResult) {
    throw new Error('System info stream ended without a final result.');
  }

  return finalResult;
};

export const getSystemInfoTool: ToolDefinition = {
  name: 'get_system_info',
  description:
    'Inspect the user’s hardware and software environment in a single structured package—including CPU, GPU(s) and VRAM, RAM/storage, displays, DirectX/Vulkan/OpenGL/Metal support, OS version, and installed CLI runtimes/SDKs (Python, Node, Git, Ollama, CUDA, etc.). Use this whenever troubleshooting compatibility, performance, VRAM/model fit, drivers, or installed tools.',
  parameters: {
    type: 'object',
    properties: {
      categories: {
        type: 'array',
        description: 'Optional list of info sections to collect. Defaults to all sections if omitted.',
        items: {
          type: 'string',
          enum: ['cpu', 'gpu', 'memory', 'storage', 'display', 'graphics_apis', 'software'],
        },
      },
      include_software_versions: {
        type: 'boolean',
        description: 'Whether to check installed runtimes, compilers, and SDK versions (defaults to true).',
      },
    },
    required: [],
  },
  execute: async (args, context) => getSystemInfo(args, context),
};
