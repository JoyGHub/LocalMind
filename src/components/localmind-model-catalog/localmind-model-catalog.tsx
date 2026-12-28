import { Component, Event, EventEmitter, h, Prop, State } from '@stencil/core';
import {
  OllamaCatalogModel,
  OllamaCatalogTag,
  OllamaCatalogTagsResponse,
  OllamaModel,
} from '../../types/interfaces';
import { Alert } from '../../services/alert.service';
import { backgroundTasksService, backgroundTasksState } from '../../services/background-tasks.service';
import { ollamaService } from '../../services/ollama.service';

export type CatalogScopeFilter = 'all' | 'local' | 'cloud';

export interface ActiveTagPull {
  progress: number;
  status: string;
}

const KNOWN_CAPABILITY_ORDER = ['vision', 'tools', 'thinking', 'embedding', 'audio', 'decision'];
const LIVE_TAG_CACHE_TTL_MS = 60_000;

@Component({
  tag: 'localmind-model-catalog',
  styleUrl: 'localmind-model-catalog.css',
  shadow: true,
})
export class LocalmindModelCatalog {
  @Prop() installedModels: OllamaModel[] = [];
  @Prop({ mutable: true }) selectedSlug: string | null = null;

  @State() models: OllamaCatalogModel[] = [];
  @State() source: 'cache' | 'bundled' = 'bundled';
  @State() updatedAt: string | null = null;
  @State() isLoading: boolean = true;
  @State() isRefreshing: boolean = false;
  @State() loadError: string | null = null;
  @State() searchQuery: string = '';
  @State() scopeFilter: CatalogScopeFilter = 'all';
  @State() selectedCapabilities: string[] = [];

  @State() isLoadingTags: boolean = false;
  @State() tagError: string | null = null;
  @State() tagResponse: OllamaCatalogTagsResponse | null = null;
  @State() private taskTick = 0;

  @Event({ bubbles: true, composed: true }) selectModelEvent!: EventEmitter<string | null>;
  @Event({ bubbles: true, composed: true }) modelsUpdatedEvent!: EventEmitter<void>;

  private loadRequestId = 0;
  private tagRequestId = 0;
  private liveTagCache = new Map<string, { response: OllamaCatalogTagsResponse; cachedAt: number }>();
  private isDisconnected = false;
  private unsubscribeTaskUpdates?: () => void;
  private unsubscribeOllamaUpdates?: () => void;

  get activePulls(): Record<string, ActiveTagPull> {
    const pulls = backgroundTasksState.ollamaPulls;
    const projected: Record<string, ActiveTagPull> = {};
    for (const [key, value] of Object.entries(pulls)) {
      projected[key] = { status: value.status, progress: value.progress };
    }
    return projected;
  }

  componentWillLoad() {
    this.isDisconnected = false;
    this.unsubscribeTaskUpdates = backgroundTasksService.subscribe('ollama', () => {
      if (!this.isDisconnected) {
        this.taskTick = (this.taskTick + 1) % 1_000_000;
      }
    });
    this.unsubscribeOllamaUpdates = backgroundTasksService.onOllamaModelsUpdated(() => {
      if (!this.isDisconnected) {
        this.modelsUpdatedEvent.emit();
      }
    });
    void this.loadCatalog();
    void backgroundTasksService.reconcileOllamaPulls();
  }

  disconnectedCallback() {
    this.isDisconnected = true;
    this.unsubscribeTaskUpdates?.();
    this.unsubscribeTaskUpdates = undefined;
    this.unsubscribeOllamaUpdates?.();
    this.unsubscribeOllamaUpdates = undefined;
  }

  private getErrorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }

  async loadCatalog() {
    const requestId = ++this.loadRequestId;
    this.isLoading = true;
    this.loadError = null;

    try {
      const response = await ollamaService.getModelCatalog();
      if (requestId !== this.loadRequestId) return;

      this.models = Array.isArray(response.models) ? response.models : [];
      this.source = response.source === 'cache' ? 'cache' : 'bundled';
      this.updatedAt = response.updatedAt ?? null;
    } catch (error: unknown) {
      if (requestId !== this.loadRequestId) return;
      this.loadError = this.getErrorMessage(error);
    } finally {
      if (requestId === this.loadRequestId) {
        this.isLoading = false;
      }
    }
  }

  async handleRefresh() {
    if (this.isRefreshing) return;

    this.isRefreshing = true;
    try {
      const response = await ollamaService.refreshModelCatalog();
      this.models = Array.isArray(response.models) ? response.models : this.models;
      this.source = response.source === 'cache' ? 'cache' : 'bundled';
      this.updatedAt = response.updatedAt ?? null;
      this.loadError = null;
      this.liveTagCache.clear();
      Alert.success('Model catalog refreshed.');
    } catch (error: unknown) {
      Alert.error(this.getErrorMessage(error));
    } finally {
      this.isRefreshing = false;
    }
  }

  private getCachedLiveTags(slug: string): OllamaCatalogTagsResponse | null {
    const entry = this.liveTagCache.get(slug);
    if (!entry) return null;
    if (Date.now() - entry.cachedAt > LIVE_TAG_CACHE_TTL_MS) {
      this.liveTagCache.delete(slug);
      return null;
    }
    return entry.response;
  }

  async loadTagsForModel(slug: string, options?: { bypassCache?: boolean }) {
    const requestId = ++this.tagRequestId;
    this.tagError = null;

    if (!options?.bypassCache) {
      const cached = this.getCachedLiveTags(slug);
      if (cached) {
        this.tagResponse = cached;
        this.isLoadingTags = false;
        return;
      }
    }

    this.tagResponse = null;
    this.isLoadingTags = true;

    try {
      const response = await ollamaService.getCatalogModelTags(slug);
      if (requestId !== this.tagRequestId || this.selectedSlug !== slug) return;

      this.tagResponse = response;
      if (response.source === 'live') {
        this.liveTagCache.set(slug, { response, cachedAt: Date.now() });
      }
    } catch (error: unknown) {
      if (requestId !== this.tagRequestId || this.selectedSlug !== slug) return;
      this.tagError = this.getErrorMessage(error);
    } finally {
      if (requestId === this.tagRequestId && this.selectedSlug === slug) {
        this.isLoadingTags = false;
      }
    }
  }

  async handleInstallTag(tagName: string) {
    const cleanedName = tagName.trim();
    if (!cleanedName || backgroundTasksState.ollamaPulls[cleanedName]) return;
    await backgroundTasksService.pullOllamaModel(cleanedName, 'catalog');
  }

  private getAvailableCapabilities(): string[] {
    const seen = new Set<string>();
    for (const model of this.models) {
      for (const cap of model.capabilities || []) {
        const normalized = cap.trim().toLowerCase();
        if (normalized) seen.add(normalized);
      }
    }

    return Array.from(seen).sort((a, b) => {
      const indexA = KNOWN_CAPABILITY_ORDER.indexOf(a);
      const indexB = KNOWN_CAPABILITY_ORDER.indexOf(b);
      if (indexA !== -1 && indexB !== -1) return indexA - indexB;
      if (indexA !== -1) return -1;
      if (indexB !== -1) return 1;
      return a.localeCompare(b);
    });
  }

  private getCapabilityClass(capability: string): string {
    const normalized = capability.trim().toLowerCase();
    return KNOWN_CAPABILITY_ORDER.includes(normalized) ? `cap-${normalized}` : 'cap-default';
  }

  private formatCapabilityLabel(capability: string): string {
    const trimmed = capability.trim();
    if (!trimmed) return '';
    return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
  }

  private getCatalogMetaLabel(): string {
    if (this.source === 'bundled') {
      return 'Bundled list';
    }
    if (!this.updatedAt) {
      return 'Cached list';
    }

    const parsed = new Date(this.updatedAt);
    if (Number.isNaN(parsed.getTime())) {
      return `Updated ${this.updatedAt}`;
    }

    const formatted = parsed.toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });
    return `Updated ${formatted}`;
  }

  private normalizeModelTag(name: string): string {
    const normalized = (name || '').trim().toLowerCase();
    if (!normalized) return '';
    return normalized.includes(':') ? normalized : `${normalized}:latest`;
  }

  private isTagInstalled(tagName: string): boolean {
    if (!this.installedModels.length) return false;
    const targetNormalized = this.normalizeModelTag(tagName);
    if (!targetNormalized) return false;

    return this.installedModels.some(installed => {
      const installedNormalized = this.normalizeModelTag(installed.model || '');
      return installedNormalized === targetNormalized;
    });
  }

  private isModelPulling(model: OllamaCatalogModel): boolean {
    const pullNames = Object.keys(backgroundTasksState.ollamaPulls);
    if (pullNames.length === 0) return false;

    const slugLower = model.slug.trim().toLowerCase();
    const cloudTagSet = new Set(
      (model.cloudTags || []).map(tag => this.normalizeModelTag(tag)).filter(Boolean),
    );

    return pullNames.some(pullName => {
      const normalized = pullName.trim().toLowerCase();
      if (!normalized) return false;
      if (normalized === slugLower) return true;
      if (normalized.startsWith(`${slugLower}:`)) return true;
      if (cloudTagSet.has(this.normalizeModelTag(normalized))) return true;
      return false;
    });
  }

  private isModelInstalled(model: OllamaCatalogModel): boolean {
    if (!this.installedModels.length) return false;

    const slugLower = model.slug.trim().toLowerCase();
    const cloudTagSet = new Set(
      (model.cloudTags || []).map(tag => this.normalizeModelTag(tag)).filter(Boolean),
    );

    return this.installedModels.some(installed => {
      const installedName = (installed.model || '').trim().toLowerCase();
      if (!installedName) return false;
      if (installedName === slugLower) return true;
      if (installedName.startsWith(`${slugLower}:`)) return true;
      if (cloudTagSet.has(this.normalizeModelTag(installedName))) return true;
      return false;
    });
  }

  private getFilteredModels(): OllamaCatalogModel[] {
    const query = this.searchQuery.trim().toLowerCase();

    return this.models.filter(model => {
      if (this.scopeFilter === 'local' && !model.hasLocal) return false;
      if (this.scopeFilter === 'cloud' && !model.hasCloud) return false;

      if (this.selectedCapabilities.length > 0) {
        const caps = (model.capabilities || []).map(cap => cap.trim().toLowerCase());
        const matchesAll = this.selectedCapabilities.every(selected => caps.includes(selected));
        if (!matchesAll) return false;
      }

      if (query) {
        const nameMatch = (model.name || '').toLowerCase().includes(query);
        const slugMatch = (model.slug || '').toLowerCase().includes(query);
        const descMatch = (model.description || '').toLowerCase().includes(query);
        const capMatch = (model.capabilities || []).some(cap => cap.toLowerCase().includes(query));
        if (!nameMatch && !slugMatch && !descMatch && !capMatch) return false;
      }

      return true;
    });
  }

  private toggleCapability(capability: string) {
    const normalized = capability.trim().toLowerCase();
    if (this.selectedCapabilities.includes(normalized)) {
      this.selectedCapabilities = this.selectedCapabilities.filter(cap => cap !== normalized);
    } else {
      this.selectedCapabilities = [...this.selectedCapabilities, normalized];
    }
  }

  private clearFilters() {
    this.searchQuery = '';
    this.scopeFilter = 'all';
    this.selectedCapabilities = [];
  }

  private handleChooseVersion(slug: string) {
    const nextSlug = this.selectedSlug === slug ? null : slug;
    this.selectedSlug = nextSlug;
    this.selectModelEvent.emit(nextSlug);

    if (nextSlug) {
      void this.loadTagsForModel(nextSlug);
    } else {
      this.tagRequestId++;
      this.isLoadingTags = false;
      this.tagError = null;
      this.tagResponse = null;
    }
  }

  private hasActiveFilters(): boolean {
    return (
      this.searchQuery.trim().length > 0 ||
      this.scopeFilter !== 'all' ||
      this.selectedCapabilities.length > 0
    );
  }

  private renderTagRow(tag: OllamaCatalogTag) {
    const installed = this.isTagInstalled(tag.name);
    const pullState = this.activePulls[tag.name];
    const isPulling = Boolean(pullState);

    return (
      <div
        key={tag.name}
        class={{
          'tag-item-row': true,
          'is-cloud': tag.isCloud,
          'is-pulling': isPulling,
        }}
        data-tag-name={tag.name}
      >
        <div class="tag-item-main">
          <div class="tag-item-info">
            <div class="tag-item-name-row">
              <span class="tag-item-name">{tag.name}</span>
              {tag.isCloud && (
                <span class="avail-badge badge-cloud">
                  <sl-icon name="cloud"></sl-icon>
                  Cloud
                </span>
              )}
              {installed && (
                <span class="avail-badge badge-installed">
                  <sl-icon name="check-circle-fill"></sl-icon>
                  Installed
                </span>
              )}
            </div>

            {tag.isCloud ? (
              <div class="tag-item-meta">Remote · no local disk or VRAM weight</div>
            ) : (
              <div class="tag-item-meta">
                {tag.sizeLabel && <span class="tag-meta-chip">{tag.sizeLabel}</span>}
                {tag.contextLength && <span class="tag-meta-chip">{tag.contextLength} ctx</span>}
                {tag.updatedLabel && <span class="tag-meta-chip">{tag.updatedLabel}</span>}
              </div>
            )}
          </div>

          <sl-button
            size="small"
            variant={installed ? 'default' : 'primary'}
            class={{
              'tag-install-btn': true,
              'accent-btn': !installed,
            }}
            disabled={isPulling}
            loading={isPulling}
            onClick={() => this.handleInstallTag(tag.name)}
          >
            {isPulling ? 'Installing...' : installed ? 'Reinstall' : 'Install'}
          </sl-button>
        </div>

        {pullState && (
          <div class="tag-pull-progress">
            <sl-progress-bar
              value={pullState.progress}
              indeterminate={pullState.progress === 0}
            ></sl-progress-bar>
            <div class="tag-pull-status">
              <span class="tag-pull-status-text">{pullState.status}</span>
              {pullState.progress > 0 && (
                <span class="tag-pull-percent">{Math.round(pullState.progress)}%</span>
              )}
            </div>
          </div>
        )}
      </div>
    );
  }

  private renderTagPicker(model: OllamaCatalogModel) {
    if (this.isLoadingTags) {
      return (
        <div class="tag-picker-panel tag-picker-loading">
          <sl-spinner class="tag-loading-spinner"></sl-spinner>
          <span>Loading available versions...</span>
        </div>
      );
    }

    if (this.tagError) {
      const hasCloudHints = (model.cloudTags || []).length > 0;
      const hasParamHints = (model.parameterPills || []).length > 0;

      return (
        <div class="tag-picker-panel tag-picker-error">
          <div class="tag-error-header">
            <div class="tag-error-message">
              <sl-icon name="exclamation-octagon"></sl-icon>
              <span>{this.tagError}</span>
            </div>
            <sl-button
              size="small"
              class="tag-retry-btn"
              onClick={() => this.loadTagsForModel(model.slug, { bypassCache: true })}
            >
              <sl-icon name="arrow-clockwise" slot="prefix"></sl-icon>
              Retry
            </sl-button>
          </div>

          {(hasCloudHints || hasParamHints) && (
            <div class="tag-error-hints">
              {hasCloudHints && (
                <div class="tag-hint-group">
                  <span class="tag-hint-label">Known cloud tags:</span>
                  {model.cloudTags.map(tag => (
                    <span class="param-pill">{tag}</span>
                  ))}
                </div>
              )}
              {hasParamHints && (
                <div class="tag-hint-group">
                  <span class="tag-hint-label">Sizes:</span>
                  {model.parameterPills.map(pill => (
                    <span class="param-pill">{pill}</span>
                  ))}
                </div>
              )}
            </div>
          )}

          <div class="tag-picker-note">
            You can still enter an exact model name in the manual install section below.
          </div>
        </div>
      );
    }

    const response = this.tagResponse;
    if (!response || response.slug !== model.slug) {
      return null;
    }

    const allTags = Array.isArray(response.tags) ? response.tags : [];
    const localTags = allTags.filter(tag => !tag.isCloud);
    const cloudTags = allTags.filter(tag => tag.isCloud);
    const isFallback = response.source === 'fallback';

    return (
      <div class="tag-picker-panel">
        {isFallback && (
          <div class="tag-fallback-notice">
            <sl-icon name="exclamation-triangle"></sl-icon>
            <div>
              <div class="tag-fallback-text">
                {response.warning || 'Could not reach ollama.com; showing fallback cloud tags.'}
              </div>
              <div class="tag-fallback-sub">
                Custom or exact local tags can still be installed from the collapsible manual section below.
              </div>
            </div>
          </div>
        )}

        {allTags.length === 0 ? (
          <div class="tag-picker-note">
            No tags were returned for this model. You can still enter an exact model name below.
          </div>
        ) : (
          <div class="tag-groups">
            {localTags.length > 0 && (
              <div class="tag-group">
                {cloudTags.length > 0 && <div class="tag-group-title">Local versions</div>}
                <div class="tag-list">{localTags.map(tag => this.renderTagRow(tag))}</div>
              </div>
            )}

            {cloudTags.length > 0 && (
              <div class="tag-group">
                {localTags.length > 0 && <div class="tag-group-title">Cloud versions</div>}
                <div class="tag-list">{cloudTags.map(tag => this.renderTagRow(tag))}</div>
              </div>
            )}
          </div>
        )}
      </div>
    );
  }

  render() {
    if (this.isLoading) {
      return (
        <div class="catalog-state loading-state">
          <sl-spinner class="loading-spinner"></sl-spinner>
          <div class="state-title">Loading model catalog...</div>
        </div>
      );
    }

    if (this.loadError && this.models.length === 0) {
      return (
        <div class="catalog-state error-state">
          <sl-icon name="exclamation-octagon" class="state-icon error"></sl-icon>
          <div class="state-title">Failed to load model catalog</div>
          <div class="state-message">{this.loadError}</div>
          <sl-button variant="primary" size="small" class="accent-btn" onClick={() => this.loadCatalog()}>
            <sl-icon name="arrow-clockwise" slot="prefix"></sl-icon>
            Retry
          </sl-button>
        </div>
      );
    }

    const availableCapabilities = this.getAvailableCapabilities();
    const filteredModels = this.getFilteredModels();

    return (
      <div class="catalog-container">
        <div class="catalog-toolbar">
          <div class="toolbar-top-row">
            <sl-input
              class="search-input"
              placeholder="Search models by name, slug, description, or capability..."
              clearable
              value={this.searchQuery}
              onInput={(event: InputEvent) => {
                const target = event.target as HTMLInputElement;
                this.searchQuery = target.value || '';
              }}
              onSl-clear={() => {
                this.searchQuery = '';
              }}
            >
              <sl-icon name="search" slot="prefix"></sl-icon>
            </sl-input>

            <div class="refresh-group">
              <span class="catalog-meta-label">{this.getCatalogMetaLabel()}</span>
              <sl-button
                size="small"
                class="refresh-btn"
                disabled={this.isRefreshing}
                loading={this.isRefreshing}
                onClick={() => this.handleRefresh()}
              >
                <sl-icon name="arrow-clockwise" slot="prefix"></sl-icon>
                Refresh
              </sl-button>
            </div>
          </div>

          <div class="toolbar-filters-row">
            <div class="scope-pills" role="group" aria-label="Model availability filter">
              {(['all', 'local', 'cloud'] as CatalogScopeFilter[]).map(scope => (
                <button
                  type="button"
                  class={{
                    'filter-pill': true,
                    active: this.scopeFilter === scope,
                  }}
                  aria-pressed={this.scopeFilter === scope ? 'true' : 'false'}
                  onClick={() => (this.scopeFilter = scope)}
                >
                  {scope === 'all' ? 'All' : scope === 'local' ? 'Local' : 'Cloud'}
                </button>
              ))}
            </div>

            {availableCapabilities.length > 0 && (
              <div class="capability-chips" role="group" aria-label="Capability filters">
                {availableCapabilities.map(cap => {
                  const isActive = this.selectedCapabilities.includes(cap);
                  return (
                    <button
                      type="button"
                      class={{
                        'cap-chip': true,
                        [this.getCapabilityClass(cap)]: true,
                        active: isActive,
                      }}
                      aria-pressed={isActive ? 'true' : 'false'}
                      onClick={() => this.toggleCapability(cap)}
                    >
                      {this.formatCapabilityLabel(cap)}
                    </button>
                  );
                })}
              </div>
            )}

            <span class="results-count">
              {filteredModels.length} {filteredModels.length === 1 ? 'model' : 'models'}
            </span>
          </div>
        </div>

        {filteredModels.length === 0 ? (
          <div class="catalog-state empty-state">
            <sl-icon name="search" class="state-icon"></sl-icon>
            <div class="state-title">No models match your filters</div>
            <div class="state-message">Try adjusting your search query or clearing active filters.</div>
            {this.hasActiveFilters() && (
              <sl-button size="small" onClick={() => this.clearFilters()}>
                Clear filters
              </sl-button>
            )}
          </div>
        ) : (
          <div class="catalog-grid">
            {filteredModels.map(model => {
              const installed = this.isModelInstalled(model);
              const pulling = this.isModelPulling(model);
              const isSelected = this.selectedSlug === model.slug;

              return (
                <div
                  key={model.slug}
                  class={{
                    'catalog-card': true,
                    selected: isSelected,
                  }}
                >
                  <div class="card-top">
                    <div class="card-heading">
                      <div class="card-title-row">
                        <span class="model-name">{model.name}</span>
                        {pulling && (
                          <span class="avail-badge badge-pulling">
                            <sl-icon name="download"></sl-icon>
                            Downloading…
                          </span>
                        )}
                        {installed && (
                          <span class="avail-badge badge-installed">
                            <sl-icon name="check-circle-fill"></sl-icon>
                            Installed
                          </span>
                        )}
                      </div>
                      <div class="availability-badges">
                        {model.hasLocal && <span class="avail-badge badge-local">Local</span>}
                        {model.hasCloud && (
                          <span class="avail-badge badge-cloud">
                            <sl-icon name="cloud"></sl-icon>
                            Cloud
                          </span>
                        )}
                      </div>
                    </div>

                    {model.description && <p class="model-description">{model.description}</p>}
                  </div>

                  <div class="card-tags">
                    {(model.capabilities || []).length > 0 && (
                      <div class="tag-row">
                        {model.capabilities.map(cap => (
                          <sl-tag size="small" class={`cap-tag ${this.getCapabilityClass(cap)}`}>
                            {this.formatCapabilityLabel(cap)}
                          </sl-tag>
                        ))}
                      </div>
                    )}

                    {(model.parameterPills || []).length > 0 && (
                      <div class="tag-row">
                        {model.parameterPills.map(pill => (
                          <span class="param-pill">{pill}</span>
                        ))}
                      </div>
                    )}
                  </div>

                  <div class="card-footer">
                    <div class="card-meta">
                      {model.pulls && (
                        <span class="meta-item" title="Pulls">
                          <sl-icon name="download"></sl-icon>
                          {model.pulls}
                        </span>
                      )}
                      {typeof model.tagCount === 'number' && model.tagCount > 0 && (
                        <span class="meta-item" title="Tags">
                          <sl-icon name="tags"></sl-icon>
                          {model.tagCount} {model.tagCount === 1 ? 'tag' : 'tags'}
                        </span>
                      )}
                      {model.updatedLabel && (
                        <span class="meta-item" title="Last updated">
                          <sl-icon name="clock"></sl-icon>
                          {model.updatedLabel}
                        </span>
                      )}
                    </div>

                    <sl-button
                      size="small"
                      variant={isSelected ? 'primary' : 'default'}
                      class={{
                        'choose-btn': true,
                        'accent-btn': isSelected,
                      }}
                      onClick={() => this.handleChooseVersion(model.slug)}
                    >
                      {isSelected ? 'Hide versions' : 'Choose version'}
                    </sl-button>
                  </div>

                  {isSelected && (
                    <div class="catalog-card-expand" data-selected-slug={model.slug}>
                      {this.renderTagPicker(model)}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  }
}
