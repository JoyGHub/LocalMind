import { newSpecPage } from '@stencil/core/testing';
import { describe, expect, it } from '@jest/globals';
import { LocalMindSystemInfo } from './localmind-system-info';
import type { Message } from '../../../types/interfaces';

function makeToolMessage(payload: Record<string, unknown>): Message {
  return {
    id: 'sys-msg-1',
    role: 'tool',
    name: 'get_system_info',
    content: JSON.stringify(payload),
    timestamp: Date.now(),
  };
}

describe('localmind-system-info', () => {
  it('renders structured system info sections', async () => {
    const message = makeToolMessage({
      categories: ['cpu', 'gpu', 'memory', 'software'],
      success: true,
      error: null,
      duration_ms: 120,
      summary_text: 'fallback summary',
      info: {
        collected_at: '2026-12-28T00:00:00Z',
        cpu: {
          model: 'AMD Ryzen 9 7950X',
          architecture: 'x86_64',
          physical_cores: 16,
          logical_cores: 32,
          max_clock_mhz: 5700,
          current_load_percent: 12,
        },
        gpus: [
          {
            name: 'NVIDIA GeForce RTX 4090',
            vendor: 'NVIDIA',
            vram_total_mb: 24576,
            vram_free_mb: 20480,
            driver_version: '566.14',
            cuda_version: '12.7',
          },
        ],
        memory: {
          ram_total_mb: 65536,
          ram_available_mb: 49152,
          ram_used_percent: 25,
          swap_total_mb: null,
          swap_free_mb: null,
        },
        storage: [],
        displays: [],
        graphics_apis: {
          directx_version: null,
          directx_feature_level: null,
          vulkan_version: null,
          opengl_version: null,
          metal_support: null,
        },
        software: {
          os_name: 'Windows',
          os_version: '11',
          os_build: '26100',
          hostname: 'WORKSTATION',
          uptime_seconds: 3720,
          runtimes: { node: '22.0.0', python: '3.14.0' },
          gpu_sdks: {},
          installed_packages_count: null,
        },
      },
    });

    const page = await newSpecPage({
      components: [LocalMindSystemInfo],
      html: '<localmind-system-info></localmind-system-info>',
    });
    page.rootInstance.resultMessage = message;
    await page.waitForChanges();

    const root = page.root!.shadowRoot!;
    expect(root.textContent).toContain('AMD Ryzen 9 7950X');
    expect(root.textContent).toContain('NVIDIA GeForce RTX 4090');
    expect(root.textContent).toContain('24 GB VRAM (20 GB free)');
    expect(root.textContent).toContain('64 GB');
    expect(root.textContent).toContain('Windows 11 (Build 26100)');
    expect(root.textContent).toContain('1h 2m');
    expect(root.textContent).toContain('22.0.0');
  });

  it('falls back to summary_text when info is missing', async () => {
    const message = makeToolMessage({
      categories: ['cpu'],
      success: true,
      error: null,
      duration_ms: 50,
      summary_text: 'CPU: Example Processor',
      info: null,
    });

    const page = await newSpecPage({
      components: [LocalMindSystemInfo],
      html: '<localmind-system-info></localmind-system-info>',
    });
    page.rootInstance.resultMessage = message;
    await page.waitForChanges();

    const pre = page.root!.shadowRoot!.querySelector('.system-info-preview');
    expect(pre?.textContent).toBe('CPU: Example Processor');
  });
});
