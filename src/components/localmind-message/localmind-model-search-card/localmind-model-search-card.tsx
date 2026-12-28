import { Component, h, Prop, State, Watch } from '@stencil/core';
import type { Model3DSearchAttachment, Model3DSearchResultItem } from '../../../types/interfaces';

const PAGE_SIZE = 12;

function safeHttpsUrl(raw?: string): string | null {
  if (!raw || typeof raw !== 'string') return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:') return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

function formatSourceLabel(item: Model3DSearchResultItem): string {
  if (item.source === 'printables') return 'Printables';
  if (item.source === 'thingiverse') return 'Thingiverse';
  return item.sourceDomain || 'Web';
}

function getSearchResultSignature(result?: Model3DSearchAttachment): string {
  if (!result || !Array.isArray(result.results)) return '';
  return `${result.query || ''}::${result.results.map(item => item.pageUrl).join('|')}`;
}

@Component({
  tag: 'localmind-model-search-card',
  styleUrl: 'localmind-model-search-card.css',
  shadow: true,
})
export class LocalMindModelSearchCard {
  @Prop() searchResult!: Model3DSearchAttachment;
  @State() failedThumbs: Set<string> = new Set();
  @State() currentPage = 1;

  private lastResultSignature = '';

  componentWillLoad() {
    this.lastResultSignature = getSearchResultSignature(this.searchResult);
  }

  @Watch('searchResult')
  handleSearchResultChange(next: Model3DSearchAttachment) {
    const nextSignature = getSearchResultSignature(next);
    if (nextSignature === this.lastResultSignature) return;
    this.lastResultSignature = nextSignature;
    const totalPages = Math.max(1, Math.ceil((next?.results?.length ?? 0) / PAGE_SIZE));
    if (this.currentPage > totalPages) {
      this.currentPage = totalPages;
    } else if (this.currentPage < 1) {
      this.currentPage = 1;
    }
  }

  private markThumbFailed(url: string) {
    if (this.failedThumbs.has(url)) return;
    const next = new Set(this.failedThumbs);
    next.add(url);
    this.failedThumbs = next;
  }

  render() {
    if (!this.searchResult || !Array.isArray(this.searchResult.results) || this.searchResult.results.length === 0) {
      return null;
    }

    const { query, results, sourcesUsed, warnings } = this.searchResult;
    const derivedSources: string[] = [];
    for (const item of results) {
      if (item.source && !derivedSources.includes(item.source)) {
        derivedSources.push(item.source);
      }
    }
    const displayedSources = derivedSources.length > 0 ? derivedSources : sourcesUsed || [];
    const totalPages = Math.max(1, Math.ceil(results.length / PAGE_SIZE));
    const safePage = Math.min(Math.max(1, this.currentPage), totalPages);
    const startIdx = (safePage - 1) * PAGE_SIZE;
    const pageItems = results.slice(startIdx, startIdx + PAGE_SIZE);

    return (
      <section class="search-card" aria-label={`3D model search results for ${query}`}>
        <div class="search-header">
          <div class="search-title-group">
            <div class="search-icon-badge" aria-hidden="true">
              <sl-icon name="box"></sl-icon>
            </div>
            <div class="search-meta">
              <h3 class="search-title">3D Models: “{query}”</h3>
              <span class="search-subtitle">
                {results.length} {results.length === 1 ? 'result' : 'results'}
                {displayedSources.length ? ` · via ${displayedSources.join(', ')}` : ''}
              </span>
            </div>
          </div>
        </div>

        {warnings && warnings.length > 0 && (
          <div class="search-warning" role="status">
            <sl-icon name="exclamation-triangle" aria-hidden="true"></sl-icon>
            <span>{warnings[0]}</span>
          </div>
        )}

        <div class="models-grid">
          {pageItems.map((item, idx) => {
            const href = safeHttpsUrl(item.pageUrl);
            const thumb = safeHttpsUrl(item.thumbnailUrl);
            const showThumb = Boolean(thumb && !this.failedThumbs.has(thumb));

            return (
              <a
                key={`${item.pageUrl}-${idx}`}
                class="result-item"
                href={href || undefined}
                target="_blank"
                rel="noopener noreferrer"
                {...({ referrerpolicy: 'no-referrer' } as any)}
              >
                <div class="result-thumb">
                  {showThumb ? (
                    <img
                      src={thumb!}
                      alt={item.title}
                      loading="lazy"
                      {...({ referrerpolicy: 'no-referrer' } as any)}
                      onError={() => this.markThumbFailed(thumb!)}
                    />
                  ) : (
                    <div class="thumb-placeholder" aria-hidden="true">
                      <sl-icon name="box"></sl-icon>
                    </div>
                  )}
                </div>

                <div class="result-body">
                  <div class="result-title" title={item.title}>
                    {item.title}
                  </div>
                  <div class="result-author">{item.author}</div>

                  <div class="result-footer">
                    <span class="source-badge">{formatSourceLabel(item)}</span>
                    {(typeof item.downloads === 'number' || typeof item.likes === 'number') && (
                      <span class="stats-text">
                        {typeof item.downloads === 'number' ? `${item.downloads.toLocaleString('en-US')} dl` : ''}
                        {typeof item.downloads === 'number' && typeof item.likes === 'number' ? ' · ' : ''}
                        {typeof item.likes === 'number' ? `♥ ${item.likes.toLocaleString('en-US')}` : ''}
                      </span>
                    )}
                  </div>
                </div>
              </a>
            );
          })}
        </div>

        {totalPages > 1 && (
          <div class="pagination-bar" aria-label="Search results pagination">
            <sl-button
              size="small"
              variant="default"
              disabled={safePage <= 1}
              onClick={() => (this.currentPage = Math.max(1, safePage - 1))}
            >
              Previous
            </sl-button>
            <span class="pagination-info">
              Page {safePage} of {totalPages}
            </span>
            <sl-button
              size="small"
              variant="default"
              disabled={safePage >= totalPages}
              onClick={() => (this.currentPage = Math.min(totalPages, safePage + 1))}
            >
              Next
            </sl-button>
          </div>
        )}
      </section>
    );
  }
}
