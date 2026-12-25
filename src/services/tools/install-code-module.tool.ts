import { ollamaService } from '../ollama.service';
import { ToolDefinition, ToolExecutionContext } from './tool.interface';

interface ModuleInstallResult {
  language: string;
  package: string;
  stdout: string;
  stderr: string;
  exit_code: number | null;
  success: boolean;
  error: string | null;
}

const isModuleInstallResult = (value: unknown): value is ModuleInstallResult => {
  if (!value || typeof value !== 'object') return false;
  const result = value as Record<string, unknown>;
  return (
    typeof result.language === 'string' &&
    typeof result.package === 'string' &&
    typeof result.stdout === 'string' &&
    typeof result.stderr === 'string' &&
    (typeof result.exit_code === 'number' || result.exit_code === null) &&
    typeof result.success === 'boolean' &&
    (typeof result.error === 'string' || result.error === null)
  );
};

export const installCodeModuleTool: ToolDefinition = {
  name: 'install_code_module',
  description:
    'Install a Python or JavaScript package for use in later execute_code calls. Python packages must have a published wheel; JavaScript lifecycle scripts are disabled. Installs are persistent and use the configured package registry.',
  parameters: {
    type: 'object',
    properties: {
      language: {
        type: 'string',
        description: 'Package ecosystem. Must be exactly "python" or "javascript".',
        enum: ['python', 'javascript'],
      },
      package: {
        type: 'string',
        description: 'Package name, optionally pinned to a version (for example pytest or lodash@4.17.21).',
      },
    },
    required: ['language', 'package'],
  },
  execute: async (args, context?: ToolExecutionContext): Promise<ModuleInstallResult> => {
    if (context?.approved !== true) {
      throw new Error('Package installation requires explicit user approval.');
    }

    const response = await fetch(`${ollamaService.proxyUrl}/tools/install_code_module`, {
      method: 'POST',
      signal: context?.signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...args, approved: true }),
    });

    const result: unknown = await response.json();
    if (!response.ok) {
      const error = result && typeof result === 'object' && 'error' in result && typeof result.error === 'string' ? result.error : null;
      throw new Error(error || `Package installation failed: ${response.statusText}`);
    }

    if (!isModuleInstallResult(result)) throw new Error('Package installation returned an invalid response.');
    return result;
  },
};
