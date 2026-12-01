import { Component, h, State } from '@stencil/core';
import { settingsService, settingsState } from '../../../services/settings.service';
import { LocalMindSettings } from '../../../types/interfaces';

type WebSearchDefaults = Pick<
  LocalMindSettings,
  | 'webSearchEnabledByDefault'
  | 'webSearchIncludeAiAnswer'
  | 'webSearchDepth'
  | 'webSearchMaxResults'
  | 'webSearchTimeRange'
  | 'webSearchIncludeDomains'
  | 'webSearchExcludeDomains'
>;

@Component({
  tag: 'localmind-settings-web-search-defaults',
  styleUrl: 'localmind-settings-web-search-defaults.css',
  shadow: true,
})
export class LocalMindSettingsWebSearchDefaults {
  @State() formValues: WebSearchDefaults = {
    webSearchEnabledByDefault: settingsState.webSearchEnabledByDefault,
    webSearchIncludeAiAnswer: settingsState.webSearchIncludeAiAnswer,
    webSearchDepth: settingsState.webSearchDepth,
    webSearchMaxResults: settingsState.webSearchMaxResults,
    webSearchTimeRange: settingsState.webSearchTimeRange,
    webSearchIncludeDomains: settingsState.webSearchIncludeDomains,
    webSearchExcludeDomains: settingsState.webSearchExcludeDomains,
  };

  private defaultSwitchEl?: HTMLElement;
  private includeAnswerSwitchEl?: HTMLElement;
  private depthSelectEl?: HTMLElement;
  private maxResultsSelectEl?: HTMLElement;
  private timeRangeSelectEl?: HTMLElement;
  private includeDomainsEl?: HTMLElement;
  private excludeDomainsEl?: HTMLElement;
  private boundHandleDefaultChange: EventListener = event => this.update('webSearchEnabledByDefault', Boolean((event.target as HTMLInputElement).checked));
  private boundHandleIncludeAnswerChange: EventListener = event => this.update('webSearchIncludeAiAnswer', Boolean((event.target as HTMLInputElement).checked));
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
    this.update('webSearchIncludeDomains', (event.target as HTMLTextAreaElement).value);
  private boundHandleExcludeDomainsInput: EventListener = event =>
    this.update('webSearchExcludeDomains', (event.target as HTMLTextAreaElement).value);

  private bindElementEvent(
    current: HTMLElement | undefined,
    next: HTMLElement | undefined,
    eventName: string,
    handler: EventListener,
  ): HTMLElement | undefined {
    if (current === next) return current;
    current?.removeEventListener(eventName, handler);
    next?.addEventListener(eventName, handler);
    return next;
  }

  componentWillLoad() {
    this.syncFromSettings();
  }

  disconnectedCallback() {
    this.defaultSwitchEl?.removeEventListener('sl-change', this.boundHandleDefaultChange);
    this.includeAnswerSwitchEl?.removeEventListener('sl-change', this.boundHandleIncludeAnswerChange);
    this.depthSelectEl?.removeEventListener('sl-change', this.boundHandleDepthChange);
    this.maxResultsSelectEl?.removeEventListener('sl-change', this.boundHandleMaxResultsChange);
    this.timeRangeSelectEl?.removeEventListener('sl-change', this.boundHandleTimeRangeChange);
    this.includeDomainsEl?.removeEventListener('sl-input', this.boundHandleIncludeDomainsInput);
    this.excludeDomainsEl?.removeEventListener('sl-input', this.boundHandleExcludeDomainsInput);
  }

  syncFromSettings() {
    this.formValues = {
      webSearchEnabledByDefault: settingsState.webSearchEnabledByDefault,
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

  render() {
    return (
      <div class="settings-grid">
        <div class="setting-card toggle-card">
          <div class="setting-info">
            <div class="setting-title">Enable Web Search by Default</div>
            <div class="setting-description">Turn on the Web Search toggle when a new chat starts.</div>
          </div>
          <sl-switch
            checked={this.formValues.webSearchEnabledByDefault}
            ref={(el: any) =>
              (this.defaultSwitchEl = this.bindElementEvent(
                this.defaultSwitchEl,
                el as HTMLElement | undefined,
                'sl-change',
                this.boundHandleDefaultChange,
              ))
            }
          ></sl-switch>
        </div>

        <div class="setting-card toggle-card">
          <div class="setting-info">
            <div class="setting-title">Include Direct AI Answer</div>
            <div class="setting-description">Include a concise provider-generated answer when the selected service supports it.</div>
          </div>
          <sl-switch
            checked={this.formValues.webSearchIncludeAiAnswer}
            ref={(el: any) =>
              (this.includeAnswerSwitchEl = this.bindElementEvent(
                this.includeAnswerSwitchEl,
                el as HTMLElement | undefined,
                'sl-change',
                this.boundHandleIncludeAnswerChange,
              ))
            }
          ></sl-switch>
        </div>

        <div class="setting-card">
          <div class="setting-info">
            <div class="setting-title">Default Search Options</div>
            <div class="setting-description">Set result count and recency for searches; depth is used by providers that support it.</div>
          </div>
          <div class="options-row">
            <div class="field-group">
              <label htmlFor="web-search-depth">Search Depth</label>
              <sl-select
                id="web-search-depth"
                value={this.formValues.webSearchDepth}
                hoist
                ref={(el: any) =>
                  (this.depthSelectEl = this.bindElementEvent(
                    this.depthSelectEl,
                    el as HTMLElement | undefined,
                    'sl-change',
                    this.boundHandleDepthChange,
                  ))
                }
              >
                <sl-option value="basic">Basic (Faster)</sl-option>
                <sl-option value="advanced">Advanced (Deeper snippets)</sl-option>
              </sl-select>
            </div>

            <div class="field-group">
              <label htmlFor="web-search-result-count">Max Results</label>
              <sl-select
                id="web-search-result-count"
                value={String(this.formValues.webSearchMaxResults)}
                hoist
                ref={(el: any) =>
                  (this.maxResultsSelectEl = this.bindElementEvent(
                    this.maxResultsSelectEl,
                    el as HTMLElement | undefined,
                    'sl-change',
                    this.boundHandleMaxResultsChange,
                  ))
                }
              >
                <sl-option value="3">3 results</sl-option>
                <sl-option value="5">5 results (Default)</sl-option>
                <sl-option value="8">8 results</sl-option>
                <sl-option value="10">10 results (Max)</sl-option>
              </sl-select>
            </div>

            <div class="field-group">
              <label htmlFor="web-search-time-range">Time Range</label>
              <sl-select
                id="web-search-time-range"
                value={this.formValues.webSearchTimeRange}
                hoist
                ref={(el: any) =>
                  (this.timeRangeSelectEl = this.bindElementEvent(
                    this.timeRangeSelectEl,
                    el as HTMLElement | undefined,
                    'sl-change',
                    this.boundHandleTimeRangeChange,
                  ))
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
        </div>

        <div class="setting-card">
          <div class="setting-info">
            <div class="setting-title">Domain Filters</div>
            <div class="setting-description">Optionally restrict or exclude domains (comma-separated).</div>
          </div>
          <div class="domains-grid">
            <div class="field-group">
              <label htmlFor="web-search-include-domains">Include Domains</label>
              <sl-textarea
                id="web-search-include-domains"
                rows={2}
                resize="none"
                placeholder="e.g., docs.python.org, developer.mozilla.org"
                value={this.formValues.webSearchIncludeDomains}
                ref={(el: any) =>
                  (this.includeDomainsEl = this.bindElementEvent(
                    this.includeDomainsEl,
                    el as HTMLElement | undefined,
                    'sl-input',
                    this.boundHandleIncludeDomainsInput,
                  ))
                }
              ></sl-textarea>
            </div>

            <div class="field-group">
              <label htmlFor="web-search-exclude-domains">Exclude Domains</label>
              <sl-textarea
                id="web-search-exclude-domains"
                rows={2}
                resize="none"
                placeholder="e.g., pinterest.com, quora.com"
                value={this.formValues.webSearchExcludeDomains}
                ref={(el: any) =>
                  (this.excludeDomainsEl = this.bindElementEvent(
                    this.excludeDomainsEl,
                    el as HTMLElement | undefined,
                    'sl-input',
                    this.boundHandleExcludeDomainsInput,
                  ))
                }
              ></sl-textarea>
            </div>
          </div>
        </div>
      </div>
    );
  }
}
