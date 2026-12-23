import { Component, Event, EventEmitter, h, Method, Prop, State } from '@stencil/core';
import { ollamaService } from '../../services/ollama.service';
import { OllamaStatusResponse } from '../../types/interfaces';

function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  const decimals = unitIndex === 0 ? 0 : value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return `${value.toFixed(decimals)} ${units[unitIndex]}`;
}

function formatTimestamp(isoString: string | null | undefined): string {
  if (!isoString) return '—';
  const parsed = new Date(isoString);
  if (Number.isNaN(parsed.getTime())) return isoString;
  return parsed.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function formatExpiry(isoString: string | null | undefined): string {
  if (!isoString) return '—';
  const parsed = new Date(isoString);
  if (Number.isNaN(parsed.getTime())) return isoString;
  const diffMs = parsed.getTime() - Date.now();
  if (diffMs <= 0) return 'Expiring soon';
  const diffSec = Math.round(diffMs / 1000);
  if (diffSec < 60) return `In ${diffSec}s`;
  const diffMin = Math.round(diffSec / 60);
  if (diffMin < 60) return `In ${diffMin}m`;
  const diffHr = Math.round(diffMin / 60);
  return `In ${diffHr}h`;
}

@Component({
  tag: 'localmind-ollama-status-modal',
  styleUrl: 'localmind-ollama-status-modal.css',
  shadow: true,
})
export class LocalmindOllamaStatusModal {
  @Prop({ mutable: true, reflect: true }) open: boolean = false;
  @Prop() ollamaRunning: boolean = false;

  @Event({ bubbles: true, composed: true }) ollamaStatusChangeEvent!: EventEmitter<{ running: boolean }>;

  @State() loading: boolean = false;
  @State() statusData: OllamaStatusResponse | null = null;
  @State() fetchError: string | null = null;

  private isMouseDownOnBackdrop: boolean = false;
  private fetchRequestId: number = 0;

  private handleKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && this.open) {
      this.hide();
    }
  };

  connectedCallback() {
    window.addEventListener('keydown', this.handleKeyDown);
  }

  disconnectedCallback() {
    window.removeEventListener('keydown', this.handleKeyDown);
  }

  @Method()
  async show() {
    this.open = true;
    await this.refreshStatus();
  }

  @Method()
  async hide() {
    this.open = false;
    this.fetchRequestId += 1;
    this.loading = false;
  }

  private async refreshStatus() {
    const requestId = ++this.fetchRequestId;
    this.loading = true;
    this.fetchError = null;
    try {
      const data = await ollamaService.getOllamaStatus();
      if (requestId !== this.fetchRequestId) return;
      this.statusData = data;
      this.ollamaStatusChangeEvent.emit({ running: data.running });
    } catch (error) {
      if (requestId !== this.fetchRequestId) return;
      this.fetchError = error instanceof Error ? error.message : String(error);
    } finally {
      if (requestId === this.fetchRequestId) {
        this.loading = false;
      }
    }
  }

  private handleMouseDown(event: MouseEvent) {
    this.isMouseDownOnBackdrop = (event.target as HTMLElement).classList.contains('backdrop');
  }

  private handleMouseUp(event: MouseEvent) {
    const target = event.target as HTMLElement;
    if (this.isMouseDownOnBackdrop && target.classList.contains('backdrop')) {
      this.hide();
    }
    this.isMouseDownOnBackdrop = false;
  }

  private get effectiveRunning(): boolean {
    if (this.statusData) return this.statusData.running;
    return this.ollamaRunning;
  }

  private renderDisconnectedNotice() {
    const isInstalled = this.statusData?.installedBinary === true;
    const isNotInstalled = this.statusData?.installedBinary === false;

    const title = isInstalled ? 'Ollama is installed, but not running' : isNotInstalled ? 'Ollama is not installed' : "Can't connect to Ollama";

    return (
      <div class="disconnected-callout">
        <div class="callout-title">
          <sl-icon name="exclamation-triangle-fill" aria-hidden="true"></sl-icon>
          <span>{title}</span>
        </div>
        <p class="callout-text">
          {isInstalled ? (
            <span>
              LocalMind found Ollama on your system, but the server is not responding. Launch the Ollama app or run <code>ollama serve</code> in a terminal, then click Refresh.
            </span>
          ) : isNotInstalled ? (
            'LocalMind requires Ollama to run local AI models. Download and install Ollama to get started, then launch it and click Refresh.'
          ) : (
            "LocalMind couldn't check whether Ollama is installed because the local backend proxy didn't respond. Make sure the LocalMind backend is running, then click Refresh."
          )}
        </p>
        {isNotInstalled && (
          <div class="callout-actions">
            <a class="download-link" href="https://ollama.com/download" target="_blank" rel="noopener noreferrer">
              <sl-icon name="download" aria-hidden="true"></sl-icon>
              <span>Download Ollama</span>
              <sl-icon name="box-arrow-up-right" class="external-icon" aria-hidden="true"></sl-icon>
            </a>
          </div>
        )}
        {(this.statusData?.error || this.fetchError) && (
          <div class="error-box" title={this.statusData?.error || this.fetchError || undefined}>
            <span class="error-label">Error</span>
            <code>{this.statusData?.error || this.fetchError}</code>
          </div>
        )}
      </div>
    );
  }

  private renderStatsGrid(data: OllamaStatusResponse) {
    const localCount = data.localModelsCount ?? 0;
    const cloudCount = data.cloudModelsCount ?? 0;
    const modelSubtext =
      data.installedModelsCount === null
        ? 'Unavailable'
        : cloudCount > 0
          ? `${localCount} local · ${cloudCount} cloud · ${formatBytes(data.totalModelsSizeBytes)}`
          : `${formatBytes(data.totalModelsSizeBytes)} on disk`;

    const loadedSubtext =
      data.runningModelsCount === 0
        ? 'Idle'
        : data.totalVramBytes > 0
          ? `${formatBytes(data.totalVramBytes)} VRAM · ${formatBytes(data.totalLoadedSizeBytes)} total`
          : `${formatBytes(data.totalLoadedSizeBytes)} RAM`;

    return (
      <div class="stats-grid">
        <div class="stat-card">
          <span class="stat-label">Version</span>
          <span class="stat-value mono">{data.version || 'Unknown'}</span>
          <span class="stat-sub">{data.host}</span>
        </div>

        <div class="stat-card">
          <span class="stat-label">Latency</span>
          <span class="stat-value mono">{data.latencyMs !== null ? `${data.latencyMs} ms` : '—'}</span>
          <span class="stat-sub">GET /api/version</span>
        </div>

        <div class="stat-card">
          <span class="stat-label">Installed Models</span>
          <span class="stat-value mono">{data.installedModelsCount !== null ? data.installedModelsCount : '—'}</span>
          <span class="stat-sub">{modelSubtext}</span>
        </div>

        <div class="stat-card">
          <span class="stat-label">Loaded in Memory</span>
          <span class="stat-value mono">{data.runningModelsCount}</span>
          <span class="stat-sub">{loadedSubtext}</span>
        </div>
      </div>
    );
  }

  private renderRunningModels(data: OllamaStatusResponse) {
    return (
      <div class="section-block">
        <div class="section-header">
          <span>Active models in memory</span>
        </div>
        {data.runningModels.length === 0 ? (
          <div class="empty-state">No models are currently loaded in memory.</div>
        ) : (
          <div class="models-list">
            {data.runningModels.map(model => {
              const metaParts = [model.parameterSize, model.quantizationLevel, model.contextLength ? `${model.contextLength.toLocaleString()} ctx` : null].filter(Boolean);
              return (
                <div class="model-row" key={model.name}>
                  <div class="model-info">
                    <span class="model-name mono">{model.name}</span>
                    {metaParts.length > 0 && <span class="model-meta">{metaParts.join(' · ')}</span>}
                  </div>
                  <div class="model-metrics">
                    <span class="metric-primary mono">
                      {formatBytes(model.size)}
                      {model.sizeVram > 0 ? ` (${formatBytes(model.sizeVram)} VRAM)` : ''}
                    </span>
                    <span class="metric-sub">Expires {formatExpiry(model.expiresAt)}</span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  }

  render() {
    if (!this.open) return null;

    const isRunning = this.effectiveRunning;
    const subtitle = isRunning ? `Connected to ${this.statusData?.host || 'http://127.0.0.1:11434'}` : 'Local inference server is unreachable';

    return (
      <div class="backdrop modal-backdrop-enter" onMouseDown={event => this.handleMouseDown(event)} onMouseUp={event => this.handleMouseUp(event)}>
        <section class="modal-card modal-surface-enter" role="dialog" aria-modal="true" aria-labelledby="ollama-status-title">
          <div class="modal-header">
            <div class="title-group">
              <div class={`status-icon ${isRunning ? 'connected' : 'disconnected'}`} aria-hidden="true">
                <sl-icon name={isRunning ? 'check-circle-fill' : 'x-circle-fill'}></sl-icon>
              </div>
              <div>
                <h2 id="ollama-status-title">{isRunning ? 'Ollama is running' : 'Ollama is not running'}</h2>
                <p class="subtitle">{subtitle}</p>
              </div>
            </div>
            <sl-icon-button name="x-lg" label="Close" onClick={() => this.hide()}></sl-icon-button>
          </div>

          <div class="modal-body">
            {this.loading && !this.statusData ? (
              <div class="loading-state">
                <sl-spinner></sl-spinner>
                <span>Checking Ollama status…</span>
              </div>
            ) : (
              <div class="content-stack">
                {!isRunning && this.renderDisconnectedNotice()}

                {this.fetchError && isRunning && <div class="warning-box">Could not refresh status from proxy: {this.fetchError}</div>}

                {this.statusData?.warnings && this.statusData.warnings.length > 0 && <div class="warning-box">{this.statusData.warnings.join(' · ')}</div>}

                {isRunning && this.statusData && this.renderStatsGrid(this.statusData)}
                {isRunning && this.statusData && this.renderRunningModels(this.statusData)}
              </div>
            )}
          </div>

          <div class="modal-footer">
            <span class="checked-time">{this.statusData ? `Last checked ${formatTimestamp(this.statusData.checkedAt)}` : 'Read-only diagnostics'}</span>
            <div class="footer-actions">
              <sl-button size="small" variant="default" loading={this.loading} onClick={() => this.refreshStatus()}>
                <sl-icon slot="prefix" name="arrow-clockwise"></sl-icon>
                Refresh
              </sl-button>
              <sl-button size="small" variant="primary" onClick={() => this.hide()}>
                Close
              </sl-button>
            </div>
          </div>
        </section>
      </div>
    );
  }
}
