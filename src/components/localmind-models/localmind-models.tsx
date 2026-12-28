import { Component, h, Method, Prop, State, Event, EventEmitter } from '@stencil/core';
import { OllamaModel } from '../../components';
import { Alert } from '../../services/alert.service';
import { backgroundTasksService, backgroundTasksState } from '../../services/background-tasks.service';
import { settingsService, settingsState } from '../../services/settings.service';
import { isCloudModelName } from '../../utils/cloud-cost';
import { deleteOllamaModel } from './ollama-models.api';

@Component({
  tag: 'localmind-models',
  styleUrl: 'localmind-models.css',
  shadow: true,
  assetsDirs: ['assets'],
})
export class LocalMindModels {
  @Prop({ mutable: true }) models: OllamaModel[] = [];
  @Prop({ mutable: true, reflect: true }) open: boolean = false;

  @State() modelDownloadVisible!: boolean;
  @State() activePage: 'installed' | 'add' = 'installed';
  @State() modelToDelete: string | null = null;
  @State() isDeleting: boolean = false;
  @State() modelName = '';
  @State() selectedCatalogSlug: string | null = null;
  @State() private taskTick = 0;
  private isMouseDownOnBackdrop: boolean = false;
  private isDisconnected = false;
  private unsubscribeTasks?: () => void;

  @Event() modelsUpdatedEvent!: EventEmitter<any>;

  componentWillLoad() {
    this.isDisconnected = false;
    this.unsubscribeTasks = backgroundTasksService.subscribe('ollama', () => {
      if (!this.isDisconnected) {
        this.taskTick = (this.taskTick + 1) % 1_000_000;
      }
    });
  }

  disconnectedCallback() {
    this.isDisconnected = true;
    this.unsubscribeTasks?.();
    this.unsubscribeTasks = undefined;
  }

  private get isInstalling(): boolean {
    return backgroundTasksState.ollamaManualPullModel !== null;
  }

  private get progress(): number {
    return backgroundTasksState.ollamaManualProgress;
  }

  private get statusMessage(): string {
    return backgroundTasksState.ollamaManualStatusMessage;
  }

  async installOllamaModel() {
    const modelName = this.modelName.trim();
    if (!modelName) {
      Alert.error('Please enter a valid model name.');
      return;
    }

    const beforeRevision = backgroundTasksState.ollamaRevision;
    await backgroundTasksService.pullOllamaModel(modelName, 'manual');
    if (backgroundTasksState.ollamaRevision > beforeRevision) {
      this.modelName = '';
    }
  }

  async confirmDeleteModel() {
    if (!this.modelToDelete) return;

    const tempModelToDelete = this.modelToDelete.trim();
    if (this.isDeleting) return;
    this.isDeleting = true;

    try {
      await deleteOllamaModel(tempModelToDelete);
      this.modelsUpdatedEvent.emit();
      Alert.success(`Model ${tempModelToDelete} has been deleted successfully.`);
    } catch (error: unknown) {
      Alert.error(`Failed to delete model: ${this.getErrorMessage(error)}`);
    } finally {
      this.modelToDelete = null;
      this.isDeleting = false;
    }
  }

  private getErrorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }

  deleteModel(modelName: string) {
    this.modelToDelete = modelName;
  }

  setModelAsDefault(modelName: string) {
    if (settingsState.defaultModel === modelName) {
      Alert.success(`${modelName} is already the default model.`);
      return;
    }

    settingsService.updateSetting('defaultModel', modelName);
    settingsService.saveSettings();
    Alert.success(`${modelName} is now the default model.`);
  }

  @Method()
  async show() {
    this.open = true;
    void backgroundTasksService.reconcileOllamaPulls();
  }

  @Method()
  async hide() {
    this.open = false;
    this.activePage = 'installed';
    this.selectedCatalogSlug = null;
    this.isMouseDownOnBackdrop = false;
  }

  handleMouseDown(event: MouseEvent) {
    this.isMouseDownOnBackdrop = event.target === event.currentTarget;
  }

  handleMouseUp(event: MouseEvent) {
    if (this.isMouseDownOnBackdrop && event.target === event.currentTarget) {
      this.hide();
    }
    this.isMouseDownOnBackdrop = false;
  }

  async copyModelName(modelName: string) {
    try {
      await navigator.clipboard.writeText(modelName);
      Alert.success(`Copied to clipboard: ${modelName}`);
    } catch (error) {
      Alert.error('Failed to copy model name.');
    }
  }

  openModelOnOllamaSite(model: string) {
    window.open(`https://ollama.com/library/${encodeURIComponent(model)}`, '_blank', 'noopener,noreferrer');
  }

  async viewModelfile(modelName: string) {
    const modelObj = this.models.find(m => m.model === modelName);
    if (isCloudModelName(modelName, modelObj)) {
      return;
    }

    try {
      const response = await fetch('http://localhost:5000/api/models/reveal', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ model: modelName }),
      });

      if (!response.ok) {
        let detail = `Failed to locate model file (status ${response.status}).`;
        try {
          const payload = await response.json();
          if (payload?.error) detail = payload.error;
        } catch {
          // Ignore invalid error JSON
        }
        Alert.error(detail);
      }
    } catch (error: unknown) {
      Alert.error(`Network error: ${this.getErrorMessage(error)}`);
    }
  }

  render() {
    if (!this.open) return null;

    return (
      <div
        class="backdrop modal-backdrop-enter"
        onMouseDown={event => this.handleMouseDown(event)}
        onMouseUp={event => this.handleMouseUp(event)}
      >
        <div class="card modal-surface-enter">
          {this.activePage === 'installed' ? (
            <div class="card-content">
              <localmind-model-overview onCloseEvent={() => this.hide()} onAddModelEvent={() => (this.activePage = 'add')} />
              <localmind-model-table
                models={this.models}
                defaultModel={settingsState.defaultModel}
                onCopyModelEvent={event => this.copyModelName(event.detail)}
                onViewModelfileEvent={event => this.viewModelfile(event.detail)}
                onOpenLibraryEvent={event => this.openModelOnOllamaSite(event.detail)}
                onSetDefaultEvent={event => this.setModelAsDefault(event.detail)}
                onDeleteModelEvent={event => this.deleteModel(event.detail)}
              ></localmind-model-table>
            </div>
          ) : (
            <div class="card-content add-model-page">
              <div class="page-header">
                <div class="page-header-left">
                  <sl-icon-button
                    name="arrow-left"
                    class="back-btn"
                    label="Back to installed models"
                    onClick={() => (this.activePage = 'installed')}
                  ></sl-icon-button>
                  <div class="icon-box primary">
                    <sl-icon name="plus-lg"></sl-icon>
                  </div>
                  <div>
                    <div class="main-title">Add model</div>
                    <div class="sub-title">Download and install models from the Ollama library</div>
                  </div>
                </div>
                <sl-icon-button name="x" class="close-btn" onClick={() => this.hide()}></sl-icon-button>
              </div>
              <div class="add-model-scroll">
                <localmind-model-catalog
                  installedModels={this.models}
                  selectedSlug={this.selectedCatalogSlug}
                  onSelectModelEvent={event => (this.selectedCatalogSlug = event.detail)}
                  onModelsUpdatedEvent={event => {
                    event.stopPropagation();
                  }}
                ></localmind-model-catalog>
                <sl-details class="manual-install-details" summary="Install by exact model name / URL">
                  <localmind-model-download-section
                    modelName={this.modelName}
                    isInstalling={this.isInstalling}
                    progress={this.progress}
                    statusMessage={this.statusMessage}
                    onModelInputEvent={event => (this.modelName = event.detail)}
                    onInstallRequestedEvent={() => this.installOllamaModel()}
                  ></localmind-model-download-section>
                </sl-details>
              </div>
            </div>
          )}
        </div>
        <localmind-model-delete-dialog
          modelName={this.modelToDelete}
          isDeleting={this.isDeleting}
          onCancelEvent={() => (this.modelToDelete = null)}
          onConfirmEvent={() => this.confirmDeleteModel()}
        ></localmind-model-delete-dialog>
      </div>
    );
  }
}
