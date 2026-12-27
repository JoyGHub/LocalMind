import { Component, h, Prop } from '@stencil/core';
import type { SystemInfoData, SystemInfoResult } from '../../../services/tools/system-info.tool';
import type { Message } from '../../../types/interfaces';

interface InfoRow {
  label: string;
  value: string;
  code?: boolean;
}

interface InfoSection {
  title: string;
  rows: InfoRow[];
}

function parseSystemInfoResult(message?: Message): SystemInfoResult | null {
  if (!message || message.role !== 'tool' || typeof message.content !== 'string') return null;
  try {
    const parsed: unknown = JSON.parse(message.content);
    return parsed && typeof parsed === 'object' ? (parsed as SystemInfoResult) : null;
  } catch {
    return null;
  }
}

function formatMb(mb: number | null | undefined): string | null {
  if (typeof mb !== 'number' || !Number.isFinite(mb)) return null;
  if (mb >= 1024) return `${(mb / 1024).toFixed(1).replace(/\.0$/, '')} GB`;
  return `${Math.round(mb)} MB`;
}

function formatGb(gb: number | null | undefined): string | null {
  if (typeof gb !== 'number' || !Number.isFinite(gb)) return null;
  return `${gb.toFixed(1).replace(/\.0$/, '')} GB`;
}

function formatUptime(seconds: number | null | undefined): string | null {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) return null;
  const totalSec = Math.floor(seconds);
  const days = Math.floor(totalSec / 86400);
  const hours = Math.floor((totalSec % 86400) / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const parts: string[] = [];
  if (days > 0) parts.push(`${days}d`);
  if (hours > 0) parts.push(`${hours}h`);
  if (mins > 0 || parts.length === 0) parts.push(`${mins}m`);
  return parts.join(' ');
}

function pushIfPresent(rows: InfoRow[], label: string, value: string | number | null | undefined, code = false) {
  if (value === null || value === undefined) return;
  const text = String(value).trim();
  if (!text) return;
  rows.push({ label, value: text, code });
}

function buildSections(info: SystemInfoData, categories: string[]): InfoSection[] {
  const showAll = categories.length === 0;
  const has = (cat: string) => showAll || categories.includes(cat);
  const sections: InfoSection[] = [];

  if (has('cpu') && info.cpu) {
    const rows: InfoRow[] = [];
    pushIfPresent(rows, 'Model', info.cpu.model);
    pushIfPresent(rows, 'Architecture', info.cpu.architecture);
    if (info.cpu.physical_cores !== null || info.cpu.logical_cores !== null) {
      const parts: string[] = [];
      if (info.cpu.physical_cores !== null) parts.push(`${info.cpu.physical_cores} physical`);
      if (info.cpu.logical_cores !== null) parts.push(`${info.cpu.logical_cores} logical`);
      rows.push({ label: 'Cores', value: parts.join(' · ') });
    }
    if (info.cpu.max_clock_mhz !== null) {
      rows.push({ label: 'Clock', value: `${info.cpu.max_clock_mhz} MHz` });
    }
    if (info.cpu.current_load_percent !== null) {
      rows.push({ label: 'Load', value: `${info.cpu.current_load_percent}%` });
    }
    if (rows.length > 0) sections.push({ title: 'CPU', rows });
  }

  if (has('gpu') && Array.isArray(info.gpus) && info.gpus.length > 0) {
    const rows: InfoRow[] = [];
    info.gpus.forEach((gpu, idx) => {
      const label = info.gpus.length > 1 ? `GPU ${idx + 1}` : 'Model';
      const vramTotal = formatMb(gpu.vram_total_mb);
      const vramFree = formatMb(gpu.vram_free_mb);
      const meta: string[] = [];
      if (vramTotal) meta.push(vramFree ? `${vramTotal} VRAM (${vramFree} free)` : `${vramTotal} VRAM`);
      if (gpu.driver_version) meta.push(`Driver ${gpu.driver_version}`);
      if (gpu.cuda_version) meta.push(`CUDA ${gpu.cuda_version}`);
      const value = meta.length > 0 ? `${gpu.name} · ${meta.join(' · ')}` : gpu.name;
      rows.push({ label, value });
    });
    sections.push({ title: 'GPU', rows });
  }

  if (has('memory') && info.memory) {
    const rows: InfoRow[] = [];
    const ramTotal = formatMb(info.memory.ram_total_mb);
    const ramAvail = formatMb(info.memory.ram_available_mb);
    if (ramTotal) {
      const parts = [ramTotal];
      if (ramAvail) parts.push(`${ramAvail} available`);
      if (info.memory.ram_used_percent !== null) parts.push(`${info.memory.ram_used_percent}% used`);
      rows.push({ label: 'RAM', value: parts.join(' · ') });
    }
    const swapTotal = formatMb(info.memory.swap_total_mb);
    const swapFree = formatMb(info.memory.swap_free_mb);
    if (swapTotal) {
      rows.push({ label: 'Swap', value: swapFree ? `${swapTotal} · ${swapFree} free` : swapTotal });
    }
    if (rows.length > 0) sections.push({ title: 'Memory', rows });
  }

  if (has('storage') && Array.isArray(info.storage) && info.storage.length > 0) {
    const rows: InfoRow[] = info.storage.map(drive => {
      const total = formatGb(drive.total_gb);
      const free = formatGb(drive.free_gb);
      const parts: string[] = [];
      if (total && free) parts.push(`${free} free of ${total}`);
      else if (total) parts.push(total);
      else if (free) parts.push(`${free} free`);
      if (drive.filesystem) parts.push(drive.filesystem);
      return { label: drive.mount, value: parts.join(' · ') || 'Unknown', code: true };
    });
    sections.push({ title: 'Storage', rows });
  }

  if (has('display') && Array.isArray(info.displays) && info.displays.length > 0) {
    const rows: InfoRow[] = info.displays.map((display, idx) => {
      const parts: string[] = [];
      if (display.resolution) parts.push(display.resolution);
      if (display.refresh_rate_hz !== null) parts.push(`${display.refresh_rate_hz} Hz`);
      if (display.hdr_supported === true) parts.push('HDR');
      const label = display.name || (info.displays.length > 1 ? `Display ${idx + 1}` : 'Display');
      return { label, value: parts.join(' · ') || 'Connected' };
    });
    sections.push({ title: 'Displays', rows });
  }

  if (has('graphics_apis') && info.graphics_apis) {
    const rows: InfoRow[] = [];
    const dx = info.graphics_apis.directx_version;
    const dxLevel = info.graphics_apis.directx_feature_level;
    if (dx) {
      rows.push({ label: 'DirectX', value: dxLevel ? `${dx} (FL ${dxLevel})` : dx });
    }
    pushIfPresent(rows, 'Vulkan', info.graphics_apis.vulkan_version);
    pushIfPresent(rows, 'OpenGL', info.graphics_apis.opengl_version);
    pushIfPresent(rows, 'Metal', info.graphics_apis.metal_support);
    if (rows.length > 0) sections.push({ title: 'Graphics APIs', rows });
  }

  if (has('software') && info.software) {
    const rows: InfoRow[] = [];
    const osParts = [info.software.os_name, info.software.os_version].filter(Boolean);
    if (osParts.length > 0) {
      const osText = info.software.os_build ? `${osParts.join(' ')} (Build ${info.software.os_build})` : osParts.join(' ');
      rows.push({ label: 'OS', value: osText });
    }
    pushIfPresent(rows, 'Hostname', info.software.hostname, true);
    const uptime = formatUptime(info.software.uptime_seconds);
    if (uptime) rows.push({ label: 'Uptime', value: uptime });
    const runtimes = info.software.runtimes || {};
    Object.entries(runtimes).forEach(([name, version]) => {
      if (version) rows.push({ label: name, value: version, code: true });
    });
    const sdks = info.software.gpu_sdks || {};
    Object.entries(sdks).forEach(([name, version]) => {
      if (version) rows.push({ label: name, value: version, code: true });
    });
    if (info.software.installed_packages_count !== null) {
      rows.push({ label: 'Packages', value: info.software.installed_packages_count.toLocaleString('en-US') });
    }
    if (rows.length > 0) sections.push({ title: 'Software', rows });
  }

  return sections;
}

@Component({
  tag: 'localmind-system-info',
  styleUrl: 'localmind-system-info.css',
  shadow: true,
})
export class LocalMindSystemInfo {
  @Prop() resultMessage?: Message;

  render() {
    const result = parseSystemInfoResult(this.resultMessage);
    if (!result) return null;

    if (result.error) {
      return (
        <div class="system-info-card is-error" role="status">
          <p class="system-info-error">{result.error}</p>
        </div>
      );
    }

    const categories = Array.isArray(result.categories) ? result.categories : [];
    const sections = result.info ? buildSections(result.info, categories) : [];

    if (sections.length === 0) {
      if (result.summary_text && result.summary_text.trim()) {
        return (
          <div class="system-info-card">
            <pre class="system-info-preview">{result.summary_text.trim()}</pre>
          </div>
        );
      }
      return null;
    }

    return (
      <div class="system-info-card">
        {sections.map((section, idx) => (
          <div class={{ 'system-info-section': true, 'is-first': idx === 0 }} key={section.title}>
            <div class="system-info-section-title">{section.title}</div>
            <dl class="system-info-grid">
              {section.rows.map(row => (
                <div class="system-info-row" key={`${section.title}-${row.label}`}>
                  <dt class="system-info-label">{row.label}</dt>
                  <dd class={{ 'system-info-value': true, 'is-code': Boolean(row.code) }}>{row.value}</dd>
                </div>
              ))}
            </dl>
          </div>
        ))}
      </div>
    );
  }
}
