import { Component, h, State } from '@stencil/core';
import { settingsService, settingsState } from '../../../services/settings.service';
import { ollamaService } from '../../../services/ollama.service';
import { Alert } from '../../../services/alert.service';
import type { CodeExecutionSandboxMode } from '../../../types/interfaces';

interface CodeExecutionStatusResponse {
  containerRuntime: string | null;
  sandboxAvailable: boolean;
  pythonSandboxImage: string;
  nodeSandboxImage: string;
  packagesDir: string;
  totalPackageBytes: number;
  quotaBytes: number;
  installedPackages: {
    python: string[];
    javascript: string[];
  };
}

function formatMegabytes(bytes: number): string {
  return `${(Math.max(0, bytes) / (1024 * 1024)).toFixed(1)} MB`;
}

@Component({
  tag: 'localmind-settings-code-execution',
  styleUrl: 'localmind-settings-code-execution.css',
  shadow: true,
})
export class LocalMindSettingsCodeExecution {
  @State() status: CodeExecutionStatusResponse | null = null;
  @State() loadingStatus = false;
  @State() clearingPackages = false;

  componentWillLoad() {
    void this.loadStatus();
  }

  private async loadStatus() {
    this.loadingStatus = true;
    try {
      const response = await fetch(`${ollamaService.proxyUrl}/tools/code_execution/status`);
      if (response.ok) {
        this.status = await response.json();
      }
    } catch {
      this.status = null;
    } finally {
      this.loadingStatus = false;
    }
  }

  private async handleClearPackages() {
    if (this.clearingPackages) return;
    this.clearingPackages = true;
    try {
      const response = await fetch(`${ollamaService.proxyUrl}/tools/code_packages`, {
        method: 'DELETE',
      });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      Alert.success('Cleared installed playground packages.');
      await this.loadStatus();
    } catch (error) {
      Alert.error(`Could not clear installed packages: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      this.clearingPackages = false;
    }
  }

  private handleEnabledChange = (event: Event) => {
    const checked = Boolean((event.target as HTMLInputElement & { checked: boolean }).checked);
    settingsService.updateSetting('codeExecutionEnabled', checked);
  };

  private handleSandboxModeChange = (event: Event) => {
    const value = String((event.target as HTMLElement & { value: string }).value || 'wasm') as CodeExecutionSandboxMode;
    settingsService.updateSetting('codeExecutionSandboxMode', value);
  };

  private handleAllowPackageInstallChange = (event: Event) => {
    const checked = Boolean((event.target as HTMLInputElement & { checked: boolean }).checked);
    settingsService.updateSetting('allowPackageInstall', checked);
  };

  render() {
    const pythonPkgs = this.status?.installedPackages?.python ?? [];
    const jsPkgs = this.status?.installedPackages?.javascript ?? [];
    const totalPackages = pythonPkgs.length + jsPkgs.length;
    const usageText = this.status
      ? `${formatMegabytes(this.status.totalPackageBytes)} / ${formatMegabytes(this.status.quotaBytes)}`
      : 'Unavailable';

    return (
      <div class="panel">
        <div class="section">
          <div class="section-header">
            <h3>Code Execution</h3>
            <p>Control how LLM-generated Python and JavaScript code runs. Every run requires explicit approval in chat.</p>
          </div>

          <div class="setting-row">
            <div class="setting-info">
              <div class="setting-title">Enable Code Execution Tool</div>
              <div class="setting-desc">Expose the `execute_code` tool to tool-capable models (always asks for confirmation before running).</div>
            </div>
            <sl-switch
              checked={settingsState.codeExecutionEnabled}
              onSl-change={this.handleEnabledChange}
            ></sl-switch>
          </div>

          <div class="setting-row">
            <div class="setting-info">
              <div class="setting-title">Sandbox Mode</div>
              <div class="setting-desc">
                {settingsState.codeExecutionSandboxMode === 'wasm'
                  ? 'Zero-install browser WebAssembly sandbox (Pyodide for Python, Web Worker for JS). No host filesystem or network access; numpy, pandas, scipy, and matplotlib load automatically on import.'
                  : this.loadingStatus
                    ? 'Checking container runtime...'
                    : this.status?.sandboxAvailable
                      ? `Detected container runtime: ${this.status.containerRuntime}.`
                      : 'No running Docker/Podman daemon detected. Auto mode uses hardened local execution (allowlisted env + OS resource limits).'}
              </div>
            </div>
            <sl-select
              size="small"
              value={settingsState.codeExecutionSandboxMode}
              onSl-change={this.handleSandboxModeChange}
              disabled={!settingsState.codeExecutionEnabled}
            >
              <sl-option value="wasm">Browser WASM (Pyodide + Web Worker) — Recommended</sl-option>
              <sl-option value="auto">Auto (Docker/Podman if available)</sl-option>
              <sl-option value="container">Container only (Docker/Podman)</sl-option>
              <sl-option value="local">Hardened local only</sl-option>
            </sl-select>
          </div>
        </div>

        <div class="section">
          <div class="section-header">
            <h3>Playground Packages</h3>
            <p>Package installation is disabled by default to prevent supply-chain and typosquatting risks.</p>
          </div>

          <div class="setting-row">
            <div class="setting-info">
              <div class="setting-title">Allow Package Installation (Opt-in)</div>
              <div class="setting-desc">Expose `install_code_module` to install PyPI/npm packages. Every install still requires explicit approval.</div>
            </div>
            <sl-switch
              checked={settingsState.allowPackageInstall}
              disabled={!settingsState.codeExecutionEnabled}
              onSl-change={this.handleAllowPackageInstallChange}
            ></sl-switch>
          </div>

          <div class="packages-box">
            <div class="packages-summary">
              <div>
                <div class="setting-title">Installed Packages ({totalPackages})</div>
                <div class="setting-desc">Storage usage: {usageText}</div>
              </div>
              <sl-button
                size="small"
                variant="danger"
                outline
                loading={this.clearingPackages}
                disabled={this.clearingPackages || (totalPackages === 0 && (this.status?.totalPackageBytes ?? 0) === 0)}
                onClick={() => this.handleClearPackages()}
              >
                <sl-icon slot="prefix" name="trash"></sl-icon>
                Clear Packages
              </sl-button>
            </div>

            {pythonPkgs.length > 0 && (
              <div class="pkg-group">
                <span class="pkg-group-label">Python:</span>
                <span class="pkg-group-list">{pythonPkgs.join(', ')}</span>
              </div>
            )}
            {jsPkgs.length > 0 && (
              <div class="pkg-group">
                <span class="pkg-group-label">JavaScript:</span>
                <span class="pkg-group-list">{jsPkgs.join(', ')}</span>
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }
}
