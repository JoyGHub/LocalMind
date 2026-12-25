import { Component, h, State } from '@stencil/core';
import { settingsService, settingsState } from '../../../services/settings.service';
import { LocalMindSettings, WebSearchDepth, WebSearchTimeRange } from '../../../types/interfaces';

type WebSearchDefaults = Pick<
  LocalMindSettings,
  | 'webSearchIncludeAiAnswer'
  | 'webSearchDepth'
  | 'webSearchMaxResults'
  | 'webSearchTimeRange'
  | 'webSearchIncludeDomains'
  | 'webSearchExcludeDomains'
>;

type ResettableWebSearchDefault = keyof WebSearchDefaults;

const DEFAULT_INCLUDE_AI_ANSWER = true;
const DEFAULT_SEARCH_DEPTH: WebSearchDepth = 'basic';
const DEFAULT_MAX_RESULTS = 5;
const DEFAULT_TIME_RANGE: WebSearchTimeRange = 'any';
const DEFAULT_INCLUDE_DOMAINS = '';
const DEFAULT_EXCLUDE_DOMAINS = '';

@Component({
  tag: 'localmind-settings-web-search-defaults',
  styleUrl: 'localmind-settings-web-search-defaults.css',
  shadow: true,
})
export class LocalMindSettingsWebSearchDefaults {
  @State() formValues: WebSearchDefaults = {
    webSearchIncludeAiAnswer: settingsState.webSearchIncludeAiAnswer,
    webSearchDepth: settingsState.webSearchDepth,
    webSearchMaxResults: settingsState.webSearchMaxResults,
    webSearchTimeRange: settingsState.webSearchTimeRange,
    webSearchIncludeDomains: settingsState.webSearchIncludeDomains,
    webSearchExcludeDomains: settingsState.webSearchExcludeDomains,
  };

  private includeAnswerSwitchEl?: HTMLElement & { checked?: boolean };
  private depthSelectEl?: HTMLElement & { value?: string };
  private maxResultsSelectEl?: HTMLElement & { value?: string };
  private timeRangeSelectEl?: HTMLElement & { value?: string };
  private includeDomainsEl?: HTMLElement & { value?: string };
  private excludeDomainsEl?: HTMLElement & { value?: string };

  private boundHandleIncludeAnswerChange: EventListener = event =>
    this.update('webSearchIncludeAiAnswer', Boolean((event.target as HTMLInputElement).checked));
  private boundHandleDepthChange: EventListener = event => {
    const value = (event.target as HTMLSelectElement).value;
    if (value === 'basic' || value === 'advanced') this.update('webSearchDepth', value);
  };
  private boundHandleMaxResultsChange: EventListener = event => this.handleResultCountChange(event);
  private boundHandleTimeRangeChange: EventListener = event => {
    const value = (event.target as HTMLSelectElement).value;
    if (value === 'any' || value === 'day' || value === 'week' || value === 'month' || value === 'year') {
      this.update('webSearchTimeRange', value);
    }
  };
  private boundHandleIncludeDomainsInput: EventListener = event =>
    this.update('webSearchIncludeDomains', (event.target as HTMLTextAreaElement).value ?? '');
  private boundHandleExcludeDomainsInput: EventListener = event =>
    this.update('webSearchExcludeDomains', (event.target as HTMLTextAreaElement).value ?? '');

  private bindElementEvents(
    current: HTMLElement | undefined,
    next: HTMLElement | undefined,
    bindings: ReadonlyArray<[string, EventListener]>,
  ): HTMLElement | undefined {
    if (current === next) return current;
    for (const [eventName, handler] of bindings) {
      current?.removeEventListener(eventName, handler);
      next?.addEventListener(eventName, handler);
    }
    return next;
  }

  componentWillLoad() {
    this.syncFromSettings();
  }

  disconnectedCallback() {
    this.bindElementEvents(this.includeAnswerSwitchEl, undefined, [['sl-change', this.boundHandleIncludeAnswerChange]]);
    this.bindElementEvents(this.depthSelectEl, undefined, [['sl-change', this.boundHandleDepthChange]]);
    this.bindElementEvents(this.maxResultsSelectEl, undefined, [['sl-change', this.boundHandleMaxResultsChange]]);
    this.bindElementEvents(this.timeRangeSelectEl, undefined, [['sl-change', this.boundHandleTimeRangeChange]]);
    this.bindElementEvents(this.includeDomainsEl, undefined, [
      ['sl-input', this.boundHandleIncludeDomainsInput],
      ['sl-change', this.boundHandleIncludeDomainsInput],
    ]);
    this.bindElementEvents(this.excludeDomainsEl, undefined, [
      ['sl-input', this.boundHandleExcludeDomainsInput],
      ['sl-change', this.boundHandleExcludeDomainsInput],
    ]);
  }

  syncFromSettings() {
    this.formValues = {
      webSearchIncludeAiAnswer: settingsState.webSearchIncludeAiAnswer,
      webSearchDepth: settingsState.webSearchDepth,
      webSearchMaxResults: settingsState.webSearchMaxResults,
      webSearchTimeRange: settingsState.webSearchTimeRange,
      webSearchIncludeDomains: settingsState.webSearchIncludeDomains,
      webSearchExcludeDomains: settingsState.webSearchExcludeDomains,
    };
  }

  update<K extends keyof WebSearchDefaults & keyof LocalMindSettings>(key: K, value: LocalMindSettings[K]) {
    this.formValues = { ...this.formValues, [key]: value };
    settingsService.updateSetting(key, value);
  }

  handleResultCountChange(event: Event) {
    const value = Number((event.target as HTMLSelectElement).value);
    if ([3, 5, 8, 10].includes(value)) this.update('webSearchMaxResults', value);
  }

  private handleResetSetting(key: ResettableWebSearchDefault) {
    switch (key) {
      case 'webSearchIncludeAiAnswer':
        if (this.includeAnswerSwitchEl) this.includeAnswerSwitchEl.checked = DEFAULT_INCLUDE_AI_ANSWER;
        this.update('webSearchIncludeAiAnswer', DEFAULT_INCLUDE_AI_ANSWER);
        break;
      case 'webSearchDepth':
        if (this.depthSelectEl) this.depthSelectEl.value = DEFAULT_SEARCH_DEPTH;
        this.update('webSearchDepth', DEFAULT_SEARCH_DEPTH);
        break;
      case 'webSearchMaxResults':
        if (this.maxResultsSelectEl) this.maxResultsSelectEl.value = String(DEFAULT_MAX_RESULTS);
        this.update('webSearchMaxResults', DEFAULT_MAX_RESULTS);
        break;
      case 'webSearchTimeRange':
        if (this.timeRangeSelectEl) this.timeRangeSelectEl.value = DEFAULT_TIME_RANGE;
        this.update('webSearchTimeRange', DEFAULT_TIME_RANGE);
        break;
      case 'webSearchIncludeDomains':
        if (this.includeDomainsEl) this.includeDomainsEl.value = DEFAULT_INCLUDE_DOMAINS;
        this.update('webSearchIncludeDomains', DEFAULT_INCLUDE_DOMAINS);
        break;
      case 'webSearchExcludeDomains':
        if (this.excludeDomainsEl) this.excludeDomainsEl.value = DEFAULT_EXCLUDE_DOMAINS;
        this.update('webSearchExcludeDomains', DEFAULT_EXCLUDE_DOMAINS);
        break;
    }
  }

  private renderResetButton(key: ResettableWebSearchDefault) {
    return (
      <div class="reset-btn-slot">
        <sl-tooltip content="Reset to Default" placement="bottom">
          <sl-icon-button
            name="arrow-counterclockwise"
            label="Reset to Default"
            class="reset-default-btn"
            onClick={(event: MouseEvent) => {
              this.handleResetSetting(key);
              (event.currentTarget as HTMLElement | null)?.blur?.();
            }}
          ></sl-icon-button>
        </sl-tooltip>
      </div>
    );
  }

  render() {
    return (
      <div class="defaults-section">
        <div class="settings-subsection-header">Defaults</div>
        <div class="settings-grid">
          <div class="setting-row">
            <div class="setting-card">
              <div class="setting-info">
                <div class="setting-title">Direct AI answer</div>
                <div class="setting-description">Include a provider-generated summary when supported.</div>
              </div>
              <div class="setting-control switch-control">
                <sl-switch
                  checked={this.formValues.webSearchIncludeAiAnswer}
                  aria-label="Direct AI answer"
                  ref={(el: any) =>
                    (this.includeAnswerSwitchEl = this.bindElementEvents(this.includeAnswerSwitchEl, el as HTMLElement | undefined, [
                      ['sl-change', this.boundHandleIncludeAnswerChange],
                    ]) as (HTMLElement & { checked?: boolean }) | undefined)
                  }
                ></sl-switch>
              </div>
            </div>
            {this.renderResetButton('webSearchIncludeAiAnswer')}
          </div>

          <div class="setting-row">
            <div class="setting-card">
              <div class="setting-info">
                <div class="setting-title">Search depth</div>
                <div class="setting-description">Balance speed against deeper snippet extraction.</div>
              </div>
              <div class="setting-control">
                <sl-select
                  id="web-search-depth"
                  class="param-select"
                  placement="bottom"
                  aria-label="Search depth"
                  value={this.formValues.webSearchDepth}
                  ref={(el: any) =>
                    (this.depthSelectEl = this.bindElementEvents(this.depthSelectEl, el as HTMLElement | undefined, [['sl-change', this.boundHandleDepthChange]]) as
                      | (HTMLElement & { value?: string })
                      | undefined)
                  }
                >
                  <sl-option value="basic">Basic (Faster)</sl-option>
                  <sl-option value="advanced">Advanced (Deeper snippets)</sl-option>
                </sl-select>
              </div>
            </div>
            {this.renderResetButton('webSearchDepth')}
          </div>

          <div class="setting-row">
            <div class="setting-card">
              <div class="setting-info">
                <div class="setting-title">Max results</div>
                <div class="setting-description">Number of results returned per search.</div>
              </div>
              <div class="setting-control">
                <sl-select
                  id="web-search-result-count"
                  class="param-select"
                  placement="bottom"
                  aria-label="Max results"
                  value={String(this.formValues.webSearchMaxResults)}
                  ref={(el: any) =>
                    (this.maxResultsSelectEl = this.bindElementEvents(this.maxResultsSelectEl, el as HTMLElement | undefined, [
                      ['sl-change', this.boundHandleMaxResultsChange],
                    ]) as (HTMLElement & { value?: string }) | undefined)
                  }
                >
                  <sl-option value="3">3 results</sl-option>
                  <sl-option value="5">5 results (Recommended)</sl-option>
                  <sl-option value="8">8 results</sl-option>
                  <sl-option value="10">10 results (Max)</sl-option>
                </sl-select>
              </div>
            </div>
            {this.renderResetButton('webSearchMaxResults')}
          </div>

          <div class="setting-row">
            <div class="setting-card">
              <div class="setting-info">
                <div class="setting-title">Time range</div>
                <div class="setting-description">Restrict results to a recent time window.</div>
              </div>
              <div class="setting-control">
                <sl-select
                  id="web-search-time-range"
                  class="param-select"
                  placement="bottom"
                  aria-label="Time range"
                  value={this.formValues.webSearchTimeRange}
                  ref={(el: any) =>
                    (this.timeRangeSelectEl = this.bindElementEvents(this.timeRangeSelectEl, el as HTMLElement | undefined, [['sl-change', this.boundHandleTimeRangeChange]]) as
                      | (HTMLElement & { value?: string })
                      | undefined)
                  }
                >
                  <sl-option value="any">Any time</sl-option>
                  <sl-option value="day">Past 24 hours</sl-option>
                  <sl-option value="week">Past week</sl-option>
                  <sl-option value="month">Past month</sl-option>
                  <sl-option value="year">Past year</sl-option>
                </sl-select>
              </div>
            </div>
            {this.renderResetButton('webSearchTimeRange')}
          </div>
        </div>

        <div class="settings-subsection-header">Domain Filters</div>
        <div class="settings-grid">
          <div class="setting-row">
            <div class="setting-card">
              <div class="setting-info">
                <div class="setting-title">Include domains</div>
                <div class="setting-description">Only search these domains (comma-separated).</div>
              </div>
              <div class="setting-control">
                <sl-textarea
                  id="web-search-include-domains"
                  class="param-textarea"
                  rows={2}
                  resize="none"
                  aria-label="Include domains"
                  placeholder="docs.python.org, developer.mozilla.org"
                  value={this.formValues.webSearchIncludeDomains}
                  ref={(el: any) =>
                    (this.includeDomainsEl = this.bindElementEvents(this.includeDomainsEl, el as HTMLElement | undefined, [
                      ['sl-input', this.boundHandleIncludeDomainsInput],
                      ['sl-change', this.boundHandleIncludeDomainsInput],
                    ]) as (HTMLElement & { value?: string }) | undefined)
                  }
                ></sl-textarea>
              </div>
            </div>
            {this.renderResetButton('webSearchIncludeDomains')}
          </div>

          <div class="setting-row">
            <div class="setting-card">
              <div class="setting-info">
                <div class="setting-title">Exclude domains</div>
                <div class="setting-description">Skip results from these domains (comma-separated).</div>
              </div>
              <div class="setting-control">
                <sl-textarea
                  id="web-search-exclude-domains"
                  class="param-textarea"
                  rows={2}
                  resize="none"
                  aria-label="Exclude domains"
                  placeholder="pinterest.com, quora.com"
                  value={this.formValues.webSearchExcludeDomains}
                  ref={(el: any) =>
                    (this.excludeDomainsEl = this.bindElementEvents(this.excludeDomainsEl, el as HTMLElement | undefined, [
                      ['sl-input', this.boundHandleExcludeDomainsInput],
                      ['sl-change', this.boundHandleExcludeDomainsInput],
                    ]) as (HTMLElement & { value?: string }) | undefined)
                  }
                ></sl-textarea>
              </div>
            </div>
            {this.renderResetButton('webSearchExcludeDomains')}
          </div>
        </div>
      </div>
    );
  }
}
