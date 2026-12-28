import { Component, EventEmitter, State, h, Event, Prop, Listen } from '@stencil/core';
import { Message, OllamaModel, ProjectSource, ThinkingLevel } from '../../types/interfaces';
import { Alert } from '../../services/alert.service';
import { attachmentService } from '../../services/attachment.service';
import { audioRecorderService } from '../../services/speech-recognition.service';
import { ACCEPTED_FILE_EXTENSIONS, getMaxFileSizeBytes, MAX_FILE_SIZE_MB, MAX_FILES_LIMIT, MODEL_3D_FILE_EXTENSIONS } from '../../constants/constants';
import { formatBytes } from '../../utils/utils';
import { settingsState } from '../../services/settings.service';
import { cloudPricingService, cloudPricingState } from '../../services/cloud-pricing.service';
import { formatRateCompact, isCloudModelName } from '../../utils/cloud-cost';

@Component({
  tag: 'localmind-composer',
  styleUrl: 'localmind-composer.css',
  shadow: true,
  assetsDirs: ['assets'],
})
export class LocalMindComposer {
  @Prop() models!: OllamaModel[];
  @Prop() selectedModel!: OllamaModel;
  @Prop() chatHistory!: Message[];
  @Prop() requestIsPending!: boolean;
  @Prop() isWritingAnswer!: boolean;
  @Prop() isCompacting: boolean = false;
  @Prop() ollamaRunning: boolean;
  @Prop() thinkingLevel: ThinkingLevel = 'off';
  @Prop() inline: boolean = false;
  @Prop() projectSources: ProjectSource[] = [];
  @Prop() isTemporary: boolean = false;
  @Prop() isLoadingConversation: boolean = false;

  @State() promptText: string = '';
  @State() attachedFiles!: File[];
  @State() isListening: boolean = false;
  @State() usesBrowserSpeechRecognition: boolean = false;
  @State() isTranscribing: boolean = false;
  @State() elapsedRecordingTime: string = '0:00';
  @State() isThinkingMenuOpen: boolean = false;

  @Event() promptEvent!: EventEmitter<{ text: string; files: File[] }>;
  @Event() cancelGenerationEvent!: EventEmitter<void>;
  @Event() modelSelectedEvent!: EventEmitter<OllamaModel>;
  @Event() thinkLevelEvent!: EventEmitter<ThinkingLevel>;

  fileInputEl!: HTMLInputElement;
  textAreaEl!: HTMLTextAreaElement;
  modelsSelectEl!: HTMLSelectElement;
  thinkingDropdownEl?: HTMLElement;
  thinkingMenuEl?: HTMLElement;
  basePromptText!: string;
  elapsedTimerInterval!: ReturnType<typeof setInterval> | null;
  pendingSendAfterTranscribe!: boolean;
  boundHandleSelectionChange = (event: any) => this.handleSelectionChange(event);
  boundHandleThinkingLevelChange = (event: Event) => this.handleThinkingLevelChange(event);
  boundHandleThinkingDropdownShow = (event: Event) => {
    if (event.target === this.thinkingDropdownEl) this.isThinkingMenuOpen = true;
  };
  boundHandleThinkingDropdownHide = (event: Event) => {
    if (event.target === this.thinkingDropdownEl) this.isThinkingMenuOpen = false;
  };

  componentDidLoad() {
    if (this.modelsSelectEl) {
      this.modelsSelectEl.addEventListener('sl-change', this.boundHandleSelectionChange);
    }
  }

  disconnectedCallback() {
    if (this.modelsSelectEl) {
      this.modelsSelectEl.removeEventListener('sl-change', this.boundHandleSelectionChange);
    }
    if (this.thinkingDropdownEl) {
      this.thinkingDropdownEl.removeEventListener('sl-show', this.boundHandleThinkingDropdownShow);
      this.thinkingDropdownEl.removeEventListener('sl-hide', this.boundHandleThinkingDropdownHide);
    }
    if (this.thinkingMenuEl) {
      this.thinkingMenuEl.removeEventListener('sl-select', this.boundHandleThinkingLevelChange);
    }
    this.cancelRecording();
    this.clearElapsedTimer();
  }

  setModelsSelectElement(selectEl: HTMLSelectElement | undefined) {
    if (this.modelsSelectEl === selectEl) return;

    this.modelsSelectEl?.removeEventListener('sl-change', this.boundHandleSelectionChange);
    this.modelsSelectEl = selectEl as HTMLSelectElement;
    this.modelsSelectEl?.addEventListener('sl-change', this.boundHandleSelectionChange);
  }

  setThinkingDropdownElement(dropdown: HTMLElement | undefined) {
    if (this.thinkingDropdownEl === dropdown) return;

    this.thinkingDropdownEl?.removeEventListener('sl-show', this.boundHandleThinkingDropdownShow);
    this.thinkingDropdownEl?.removeEventListener('sl-hide', this.boundHandleThinkingDropdownHide);
    this.thinkingDropdownEl = dropdown;
    this.thinkingDropdownEl?.addEventListener('sl-show', this.boundHandleThinkingDropdownShow);
    this.thinkingDropdownEl?.addEventListener('sl-hide', this.boundHandleThinkingDropdownHide);
  }

  setThinkingMenuElement(menu: HTMLElement | undefined) {
    if (this.thinkingMenuEl === menu) return;

    this.thinkingMenuEl?.removeEventListener('sl-select', this.boundHandleThinkingLevelChange);
    this.thinkingMenuEl = menu;
    this.thinkingMenuEl?.addEventListener('sl-select', this.boundHandleThinkingLevelChange);
  }

  handleSelectionChange(event: any) {
    let selectedValue: string = event.target.value;
    let model = this.models.find(m => m.model === selectedValue);

    if (model) this.modelSelectedEvent.emit(model);
  }

  isSendShortcut(event: KeyboardEvent): boolean {
    if (event.key !== 'Enter') return false;
    if (settingsState.sendMessageShortcut === 'ctrl_enter') {
      return event.ctrlKey || event.metaKey;
    }
    return !event.shiftKey;
  }

  sendPromptViaEnter(event: KeyboardEvent) {
    if (this.isSendShortcut(event)) {
      event.preventDefault();
      this.submitPrompt();
    }
  }

  sendPromptViaButton() {
    this.submitPrompt();
  }

  cancelGeneration() {
    this.cancelGenerationEvent.emit();
  }

  submitPrompt() {
    if (this.requestIsPending || this.isWritingAnswer || this.isCompacting || this.isTranscribing) return;

    // If currently recording, stop + transcribe + auto-send
    if (this.isListening) {
      this.handleSendWhileRecording();
      return;
    }

    const hasText = this.promptText.trim().length > 0;
    const hasFiles = this.attachedFiles && this.attachedFiles.length > 0;

    if (hasText || hasFiles) {
      this.promptEvent.emit({
        text: this.promptText.trim(),
        files: this.attachedFiles || [],
      });

      this.promptText = '';

      if (this.textAreaEl) {
        this.textAreaEl.value = '';
      }

      this.attachedFiles = [];
      this.resetFileInput();
      this.resetTextareaHeight();
    }
  }

  handleInputChange(e: any) {
    this.promptText = e.target.value;
    this.resizeTextarea();
  }

  handleThinkingLevelChange(event: Event) {
    const selectedLevel = (event as CustomEvent<{ item?: { value?: string } }>).detail?.item?.value;
    if (selectedLevel !== 'off' && selectedLevel !== 'low' && selectedLevel !== 'medium' && selectedLevel !== 'high') return;

    this.thinkLevelEvent.emit(selectedLevel);
  }

  resetTextareaHeight() {
    if (!this.textAreaEl) return;
    this.textAreaEl.style.height = 'auto';
  }

  resizeTextarea() {
    if (!this.textAreaEl) return;
    this.textAreaEl.style.height = 'auto';
    this.textAreaEl.style.height = `${this.textAreaEl.scrollHeight}px`;
  }

  //#region Dictation / Recording Functions

  formatElapsedTime(ms: number): string {
    const totalSeconds = Math.floor(ms / 1000);
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return `${minutes}:${seconds.toString().padStart(2, '0')}`;
  }

  startElapsedTimer() {
    this.clearElapsedTimer();
    this.elapsedRecordingTime = '0:00';
    this.elapsedTimerInterval = setInterval(() => {
      this.elapsedRecordingTime = this.formatElapsedTime(audioRecorderService.getElapsedTime());
    }, 500);
  }

  clearElapsedTimer() {
    if (this.elapsedTimerInterval) {
      clearInterval(this.elapsedTimerInterval);
      this.elapsedTimerInterval = null;
    }
  }

  cancelRecording() {
    audioRecorderService.cancelRecording();
    this.isListening = false;
    this.usesBrowserSpeechRecognition = false;
    this.isTranscribing = false;
    this.clearElapsedTimer();
  }

  @Listen('keydown', { target: 'document' })
  handleDocumentKeyDown(event: KeyboardEvent) {
    if (this.isListening && this.isSendShortcut(event)) {
      event.preventDefault();
      this.handleSendWhileRecording();
    }
  }

  async toggleMicrophone() {
    if (this.isListening) {
      // Stop recording, transcribe, and insert text for review
      await this.finishRecordingAndTranscribe(false);
      return;
    }

    // Save any existing text in the textarea
    this.basePromptText = this.promptText ? this.promptText.trim() : '';

    let usingBrowserSpeechRecognition = false;
    try {
      usingBrowserSpeechRecognition = await this.shouldUseBrowserSpeechRecognition();
      if (usingBrowserSpeechRecognition) {
        audioRecorderService.startBrowserSpeechRecognition();
        this.usesBrowserSpeechRecognition = true;
        this.isListening = true;
        this.startElapsedTimer();
        return;
      }

      await audioRecorderService.startRecording();
      if (audioRecorderService.isRecording) {
        this.usesBrowserSpeechRecognition = false;
        this.isListening = true;
        this.startElapsedTimer();
      }
    } catch (err: any) {
      if (usingBrowserSpeechRecognition) {
        Alert.error(`Speech recognition error: ${err?.message || 'Unknown error'}`);
      }
      audioRecorderService.cancelRecording();
      this.isListening = false;
      this.usesBrowserSpeechRecognition = false;
    }
  }

  private async shouldUseBrowserSpeechRecognition(): Promise<boolean> {
    if (!audioRecorderService.isBrowserSpeechRecognitionAvailable()) return false;

    const status = await audioRecorderService.getStatus();
    if (!status.backendOnline) return true;

    try {
      const models = await audioRecorderService.getModels();
      return !models.some(model => model.id === settingsState.transcriptionModel && model.installed);
    } catch (err: any) {
      Alert.error(`Unable to check local Whisper models. Using browser speech recognition instead: ${err?.message || 'Unknown error'}`);
      return true;
    }
  }

  handleCancelRecording() {
    this.cancelRecording();
    // Restore any text that was typed before clicking mic
    this.promptText = this.basePromptText || '';
  }

  async handleSendWhileRecording() {
    // Stop recording, transcribe, and auto-submit
    await this.finishRecordingAndTranscribe(true);
  }

  async finishRecordingAndTranscribe(autoSend: boolean) {
    if (!this.isListening) return;

    this.pendingSendAfterTranscribe = autoSend;
    this.isListening = false;
    this.isTranscribing = true;
    this.clearElapsedTimer();

    try {
      let transcript: string;
      if (this.usesBrowserSpeechRecognition) {
        transcript = await audioRecorderService.stopBrowserSpeechRecognition();
      } else {
        const audioBlob = await audioRecorderService.stopRecording();
        transcript = await audioRecorderService.transcribeAudio(audioBlob);
      }
      const cleanTranscript = transcript.trim();

      // Merge with any pre-existing text
      if (this.basePromptText && cleanTranscript) {
        this.promptText = `${this.basePromptText} ${cleanTranscript}`;
      } else if (cleanTranscript) {
        this.promptText = cleanTranscript;
      }

      this.isTranscribing = false;
      this.usesBrowserSpeechRecognition = false;

      if (this.pendingSendAfterTranscribe && (this.promptText.trim() || (this.attachedFiles && this.attachedFiles.length > 0))) {
        this.submitPrompt();
      } else {
        requestAnimationFrame(() => this.resizeTextarea());
      }
    } catch (err: any) {
      Alert.error(`Transcription failed: ${err?.message || 'Unknown error'}`);
      this.isTranscribing = false;
      this.usesBrowserSpeechRecognition = false;
    }

    this.pendingSendAfterTranscribe = false;
  }

  //#endregion

  //#region Attachment Functions

  @Listen('dragover', { target: 'document', passive: false })
  handleDocumentDragOver(event: DragEvent) {
    event.preventDefault();
  }

  @Listen('drop', { target: 'document', passive: false })
  handleDocumentDrop(event: DragEvent) {
    event.preventDefault();

    const files = Array.from(event.dataTransfer?.files || []);
    if (files.length > 0) {
      this.processDroppedFiles(files);
    }
  }

  private canAttachImages(): boolean {
    const hasVision = this.selectedModel?.capabilities?.includes('vision');
    return Boolean(hasVision || settingsState.imageGenEnabled || settingsState.upscalerEnabled);
  }

  private validateAndAddFiles(files: File[]) {
    const currentCount = this.attachedFiles?.length || 0;

    if (currentCount + files.length > MAX_FILES_LIMIT) {
      Alert.error(`You can only attach up to ${MAX_FILES_LIMIT} files at once.`);
      return;
    }

    const allowImages = this.canAttachImages();
    const allow3dModels = Boolean(settingsState.printingEnabled);
    const validFiles: File[] = [];
    const existingFiles = this.attachedFiles || [];

    for (const file of files) {
      if (file.size === 0) {
        Alert.error(`"${file.name}" is empty and cannot be attached.`);
        continue;
      }

      if (!attachmentService.isAcceptedFile(file, { allowImages, allow3dModels })) {
        if (attachmentService.isImageFile(file)) {
          Alert.error(`"${file.name}" cannot be attached because the selected model does not support vision and image tools are disabled.`);
        } else if (attachmentService.isModel3dFile(file)) {
          Alert.error(`"${file.name}" cannot be attached because 3D Printing is disabled. Enable it in Settings → 3D Printing.`);
        } else {
          const ext = attachmentService.getFileExtension(file.name);
          const label = ext ? `".${ext}"` : 'This';
          Alert.error(`${label} file format is not supported yet. Supported: PDF, DOCX/ODT/RTF, CSV/TSV/Excel/ODS/Parquet/SQLite, PPTX/ODP, EPUB, EML/MBOX, ZIP/TAR/GZ, audio/video, notebooks, plain text, JSON/YAML/XML/TOML, and source code${allow3dModels ? ', plus 3D models (STL/3MF/OBJ/GLB)' : ''}.`);
        }
        continue;
      }

      const maxBytes = getMaxFileSizeBytes(file.name);
      if (file.size > maxBytes) {
        const limitLabel = maxBytes === MAX_FILE_SIZE_MB * 1024 * 1024 ? `${MAX_FILE_SIZE_MB}MB` : formatBytes(maxBytes);
        Alert.error(`"${file.name}" exceeds the ${limitLabel} size limit.`);
        continue;
      }

      const isDuplicate = [...existingFiles, ...validFiles].some(existingFile => existingFile.name === file.name && existingFile.size === file.size);

      if (isDuplicate) {
        Alert.error(`"${file.name}" is already attached.`);
        continue;
      }

      validFiles.push(file);
    }

    if (validFiles.length > 0) {
      this.attachedFiles = [...existingFiles, ...validFiles];
    }
  }

  processDroppedFiles(files: File[]) {
    this.validateAndAddFiles(files);
  }

  onAttachFiles = () => {
    this.fileInputEl?.click();
  };

  onFilesSelected = (e: Event) => {
    const input = e.target as HTMLInputElement;
    const newFiles = Array.from(input.files ?? []);
    this.validateAndAddFiles(newFiles);
    this.resetFileInput();
  };

  resetFileInput() {
    if (this.fileInputEl) {
      this.fileInputEl.value = '';
    }
  }

  handleRemoveFile(event: CustomEvent<File>) {
    const fileToRemove = event.detail;
    this.attachedFiles = this.attachedFiles.filter(file => file !== fileToRemove);
  }

  handlePaste(event: ClipboardEvent) {
    const files = Array.from(event.clipboardData?.files || []).filter(file => file.type.startsWith('image/'));
    if (files.length === 0) return;

    const hasVision = this.selectedModel?.capabilities?.includes('vision');
    if (!hasVision && !settingsState.imageGenEnabled && !settingsState.upscalerEnabled) return;

    event.preventDefault();
    this.processDroppedFiles(files);
  }

  //#endregion

  private getModelMeta(model?: OllamaModel): string {
    if (!model) return '';
    if (isCloudModelName(model.model, model)) {
      void cloudPricingState.pricingMap;
      const rate = cloudPricingService.resolvePricingForModel(model.model);
      return rate ? formatRateCompact(rate) : '';
    }
    return model.formattedSize || '';
  }

  render() {
    const hasHistory = this.isLoadingConversation || (this.chatHistory && this.chatHistory.length > 0);
    const canAttachImages = this.canAttachImages();
    const allowedExtensions = settingsState.printingEnabled
      ? [...ACCEPTED_FILE_EXTENSIONS, ...MODEL_3D_FILE_EXTENSIONS]
      : ACCEPTED_FILE_EXTENSIONS;
    const baseString = allowedExtensions.map(ext => `.${ext}`).join(',');
    const acceptedFileTypes = canAttachImages ? `image/*,${baseString}` : baseString;
    const isRecordingOrTranscribing = this.isListening || this.isTranscribing;
    const hasModels = Boolean(this.models?.length);
    const selectedModelMeta = this.getModelMeta(this.selectedModel);

    return (
      <div
        class={{
          'wrapper': true,
          'at-bottom': hasHistory,
          'inline': this.inline,
        }}
      >
        {!this.inline && (
          <localmind-welcome
            chatHistory={this.chatHistory}
            attachedFiles={this.attachedFiles}
            isTemporary={this.isTemporary}
            hideWelcome={this.isLoadingConversation}
          ></localmind-welcome>
        )}
        <localmind-attached-files files={this.attachedFiles} onRemoveFileEvent={e => this.handleRemoveFile(e)}></localmind-attached-files>
        <div class={{ 'input-wrapper': true, 'temporary': this.isTemporary }}>
          {/* Idle / Normal State: Show textarea */}
          {!isRecordingOrTranscribing && (
            <textarea
              ref={el => (this.textAreaEl = el as HTMLTextAreaElement)}
              class="input-header"
              placeholder="Ask anything"
              value={this.promptText}
              rows={1}
              onInput={e => this.handleInputChange(e)}
              onKeyDown={e => this.sendPromptViaEnter(e)}
              onPaste={e => this.handlePaste(e)}
            ></textarea>
          )}

          {/* Listening State: Show waveform visualizer + timer */}
          {this.isListening && (
            <div class="recording-area">
              {this.usesBrowserSpeechRecognition ? (
                <span class="browser-listening-label">Listening with browser speech recognition...</span>
              ) : (
                <localmind-audio-visualizer analyser={audioRecorderService.getAnalyserNode()} isActive={this.isListening}></localmind-audio-visualizer>
              )}
              <span class="recording-timer">{this.elapsedRecordingTime}</span>
            </div>
          )}

          {/* Transcribing State: Show spinner */}
          {this.isTranscribing && (
            <div class="transcribing-area">
              <sl-spinner class="transcribing-spinner"></sl-spinner>
              <span class="transcribing-label">Transcribing...</span>
            </div>
          )}

          <div class="input-footer">
            <div class="input-footer-left">
              {!isRecordingOrTranscribing && (
                [
                  <sl-tooltip content="Attach file" placement="top">
                    <sl-icon-button name="paperclip" label="Attach file" onClick={this.onAttachFiles}></sl-icon-button>
                  </sl-tooltip>,
                  this.selectedModel?.capabilities?.includes('thinking') && (
                    <sl-dropdown
                      class="thinking-level-dropdown"
                      placement="top-start"
                      hoist
                      ref={(el: HTMLElement | undefined) => this.setThinkingDropdownElement(el as HTMLElement | undefined)}
                    >
                      <sl-tooltip slot="trigger" content="Thinking Level" placement="top" disabled={this.isThinkingMenuOpen}>
                        <button
                          type="button"
                          class="thinking-level-trigger"
                          aria-label={`Thinking level: ${this.thinkingLevel}`}
                          aria-haspopup="menu"
                        >
                          <sl-icon name="mortarboard-fill" aria-hidden="true"></sl-icon>
                          <span>{this.thinkingLevel.charAt(0).toUpperCase() + this.thinkingLevel.slice(1)}</span>
                          <sl-icon class="thinking-level-chevron" name="chevron-down" aria-hidden="true"></sl-icon>
                        </button>
                      </sl-tooltip>
                      <sl-menu ref={(el: HTMLElement | undefined) => this.setThinkingMenuElement(el as HTMLElement | undefined)}>
                        {(['off', 'low', 'medium', 'high'] as ThinkingLevel[]).map(level => (
                          <sl-menu-item value={level}>
                            {level.charAt(0).toUpperCase() + level.slice(1)}
                            {this.thinkingLevel === level && <sl-icon slot="suffix" name="check2"></sl-icon>}
                          </sl-menu-item>
                        ))}
                      </sl-menu>
                    </sl-dropdown>
                  ),
                  <input type="file" accept={acceptedFileTypes} multiple hidden ref={el => (this.fileInputEl = el as HTMLInputElement)} onChange={this.onFilesSelected} />,
                ]
              )}
            </div>
            <div class="input-footer-right">
              {!isRecordingOrTranscribing && [
                settingsState.showCloudPrivacyBadge && this.selectedModel && isCloudModelName(this.selectedModel.model, this.selectedModel) ? (
                  <sl-tooltip
                    content={
                      settingsState.blockLocalToolsOnCloud
                        ? 'Cloud model — messages leave your device. Local memory, system info, and file tools are blocked.'
                        : 'Cloud model — messages and attached context leave your device. You can block local tools in Settings → Cloud.'
                    }
                    placement="top"
                  >
                    <span class="cloud-privacy-badge" aria-label="Cloud model privacy notice">
                      <sl-icon name={settingsState.blockLocalToolsOnCloud ? 'shield-lock' : 'cloud-arrow-up'} aria-hidden="true"></sl-icon>
                    </span>
                  </sl-tooltip>
                ) : null,
                <localmind-cost-indicator
                  messages={this.chatHistory || []}
                  selectedModel={this.selectedModel}
                  contextWindow={settingsState.contextWindow}
                  draftText={this.promptText}
                  attachedFiles={this.attachedFiles || []}
                  projectSources={this.projectSources || []}
                ></localmind-cost-indicator>,
                <localmind-context-indicator
                  messages={this.chatHistory || []}
                  selectedModel={this.selectedModel}
                  contextWindow={settingsState.contextWindow}
                  draftText={this.promptText}
                  attachedFiles={this.attachedFiles || []}
                  projectSources={this.projectSources || []}
                  isBusy={this.requestIsPending || this.isWritingAnswer}
                  isCompacting={this.isCompacting}
                ></localmind-context-indicator>,
                <sl-select filled class="models-dropdown" disabled={!this.ollamaRunning} value={this.selectedModel?.model} ref={(el: any) => this.setModelsSelectElement(el as HTMLSelectElement | undefined)} placement="top" hoist>
                  <div slot="prefix" class="selected-value-display">
                    <span class="selected-name">{this.selectedModel?.model || (this.ollamaRunning && !hasModels ? 'No models installed.' : 'Choose a model')}</span>
                    {selectedModelMeta && <span class="selected-divider">|</span>}
                    {selectedModelMeta && <span class="selected-size">{selectedModelMeta}</span>}
                  </div>

                  {hasModels ? (
                    this.models.map((model: OllamaModel) => {
                      const optionMeta = this.getModelMeta(model);
                      return (
                        <sl-option key={model.model} value={model.model}>
                          <div class="dropdown-option">
                            <span>{model.model}</span>
                            {optionMeta && <span class="dropdown-option-size">{optionMeta}</span>}
                          </div>
                        </sl-option>
                      );
                    })
                  ) : (
                    <sl-option disabled>No models installed.</sl-option>
                  )}
                </sl-select>,
              ]}

              {/* Listening State: Cancel + Check (stop & transcribe) buttons */}
              {this.isListening && [
                <sl-tooltip content="Cancel recording" placement="top">
                  <sl-icon-button
                    class="cancel-recording-button"
                    name="x-lg"
                    label="Cancel recording"
                    onClick={() => this.handleCancelRecording()}
                  ></sl-icon-button>
                </sl-tooltip>,
                <sl-tooltip content="Done — transcribe" placement="top">
                  <sl-icon-button
                    class="done-recording-button"
                    name="check-lg"
                    label="Done recording"
                    onClick={() => this.toggleMicrophone()}
                  ></sl-icon-button>
                </sl-tooltip>,
              ]}

              {/* Mic button: shown when idle or transcribing (disabled while transcribing) */}
              {!this.isListening && (
                <sl-tooltip content="Use Microphone" placement="top">
                  <div class="search-toggle-wrapper">
                    <sl-icon-button
                      disabled={this.requestIsPending || this.isWritingAnswer || this.isCompacting || this.isTranscribing}
                      name="mic"
                      label="Use Microphone"
                      onClick={() => this.toggleMicrophone()}
                    ></sl-icon-button>
                  </div>
                </sl-tooltip>
              )}

              {/* Send button */}
              <sl-tooltip content={this.isWritingAnswer || this.isCompacting ? 'Cancel' : this.isListening ? 'Send recording' : 'Send'} placement="top">
                <sl-icon-button
                  class="send-button"
                  disabled={this.isTranscribing || (this.isWritingAnswer || this.isCompacting ? false : this.requestIsPending || !this.ollamaRunning)}
                  name={this.isWritingAnswer || this.isCompacting ? 'stop-fill' : 'send'}
                  label={this.isWritingAnswer || this.isCompacting ? 'Cancel' : 'Send'}
                  onClick={() => (this.isWritingAnswer || this.isCompacting ? this.cancelGeneration() : this.sendPromptViaButton())}
                ></sl-icon-button>
              </sl-tooltip>
            </div>
          </div>
        </div>
      </div>
    );
  }
}
