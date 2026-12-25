import { Component, Element, Event, EventEmitter, h, Listen, Method, Prop, State } from '@stencil/core';
import {
  conversationSearchService,
  formatSearchRelativeTime,
  HighlightSegment,
  SearchConversationResult,
  SearchConversationSelection,
} from '../../services/conversation-search.service';

@Component({
  tag: 'localmind-search-conversations-modal',
  styleUrl: 'localmind-search-conversations-modal.css',
  shadow: true,
})
export class LocalMindSearchConversationsModal {
  @Element() el!: HTMLElement;

  @Prop({ mutable: true, reflect: true }) open: boolean = false;

  @State() query: string = '';
  @State() results: SearchConversationResult[] = [];
  @State() totalMatches: number = 0;
  @State() totalConversations: number = 0;
  @State() isRecentList: boolean = true;
  @State() isIndexing: boolean = false;
  @State() selectedIndex: number = 0;
  @State() searchError: string | null = null;

  @Event({ bubbles: true, composed: true }) searchConversationSelected!: EventEmitter<SearchConversationSelection>;

  isMouseDownOnBackdrop: boolean = false;
  private searchInputEl?: HTMLInputElement;
  private activeSessionId: number = 0;
  private shouldScrollSelectedIntoView: boolean = false;
  private indexReady: boolean = false;

  @Method()
  async show() {
    const wasOpen = this.open;
    const sessionId = ++this.activeSessionId;
    this.open = true;
    this.searchError = null;
    this.shouldScrollSelectedIntoView = false;

    if (!wasOpen) {
      this.query = '';
      this.selectedIndex = 0;
    }

    this.focusInputSoon(wasOpen);
    await this.loadIndexAndSearch(sessionId, this.query);
  }

  @Method()
  async hide() {
    this.activeSessionId++;
    this.open = false;
    this.isIndexing = false;
    this.searchError = null;
    this.shouldScrollSelectedIntoView = false;
  }

  disconnectedCallback() {
    this.activeSessionId++;
  }

  componentDidRender() {
    if (this.shouldScrollSelectedIntoView && this.open) {
      this.shouldScrollSelectedIntoView = false;
      const selectedEl = this.el.shadowRoot?.querySelector<HTMLElement>(`#search-result-${this.selectedIndex}`);
      selectedEl?.scrollIntoView?.({ block: 'nearest' });
    }
  }

  private focusInputSoon(selectAll: boolean = false) {
    requestAnimationFrame(() => {
      if (!this.open || !this.searchInputEl) return;
      this.searchInputEl.focus();
      if (selectAll && this.searchInputEl.value) {
        this.searchInputEl.select();
      }
    });
  }

  private async loadIndexAndSearch(sessionId: number, _targetQuery: string) {
    if (conversationSearchService.isIndexFresh()) {
      this.indexReady = true;
      this.isIndexing = false;
      this.applySearchResponse(this.query);
      return;
    }

    this.indexReady = false;
    this.isIndexing = true;
    try {
      await conversationSearchService.ensureIndex();
      if (sessionId !== this.activeSessionId || !this.open) return;
      this.indexReady = true;
      this.applySearchResponse(this.query);
    } catch (error) {
      if (sessionId !== this.activeSessionId || !this.open) return;
      this.searchError = error instanceof Error ? error.message : 'Failed to search conversations.';
      this.results = [];
      this.totalMatches = 0;
    } finally {
      if (sessionId === this.activeSessionId) {
        this.isIndexing = false;
      }
    }
  }

  private applySearchResponse(rawQuery: string) {
    const response = conversationSearchService.searchSync(rawQuery);
    this.results = response.results;
    this.totalMatches = response.totalMatches;
    this.totalConversations = response.totalConversations;
    this.isRecentList = response.isRecentList;
    this.selectedIndex = response.results.length > 0 ? 0 : -1;
    this.shouldScrollSelectedIntoView = false;
  }

  private handleInput = (event: Event) => {
    const nextQuery = (event.target as HTMLInputElement).value;
    this.query = nextQuery;
    this.searchError = null;

    if (this.indexReady) {
      this.applySearchResponse(nextQuery);
    } else if (!this.isIndexing) {
      void this.loadIndexAndSearch(this.activeSessionId, nextQuery);
    }
  };

  private handleClear = () => {
    this.query = '';
    this.searchError = null;
    if (this.indexReady) {
      this.applySearchResponse('');
    }
    this.focusInputSoon();
  };

  private selectResult(result: SearchConversationResult) {
    if (!result) return;
    this.searchConversationSelected.emit({
      conversationId: result.conversationId,
      projectId: result.projectId,
      messageId: result.messageId,
      displayMessageId: result.displayMessageId,
      query: this.query.trim(),
    });
    void this.hide();
  }

  private moveSelection(delta: number) {
    if (this.results.length === 0) return;
    const lastIndex = this.results.length - 1;
    const current = this.selectedIndex < 0 ? 0 : this.selectedIndex;
    const next = Math.max(0, Math.min(lastIndex, current + delta));
    if (next !== this.selectedIndex) {
      this.selectedIndex = next;
      this.shouldScrollSelectedIntoView = true;
    }
  }

  @Listen('keydown', { target: 'window' })
  handleKeyDown(event: KeyboardEvent) {
    if (!this.open) return;

    if (event.key === 'Escape') {
      event.preventDefault();
      void this.hide();
      return;
    }

    if (event.key === 'ArrowDown') {
      event.preventDefault();
      this.moveSelection(1);
      return;
    }

    if (event.key === 'ArrowUp') {
      event.preventDefault();
      this.moveSelection(-1);
      return;
    }

    if (event.key === 'Enter' && this.results.length > 0 && this.selectedIndex >= 0 && this.selectedIndex < this.results.length) {
      // Allow clicking focused close/clear buttons via Enter naturally.
      const activeEl = this.el.shadowRoot?.activeElement;
      if (activeEl && activeEl.tagName === 'BUTTON' && activeEl.classList.contains('clear-btn')) {
        return;
      }
      if (activeEl && activeEl.tagName === 'SL-ICON-BUTTON') {
        return;
      }
      event.preventDefault();
      this.selectResult(this.results[this.selectedIndex]);
    }
  }

  handleMouseDown(event: MouseEvent) {
    this.isMouseDownOnBackdrop = (event.target as HTMLElement).classList.contains('backdrop');
  }

  handleMouseUp(event: MouseEvent) {
    if (this.isMouseDownOnBackdrop && (event.target as HTMLElement).classList.contains('backdrop')) {
      void this.hide();
    }
    this.isMouseDownOnBackdrop = false;
  }

  private getStatusText(): string {
    if (this.isIndexing) {
      return 'Searching chat history...';
    }
    if (this.searchError) {
      return this.searchError;
    }
    if (this.isRecentList) {
      if (this.totalConversations === 0) return 'No conversations yet';
      return this.totalConversations === 1 ? 'Recent conversation' : 'Recent conversations';
    }
    if (this.totalMatches === 0) {
      return 'No matching conversations';
    }
    if (this.totalMatches > this.results.length) {
      return `Showing top ${this.results.length} of ${this.totalMatches} matching conversations`;
    }
    return this.totalMatches === 1 ? 'Found 1 matching conversation' : `Found ${this.totalMatches} matching conversations`;
  }

  private renderHighlightedSegments(segments: HighlightSegment[]) {
    return segments.map(segment => (segment.highlight ? <mark class="match-highlight">{segment.text}</mark> : segment.text));
  }

  private renderResultCard(result: SearchConversationResult, index: number) {
    const isSelected = index === this.selectedIndex;
    const iconName = result.isCodeMatch ? 'code-slash' : 'chat-dots';

    return (
      <div
        id={`search-result-${index}`}
        key={result.conversationId}
        role="option"
        aria-selected={String(isSelected)}
        class={{ 'result-card': true, 'selected': isSelected, 'code-match': result.isCodeMatch }}
        onMouseEnter={() => {
          this.selectedIndex = index;
        }}
        onClick={() => this.selectResult(result)}
      >
        <div class="result-icon-box" aria-hidden="true">
          <sl-icon name={iconName}></sl-icon>
        </div>

        <div class="result-body">
          <div class="result-title" title={result.title}>
            {this.renderHighlightedSegments(result.titleSegments)}
          </div>

          <div class="result-meta">
            {result.projectName && (
              <span class="project-badge" title={`Project: ${result.projectName}`}>
                {this.renderHighlightedSegments(result.projectSegments)}
              </span>
            )}
            <span class="result-time">{formatSearchRelativeTime(result.updatedAt)}</span>
          </div>

          {result.snippetSegments.length > 0 && result.snippetRole && (
            <p class="result-snippet">
              <span class="snippet-role">{result.snippetRole}:</span> {this.renderHighlightedSegments(result.snippetSegments)}
            </p>
          )}
        </div>

        {isSelected && (
          <span class="open-hint" aria-hidden="true">
            ↵ Open
          </span>
        )}
      </div>
    );
  }

  render() {
    if (!this.open) return null;

    const activeDescendant = this.results.length > 0 && this.selectedIndex >= 0 ? `search-result-${this.selectedIndex}` : undefined;
    const trimmedQuery = this.query.trim();

    return (
      <div class="backdrop modal-backdrop-enter" onMouseDown={event => this.handleMouseDown(event)} onMouseUp={event => this.handleMouseUp(event)}>
        <section class="modal-card modal-surface-enter" role="dialog" aria-modal="true" aria-labelledby="search-conversations-title">
          <div class="modal-header">
            <div class="header-main">
              <div class="header-icon-box" aria-hidden="true">
                <sl-icon name="search"></sl-icon>
              </div>
              <div class="header-text">
                <h2 id="search-conversations-title">Search Conversations</h2>
                <p class="header-subtitle">Search your chat history</p>
              </div>
            </div>
            <sl-icon-button name="x-lg" label="Close" onClick={() => this.hide()}></sl-icon-button>
          </div>

          <div class="search-section">
            <div class="search-input-shell">
              <sl-icon name="search" class="search-input-icon" aria-hidden="true"></sl-icon>
              <input
                ref={el => (this.searchInputEl = el)}
                type="text"
                class="search-input"
                placeholder="Search in chats and projects..."
                value={this.query}
                onInput={this.handleInput}
                role="combobox"
                aria-expanded="true"
                aria-controls="search-conversations-results"
                aria-activedescendant={activeDescendant}
                aria-autocomplete="list"
                autocomplete="off"
                spellcheck={false}
              />
              {this.query.length > 0 && (
                <button type="button" class="clear-btn" aria-label="Clear search" onClick={this.handleClear}>
                  <sl-icon name="x-lg" aria-hidden="true"></sl-icon>
                </button>
              )}
            </div>

            <div class={{ 'status-line': true, 'error': Boolean(this.searchError) }} aria-live="polite">
              {this.isIndexing && <sl-spinner class="status-spinner"></sl-spinner>}
              <span>{this.getStatusText()}</span>
            </div>
          </div>

          <div class="results-container" id="search-conversations-results" role="listbox" aria-label="Conversation search results">
            {this.results.length > 0 ? (
              this.results.map((result, index) => this.renderResultCard(result, index))
            ) : !this.isIndexing && !this.searchError ? (
              <div class="empty-state">
                <div class="empty-icon-box" aria-hidden="true">
                  <sl-icon name={trimmedQuery ? 'search' : 'chat-dots'}></sl-icon>
                </div>
                <p class="empty-title">{trimmedQuery ? `No results for "${trimmedQuery}"` : 'No conversations yet'}</p>
                <p class="empty-subtitle">{trimmedQuery ? 'Try different keywords, fewer terms, or check your spelling.' : 'Start a conversation and it will appear here.'}</p>
              </div>
            ) : null}
          </div>
        </section>
      </div>
    );
  }
}
