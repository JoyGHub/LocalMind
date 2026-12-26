import { Component, Element, Event, EventEmitter, h, Prop, State, Watch } from '@stencil/core';
import type { ChartAttachment, ChartSeries, ChartType } from '../../../types/interfaces';
import { getActiveEffectiveTheme, themeService, type EffectiveTheme } from '../../../services/theme.service';
import {
  buildChartComputedSummary,
  chartAttachmentToCsv,
  chartAttachmentToTable,
  computeBoxplotStats,
  computeFunnelSteps,
  computeHeatmapRange,
  computeHistogramBins,
  computeKdeCurve,
  computeLinearRegression,
  computeNiceScale,
  computeWaterfallSteps,
  formatAxisTick,
  formatChartValue,
  getChartTypeLabel,
  getHeatmapCellColor,
  getSeriesColor,
} from '../../../utils/chart-stats';
import {
  downloadTextFile,
  exportSvgElementAsPng,
  exportSvgElementAsSvg,
  sanitizeExportFileName,
} from '../../../utils/chart-svg';

interface TooltipState {
  x: number;
  y: number;
  title: string;
  rows: Array<{ color?: string; label: string; value: string }>;
}

function buildSmoothPath(points: Array<{ x: number; y: number }>): string {
  if (points.length === 0) return '';
  if (points.length === 1) return `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
  if (points.length === 2) {
    return `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)} L ${points[1].x.toFixed(1)} ${points[1].y.toFixed(1)}`;
  }
  let d = `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[Math.max(0, i - 1)];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[Math.min(points.length - 1, i + 2)];
    const cp1x = p1.x + (p2.x - p0.x) / 6;
    const cp1y = p1.y + (p2.y - p0.y) / 6;
    const cp2x = p2.x - (p3.x - p1.x) / 6;
    const cp2y = p2.y - (p3.y - p1.y) / 6;
    d += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
  }
  return d;
}

function buildPolylinePath(points: Array<{ x: number; y: number }>, smooth: boolean): string {
  if (smooth) return buildSmoothPath(points);
  return points
    .map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
    .join(' ');
}

function truncateLabel(text: string, maxLen = 16): string {
  const s = String(text ?? '');
  return s.length > maxLen ? `${s.slice(0, maxLen - 1)}…` : s;
}

function describeArcSlice(
  cx: number,
  cy: number,
  outerR: number,
  innerR: number,
  startAngle: number,
  endAngle: number,
): string {
  const sweep = endAngle - startAngle;
  if (sweep >= Math.PI * 2 - 1e-4) {
    // Full circle fallback using two semicircles
    const outerPath =
      `M ${cx} ${cy - outerR} ` +
      `A ${outerR} ${outerR} 0 1 1 ${cx} ${cy + outerR} ` +
      `A ${outerR} ${outerR} 0 1 1 ${cx} ${cy - outerR} Z`;
    if (innerR <= 0) return outerPath;
    const innerPath =
      `M ${cx} ${cy - innerR} ` +
      `A ${innerR} ${innerR} 0 1 0 ${cx} ${cy + innerR} ` +
      `A ${innerR} ${innerR} 0 1 0 ${cx} ${cy - innerR} Z`;
    return `${outerPath} ${innerPath}`;
  }

  const largeArc = sweep > Math.PI ? 1 : 0;
  const x1 = cx + outerR * Math.cos(startAngle);
  const y1 = cy + outerR * Math.sin(startAngle);
  const x2 = cx + outerR * Math.cos(endAngle);
  const y2 = cy + outerR * Math.sin(endAngle);

  if (innerR <= 0) {
    return `M ${cx.toFixed(2)} ${cy.toFixed(2)} L ${x1.toFixed(2)} ${y1.toFixed(2)} A ${outerR.toFixed(2)} ${outerR.toFixed(2)} 0 ${largeArc} 1 ${x2.toFixed(2)} ${y2.toFixed(2)} Z`;
  }

  const ix1 = cx + innerR * Math.cos(endAngle);
  const iy1 = cy + innerR * Math.sin(endAngle);
  const ix2 = cx + innerR * Math.cos(startAngle);
  const iy2 = cy + innerR * Math.sin(startAngle);

  return [
    `M ${x1.toFixed(2)} ${y1.toFixed(2)}`,
    `A ${outerR.toFixed(2)} ${outerR.toFixed(2)} 0 ${largeArc} 1 ${x2.toFixed(2)} ${y2.toFixed(2)}`,
    `L ${ix1.toFixed(2)} ${iy1.toFixed(2)}`,
    `A ${innerR.toFixed(2)} ${innerR.toFixed(2)} 0 ${largeArc} 0 ${ix2.toFixed(2)} ${iy2.toFixed(2)}`,
    'Z',
  ].join(' ');
}

@Component({
  tag: 'localmind-chart-card',
  styleUrl: 'localmind-chart-card.css',
  shadow: true,
})
export class LocalMindChartCard {
  @Element() el!: HTMLElement;
  @Prop() chart!: ChartAttachment;
  @Prop() fullscreen: boolean = false;

  @State() activeTheme: EffectiveTheme = getActiveEffectiveTheme();
  @State() viewMode: 'chart' | 'data' = 'chart';
  @State() hiddenSeries: Set<string> = new Set();
  @State() overrideStacked?: boolean;
  @State() overridePieStyle?: 'pie' | 'donut';
  @State() overrideShowKde?: boolean;
  @State() overrideShowTrendline?: boolean;
  @State() hoveredKey: string | null = null;
  @State() tooltip: TooltipState | null = null;
  @State() stageWidth: number = 680;
  @State() copiedCsv: boolean = false;

  @Event({ bubbles: true, composed: true }) fullscreenChartRequested!: EventEmitter<{ chart: ChartAttachment }>;
  @Event() closeFullscreen!: EventEmitter<void>;

  private svgEl?: SVGSVGElement;
  private stageEl?: HTMLDivElement;
  private resizeObserver?: ResizeObserver;
  private unsubscribeTheme?: () => void;
  private copyTimer: ReturnType<typeof setTimeout> | null = null;
  private isDisconnected = false;

  componentWillLoad() {
    this.isDisconnected = false;
    this.resetOverrides();
  }

  componentDidLoad() {
    this.unsubscribeTheme = themeService.subscribe(theme => {
      if (this.activeTheme !== theme) {
        this.activeTheme = theme;
      }
    });
    this.observeStageSize();
  }

  disconnectedCallback() {
    this.isDisconnected = true;
    this.unsubscribeTheme?.();
    this.unsubscribeTheme = undefined;
    this.resizeObserver?.disconnect();
    this.resizeObserver = undefined;
    if (this.copyTimer !== null) {
      clearTimeout(this.copyTimer);
      this.copyTimer = null;
    }
  }

  @Watch('chart')
  handleChartChange(next: ChartAttachment | undefined, prev: ChartAttachment | undefined) {
    if (!next) return;
    if (!prev || next.id !== prev.id) {
      this.viewMode = 'chart';
      this.hiddenSeries = new Set();
      this.hoveredKey = null;
      this.tooltip = null;
      this.resetOverrides();
    }
  }

  private resetOverrides() {
    this.overrideStacked = undefined;
    this.overridePieStyle = undefined;
    this.overrideShowKde = undefined;
    this.overrideShowTrendline = undefined;
  }

  private observeStageSize() {
    if (!this.stageEl || typeof ResizeObserver === 'undefined') return;
    this.resizeObserver?.disconnect();
    const updateWidth = () => {
      if (!this.stageEl || this.isDisconnected) return;
      const w = Math.round(this.stageEl.clientWidth);
      if (w > 180 && Math.abs(w - this.stageWidth) >= 4) {
        this.stageWidth = w;
      }
    };
    updateWidth();
    this.resizeObserver = new ResizeObserver(updateWidth);
    this.resizeObserver.observe(this.stageEl);
  }

  private get effectiveChartType(): ChartType {
    if (this.overridePieStyle && (this.chart.chartType === 'pie' || this.chart.chartType === 'donut')) {
      return this.overridePieStyle;
    }
    return this.chart.chartType;
  }

  private get isStacked(): boolean {
    return this.overrideStacked !== undefined ? this.overrideStacked : Boolean(this.chart.stacked);
  }

  private get isShowKde(): boolean {
    return this.overrideShowKde !== undefined ? this.overrideShowKde : Boolean(this.chart.showKde);
  }

  private get isShowTrendline(): boolean {
    return this.overrideShowTrendline !== undefined ? this.overrideShowTrendline : Boolean(this.chart.showTrendline);
  }

  private toggleSeriesVisibility = (key: string) => {
    const next = new Set(this.hiddenSeries);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    this.hiddenSeries = next;
    this.tooltip = null;
  };

  private fmtPrimary = (val: number | null | undefined, compact = false) =>
    formatChartValue(val, {
      format: this.chart.valueFormat,
      currencySymbol: this.chart.currencySymbol,
      unit: this.chart.unit,
      compact,
    });

  private fmtSecondary = (val: number | null | undefined, compact = false) =>
    formatChartValue(val, {
      format: this.chart.y2ValueFormat ?? this.chart.valueFormat,
      currencySymbol: this.chart.currencySymbol,
      unit: this.chart.y2Unit,
      compact,
    });

  private showTooltipFromEvent = (event: MouseEvent, title: string, rows: TooltipState['rows'], hoverKey?: string) => {
    if (!this.stageEl) return;
    const rect = this.stageEl.getBoundingClientRect();
    const relX = event.clientX - rect.left;
    const relY = event.clientY - rect.top;
    this.hoveredKey = hoverKey ?? null;
    this.tooltip = { x: relX, y: relY, title, rows };
  };

  private clearTooltip = () => {
    this.hoveredKey = null;
    this.tooltip = null;
  };

  private handleDownloadSvg = () => {
    if (!this.svgEl || !this.chart) return;
    exportSvgElementAsSvg(this.svgEl, this.chart.title, this.activeTheme);
  };

  private handleDownloadPng = () => {
    if (!this.svgEl || !this.chart) return;
    void exportSvgElementAsPng(this.svgEl, this.chart.title, this.activeTheme, 2);
  };

  private handleDownloadCsv = () => {
    if (!this.chart) return;
    const csv = chartAttachmentToCsv(this.chart);
    if (!csv) return;
    downloadTextFile(csv, sanitizeExportFileName(this.chart.title, 'csv'), 'text/csv;charset=utf-8');
  };

  private handleCopyCsv = async () => {
    if (!this.chart) return;
    const csv = chartAttachmentToCsv(this.chart);
    if (!csv) return;
    try {
      await navigator.clipboard.writeText(csv);
      if (this.isDisconnected) return;
      this.copiedCsv = true;
      if (this.copyTimer !== null) clearTimeout(this.copyTimer);
      this.copyTimer = setTimeout(() => {
        this.copyTimer = null;
        if (!this.isDisconnected) this.copiedCsv = false;
      }, 1800);
    } catch {
      // Ignore clipboard errors
    }
  };

  private handleOpenFullscreen = () => {
    if (!this.chart) return;
    this.fullscreenChartRequested.emit({ chart: this.chart });
  };

  private getSvgHeight(): number {
    if (this.fullscreen) return 520;
    const ct = this.effectiveChartType;
    if (ct === 'horizontal_bar') {
      const count = this.chart.categories?.length ?? 5;
      return Math.max(260, Math.min(480, count * 42 + 88));
    }
    if (ct === 'heatmap') {
      const rows = this.chart.heatmap?.yLabels.length ?? 5;
      return Math.max(260, Math.min(460, rows * 38 + 100));
    }
    if (ct === 'funnel') {
      const count = this.chart.slices?.length ?? 4;
      return Math.max(260, Math.min(420, count * 52 + 64));
    }
    return 340;
  }

  // ---------------------------------------------------------------------------
  // Chart Type Renderers
  // ---------------------------------------------------------------------------

  private renderCartesianChart(width: number, height: number) {
    const categories = this.chart.categories ?? [];
    const allSeries = this.chart.series ?? [];
    const visibleSeries = allSeries.filter(s => !this.hiddenSeries.has(s.name));
    const ct = this.effectiveChartType;
    const isHoriz = ct === 'horizontal_bar';
    const hasRightAxis = !isHoriz && visibleSeries.some(s => s.yAxis === 'right');

    const pad = {
      top: 24,
      right: hasRightAxis ? 68 : 24,
      bottom: this.chart.xLabel ? 56 : 42,
      left: isHoriz ? Math.min(160, Math.max(82, Math.max(...categories.map(c => c.length)) * 7.2 + 16)) : 64,
    };
    const plotW = Math.max(120, width - pad.left - pad.right);
    const plotH = Math.max(120, height - pad.top - pad.bottom);

    const leftSeries = visibleSeries.filter(s => s.yAxis !== 'right');
    const rightSeries = visibleSeries.filter(s => s.yAxis === 'right');

    const computeSeriesExtent = (seriesList: ChartSeries[], stack: boolean): [number, number] => {
      if (seriesList.length === 0) return [0, 1];
      let min = Infinity;
      let max = -Infinity;
      if (stack) {
        for (let i = 0; i < categories.length; i++) {
          let posSum = 0;
          let negSum = 0;
          for (const s of seriesList) {
            const v = s.data[i];
            if (typeof v === 'number' && Number.isFinite(v)) {
              if (v >= 0) posSum += v;
              else negSum += v;
            }
          }
          if (posSum > max) max = posSum;
          if (negSum < min) min = negSum;
        }
      } else {
        for (const s of seriesList) {
          for (const v of s.data) {
            if (typeof v === 'number' && Number.isFinite(v)) {
              if (v < min) min = v;
              if (v > max) max = v;
            }
          }
        }
      }
      if (!Number.isFinite(min)) return [0, 1];
      return [min, max];
    };

    const includeZeroLeft = ct === 'bar' || ct === 'horizontal_bar' || ct === 'combo' || this.isStacked;
    const [lMin, lMax] = computeSeriesExtent(leftSeries.length > 0 ? leftSeries : visibleSeries, this.isStacked && ct !== 'line');
    const leftScale = computeNiceScale(lMin, lMax, { includeZero: includeZeroLeft, targetTicks: 5, paddingRatio: includeZeroLeft ? 0.04 : 0.08 });

    const [rMin, rMax] = hasRightAxis ? computeSeriesExtent(rightSeries, false) : [0, 1];
    const rightScale = hasRightAxis ? computeNiceScale(rMin, rMax, { includeZero: false, targetTicks: 5, paddingRatio: 0.08 }) : null;

    if (isHoriz) {
      const xOf = (val: number) => pad.left + ((val - leftScale.min) / Math.max(1e-9, leftScale.max - leftScale.min)) * plotW;
      const zeroX = xOf(0);
      const bandH = plotH / Math.max(1, categories.length);
      const barPad = Math.max(4, bandH * 0.18);

      return (
        <g>
          {/* Vertical gridlines */}
          {this.chart.showGrid !== false &&
            leftScale.ticks.map(t => {
              const x = xOf(t);
              return (
                <g key={`gx-${t}`}>
                  <line x1={x} y1={pad.top} x2={x} y2={pad.top + plotH} class="chart-grid-line" />
                  <text x={x} y={pad.top + plotH + 18} text-anchor="middle" class="chart-tick-label">
                    {formatAxisTick(t, { format: this.chart.valueFormat, currencySymbol: this.chart.currencySymbol, unit: this.chart.unit })}
                  </text>
                </g>
              );
            })}
          <line x1={zeroX} y1={pad.top} x2={zeroX} y2={pad.top + plotH} class="chart-axis-line" />

          {/* Bars */}
          {categories.map((cat, catIdx) => {
            const yBandTop = pad.top + catIdx * bandH;
            const yCenter = yBandTop + bandH * 0.5;
            const usableH = Math.max(6, bandH - barPad * 2);
            let posAcc = 0;
            let negAcc = 0;

            return (
              <g key={`hcat-${catIdx}`}>
                <text x={pad.left - 10} y={yCenter + 4} text-anchor="end" class="chart-tick-label">
                  {truncateLabel(cat, 22)}
                </text>
                {visibleSeries.map((s, sIdx) => {
                  const raw = s.data[catIdx];
                  if (typeof raw !== 'number' || !Number.isFinite(raw)) return null;
                  const origIdx = allSeries.indexOf(s);
                  const color = getSeriesColor(origIdx, this.activeTheme, s.color);
                  let xStart: number;
                  let xEnd: number;
                  let rectY: number;
                  let rectH: number;

                  if (this.isStacked) {
                    const base = raw >= 0 ? posAcc : negAcc;
                    const next = base + raw;
                    if (raw >= 0) posAcc = next;
                    else negAcc = next;
                    xStart = Math.min(xOf(base), xOf(next));
                    xEnd = Math.max(xOf(base), xOf(next));
                    rectY = yBandTop + barPad;
                    rectH = usableH;
                  } else {
                    const subH = usableH / Math.max(1, visibleSeries.length);
                    xStart = Math.min(zeroX, xOf(raw));
                    xEnd = Math.max(zeroX, xOf(raw));
                    rectY = yBandTop + barPad + sIdx * subH + 1;
                    rectH = Math.max(4, subH - 2);
                  }

                  const key = `hbar-${catIdx}-${s.name}`;
                  const isHovered = this.hoveredKey === key;

                  return (
                    <g key={key}>
                      <rect
                        x={xStart}
                        y={rectY}
                        width={Math.max(1.5, xEnd - xStart)}
                        height={rectH}
                        rx={3}
                        fill={color}
                        opacity={isHovered ? 1 : 0.88}
                        class="chart-bar-rect"
                        onMouseMove={e =>
                          this.showTooltipFromEvent(
                            e,
                            cat,
                            [{ color, label: s.name, value: this.fmtPrimary(raw) }],
                            key,
                          )
                        }
                        onMouseLeave={this.clearTooltip}
                      />
                      {this.chart.showValues && !this.isStacked && (
                        <text
                          x={raw >= 0 ? xEnd + 6 : xStart - 6}
                          y={rectY + rectH * 0.5 + 3.5}
                          text-anchor={raw >= 0 ? 'start' : 'end'}
                          class="chart-value-label"
                        >
                          {this.fmtPrimary(raw, true)}
                        </text>
                      )}
                    </g>
                  );
                })}
              </g>
            );
          })}
          {this.chart.yLabel && (
            <text x={pad.left + plotW * 0.5} y={height - 10} text-anchor="middle" class="chart-axis-title">
              {this.chart.yLabel}
            </text>
          )}
        </g>
      );
    }

    // Vertical Cartesian (bar, line, area, combo)
    const yLeft = (val: number) =>
      pad.top + plotH - ((val - leftScale.min) / Math.max(1e-9, leftScale.max - leftScale.min)) * plotH;
    const yRight = (val: number) =>
      rightScale
        ? pad.top + plotH - ((val - rightScale.min) / Math.max(1e-9, rightScale.max - rightScale.min)) * plotH
        : yLeft(val);
    const yOf = (val: number, axis?: 'left' | 'right') => (axis === 'right' && rightScale ? yRight(val) : yLeft(val));

    const zeroY = yLeft(Math.max(leftScale.min, Math.min(leftScale.max, 0)));
    const catCount = Math.max(1, categories.length);
    const bandW = plotW / catCount;
    const xCenter = (idx: number) =>
      ct === 'line' || ct === 'area'
        ? catCount === 1
          ? pad.left + plotW * 0.5
          : pad.left + (idx / (catCount - 1)) * plotW
        : pad.left + (idx + 0.5) * bandW;

    const barSeries = visibleSeries.filter(s =>
      ct === 'bar' ? true : ct === 'combo' ? (s.type ?? 'bar') === 'bar' : false,
    );
    const lineAreaSeries = visibleSeries.filter(s =>
      ct === 'line' || ct === 'area' ? true : ct === 'combo' ? s.type === 'line' || s.type === 'area' : false,
    );

    // Thin out X labels if there are many categories
    const maxLabels = Math.max(2, Math.floor(plotW / 68));
    const labelStep = Math.max(1, Math.ceil(catCount / maxLabels));

    // Precompute stacked baselines for area charts
    const areaBaseBySeries = new Map<string, number[]>();
    const areaTopBySeries = new Map<string, number[]>();
    if (ct === 'area' && this.isStacked) {
      const running = new Array(catCount).fill(0);
      for (const s of lineAreaSeries) {
        const bases = [...running];
        const tops = running.map((acc, i) => acc + (typeof s.data[i] === 'number' && Number.isFinite(s.data[i]) ? (s.data[i] as number) : 0));
        areaBaseBySeries.set(s.name, bases);
        areaTopBySeries.set(s.name, tops);
        for (let i = 0; i < catCount; i++) running[i] = tops[i];
      }
    }

    return (
      <g>
        <defs>
          {lineAreaSeries.map(s => {
            const origIdx = allSeries.indexOf(s);
            const color = getSeriesColor(origIdx, this.activeTheme, s.color);
            return (
              <linearGradient key={`grad-${origIdx}`} id={`area-grad-${this.chart.id}-${origIdx}`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stop-color={color} stop-opacity="0.34" />
                <stop offset="100%" stop-color={color} stop-opacity="0.03" />
              </linearGradient>
            );
          })}
        </defs>

        {/* Horizontal gridlines + Left Y ticks */}
        {leftScale.ticks.map(t => {
          const y = yLeft(t);
          return (
            <g key={`gy-${t}`}>
              {this.chart.showGrid !== false && (
                <line x1={pad.left} y1={y} x2={pad.left + plotW} y2={y} class="chart-grid-line" />
              )}
              <text x={pad.left - 10} y={y + 3.5} text-anchor="end" class="chart-tick-label">
                {formatAxisTick(t, { format: this.chart.valueFormat, currencySymbol: this.chart.currencySymbol, unit: this.chart.unit })}
              </text>
            </g>
          );
        })}

        {/* Right Y ticks (combo / dual axis) */}
        {rightScale &&
          rightScale.ticks.map(t => {
            const y = yRight(t);
            return (
              <text key={`gy2-${t}`} x={pad.left + plotW + 10} y={y + 3.5} text-anchor="start" class="chart-tick-label">
                {formatAxisTick(t, {
                  format: this.chart.y2ValueFormat ?? this.chart.valueFormat,
                  currencySymbol: this.chart.currencySymbol,
                  unit: this.chart.y2Unit,
                })}
              </text>
            );
          })}

        {/* Axes */}
        <line x1={pad.left} y1={pad.top} x2={pad.left} y2={pad.top + plotH} class="chart-axis-line" />
        <line x1={pad.left} y1={zeroY} x2={pad.left + plotW} y2={zeroY} class="chart-axis-line" />

        {/* X ticks */}
        {categories.map((cat, idx) => {
          if (idx % labelStep !== 0 && idx !== catCount - 1) return null;
          return (
            <text key={`xt-${idx}`} x={xCenter(idx)} y={pad.top + plotH + 18} text-anchor="middle" class="chart-tick-label">
              {truncateLabel(cat, 14)}
            </text>
          );
        })}

        {/* Reference lines */}
        {(this.chart.referenceLines ?? []).map((ref, idx) => {
          if (ref.axis === 'y' || ref.axis === 'y2') {
            const num = Number(ref.value);
            if (!Number.isFinite(num)) return null;
            const y = yOf(num, ref.axis === 'y2' ? 'right' : 'left');
            if (y < pad.top - 4 || y > pad.top + plotH + 4) return null;
            const color = ref.color || 'var(--lm-status-warning)';
            return (
              <g key={`ref-${idx}`}>
                <line x1={pad.left} y1={y} x2={pad.left + plotW} y2={y} stroke={color} stroke-width="1.5" stroke-dasharray="5 4" />
                {ref.label && (
                  <text x={pad.left + plotW - 4} y={y - 5} text-anchor="end" fill={color} class="chart-ref-label">
                    {ref.label}
                  </text>
                )}
              </g>
            );
          }
          return null;
        })}

        {/* Bar series */}
        {barSeries.length > 0 &&
          categories.map((cat, catIdx) => {
            const groupW = Math.max(8, bandW * 0.72);
            const groupLeft = pad.left + catIdx * bandW + (bandW - groupW) * 0.5;
            let posAcc = 0;
            let negAcc = 0;

            return (
              <g key={`bcat-${catIdx}`}>
                {barSeries.map((s, sIdx) => {
                  const raw = s.data[catIdx];
                  if (typeof raw !== 'number' || !Number.isFinite(raw)) return null;
                  const origIdx = allSeries.indexOf(s);
                  const color = getSeriesColor(origIdx, this.activeTheme, s.color);
                  let rectX: number;
                  let rectW: number;
                  let yTop: number;
                  let yBot: number;

                  if (this.isStacked) {
                    const base = raw >= 0 ? posAcc : negAcc;
                    const next = base + raw;
                    if (raw >= 0) posAcc = next;
                    else negAcc = next;
                    rectX = groupLeft;
                    rectW = groupW;
                    yTop = Math.min(yLeft(base), yLeft(next));
                    yBot = Math.max(yLeft(base), yLeft(next));
                  } else {
                    const subW = groupW / Math.max(1, barSeries.length);
                    rectX = groupLeft + sIdx * subW + 1;
                    rectW = Math.max(3, subW - 2);
                    yTop = Math.min(yLeft(0), yLeft(raw));
                    yBot = Math.max(yLeft(0), yLeft(raw));
                  }

                  const key = `bar-${catIdx}-${s.name}`;
                  const isHovered = this.hoveredKey === key;

                  return (
                    <g key={key}>
                      <rect
                        x={rectX}
                        y={yTop}
                        width={rectW}
                        height={Math.max(1.5, yBot - yTop)}
                        rx={3}
                        fill={color}
                        opacity={isHovered ? 1 : 0.88}
                        class="chart-bar-rect"
                        onMouseMove={e =>
                          this.showTooltipFromEvent(
                            e,
                            cat,
                            visibleSeries
                              .filter(vs => typeof vs.data[catIdx] === 'number')
                              .map(vs => ({
                                color: getSeriesColor(allSeries.indexOf(vs), this.activeTheme, vs.color),
                                label: vs.name,
                                value: vs.yAxis === 'right' ? this.fmtSecondary(vs.data[catIdx]) : this.fmtPrimary(vs.data[catIdx]),
                              })),
                            key,
                          )
                        }
                        onMouseLeave={this.clearTooltip}
                      />
                      {this.chart.showValues && !this.isStacked && (
                        <text
                          x={rectX + rectW * 0.5}
                          y={raw >= 0 ? yTop - 5 : yBot + 12}
                          text-anchor="middle"
                          class="chart-value-label"
                        >
                          {this.fmtPrimary(raw, true)}
                        </text>
                      )}
                    </g>
                  );
                })}
              </g>
            );
          })}

        {/* Line & Area series */}
        {lineAreaSeries.map(s => {
          const origIdx = allSeries.indexOf(s);
          const color = getSeriesColor(origIdx, this.activeTheme, s.color);
          const isArea = ct === 'area' || s.type === 'area';
          const stackedBases = areaBaseBySeries.get(s.name);
          const stackedTops = areaTopBySeries.get(s.name);

          // Split into contiguous non-null segments
          const segments: Array<Array<{ x: number; y: number; baseY: number; idx: number; val: number }>> = [];
          let curr: Array<{ x: number; y: number; baseY: number; idx: number; val: number }> = [];
          for (let i = 0; i < catCount; i++) {
            const v = s.data[i];
            if (typeof v !== 'number' || !Number.isFinite(v)) {
              if (curr.length > 0) {
                segments.push(curr);
                curr = [];
              }
              continue;
            }
            const topVal = stackedTops ? stackedTops[i] : v;
            const baseVal = stackedBases ? stackedBases[i] : Math.max(leftScale.min, Math.min(leftScale.max, 0));
            curr.push({
              x: xCenter(i),
              y: yOf(topVal, s.yAxis),
              baseY: yOf(baseVal, s.yAxis),
              idx: i,
              val: v,
            });
          }
          if (curr.length > 0) segments.push(curr);

          return (
            <g key={`line-${s.name}`}>
              {segments.map((seg, segIdx) => {
                const linePath = buildPolylinePath(seg, Boolean(this.chart.smooth));
                const areaPath =
                  isArea && seg.length >= 2
                    ? `${linePath} L ${seg[seg.length - 1].x.toFixed(1)} ${seg[seg.length - 1].baseY.toFixed(1)} ` +
                      seg
                        .slice()
                        .reverse()
                        .map(p => `L ${p.x.toFixed(1)} ${p.baseY.toFixed(1)}`)
                        .join(' ') +
                      ' Z'
                    : '';

                return (
                  <g key={`seg-${segIdx}`}>
                    {areaPath && <path d={areaPath} fill={`url(#area-grad-${this.chart.id}-${origIdx})`} />}
                    <path
                      d={linePath}
                      fill="none"
                      stroke={color}
                      stroke-width="2.4"
                      stroke-linecap="round"
                      stroke-linejoin="round"
                      stroke-dasharray={s.dashed ? '6 4' : undefined}
                    />
                    {seg.map(pt => {
                      const key = `pt-${pt.idx}-${s.name}`;
                      const isHovered = this.hoveredKey === key;
                      return (
                        <circle
                          key={key}
                          cx={pt.x}
                          cy={pt.y}
                          r={isHovered ? 5.5 : seg.length <= 24 ? 3.5 : 2.5}
                          fill={color}
                          stroke="var(--lm-settings-card-bg)"
                          stroke-width="1.6"
                          class="chart-point"
                          onMouseMove={e =>
                            this.showTooltipFromEvent(
                              e,
                              categories[pt.idx] ?? `#${pt.idx + 1}`,
                              visibleSeries
                                .filter(vs => typeof vs.data[pt.idx] === 'number')
                                .map(vs => ({
                                  color: getSeriesColor(allSeries.indexOf(vs), this.activeTheme, vs.color),
                                  label: vs.name,
                                  value: vs.yAxis === 'right' ? this.fmtSecondary(vs.data[pt.idx]) : this.fmtPrimary(vs.data[pt.idx]),
                                })),
                              key,
                            )
                          }
                          onMouseLeave={this.clearTooltip}
                        />
                      );
                    })}
                  </g>
                );
              })}
            </g>
          );
        })}

        {/* Axis Titles */}
        {this.chart.xLabel && (
          <text x={pad.left + plotW * 0.5} y={height - 10} text-anchor="middle" class="chart-axis-title">
            {this.chart.xLabel}
          </text>
        )}
        {this.chart.yLabel && (
          <text
            x={16}
            y={pad.top + plotH * 0.5}
            text-anchor="middle"
            transform={`rotate(-90 16 ${pad.top + plotH * 0.5})`}
            class="chart-axis-title"
          >
            {this.chart.yLabel}
          </text>
        )}
        {this.chart.y2Label && hasRightAxis && (
          <text
            x={width - 14}
            y={pad.top + plotH * 0.5}
            text-anchor="middle"
            transform={`rotate(90 ${width - 14} ${pad.top + plotH * 0.5})`}
            class="chart-axis-title"
          >
            {this.chart.y2Label}
          </text>
        )}
      </g>
    );
  }

  private renderPieOrDonut(width: number, height: number) {
    const allSlices = this.chart.slices ?? [];
    const visible = allSlices.filter(s => !this.hiddenSeries.has(s.label));
    const total = visible.reduce((sum, s) => sum + s.value, 0);
    const isDonut = this.effectiveChartType === 'donut';
    const cx = width * 0.5;
    const cy = height * 0.5;
    const outerR = Math.min(width, height) * 0.37;
    const innerR = isDonut ? outerR * 0.58 : 0;

    let angle = -Math.PI / 2;
    const hoveredSlice = visible.find(s => `slice-${s.label}` === this.hoveredKey);

    return (
      <g>
        {visible.map(slice => {
          const origIdx = allSlices.indexOf(slice);
          const color = getSeriesColor(origIdx, this.activeTheme, slice.color);
          const frac = total > 0 ? slice.value / total : 0;
          const sweep = frac * Math.PI * 2;
          const start = angle;
          const end = angle + sweep;
          angle = end;

          const mid = (start + end) * 0.5;
          const key = `slice-${slice.label}`;
          const isHovered = this.hoveredKey === key;
          const pop = isHovered ? 6 : 0;
          const dx = Math.cos(mid) * pop;
          const dy = Math.sin(mid) * pop;
          const labelR = isDonut ? (outerR + innerR) * 0.5 : outerR * 0.64;
          const lx = cx + dx + Math.cos(mid) * labelR;
          const ly = cy + dy + Math.sin(mid) * labelR;

          return (
            <g
              key={key}
              transform={pop ? `translate(${dx.toFixed(1)}, ${dy.toFixed(1)})` : undefined}
              class="chart-slice-group"
            >
              <path
                d={describeArcSlice(cx, cy, outerR, innerR, start, end)}
                fill={color}
                stroke="var(--lm-settings-card-bg)"
                stroke-width="2"
                onMouseMove={e =>
                  this.showTooltipFromEvent(
                    e,
                    slice.label,
                    [
                      { color, label: 'Value', value: this.fmtPrimary(slice.value) },
                      { label: 'Share', value: `${(frac * 100).toFixed(1)}%` },
                    ],
                    key,
                  )
                }
                onMouseLeave={this.clearTooltip}
              />
              {frac >= 0.065 && (
                <text x={lx} y={ly + 4} text-anchor="middle" class="chart-slice-pct">
                  {`${(frac * 100).toFixed(0)}%`}
                </text>
              )}
            </g>
          );
        })}

        {isDonut && (
          <g class="chart-donut-center">
            <text x={cx} y={cy - 4} text-anchor="middle" class="chart-donut-value">
              {hoveredSlice ? this.fmtPrimary(hoveredSlice.value, true) : this.fmtPrimary(total, true)}
            </text>
            <text x={cx} y={cy + 16} text-anchor="middle" class="chart-donut-label">
              {hoveredSlice ? truncateLabel(hoveredSlice.label, 16) : 'Total'}
            </text>
          </g>
        )}
      </g>
    );
  }

  private renderScatterOrBubble(width: number, height: number) {
    const allSeries = this.chart.scatterSeries ?? [];
    const visible = allSeries.filter(s => !this.hiddenSeries.has(s.name));
    const allPts = visible.flatMap(s => s.points);
    const pad = { top: 24, right: 26, bottom: this.chart.xLabel ? 56 : 42, left: 64 };
    const plotW = Math.max(120, width - pad.left - pad.right);
    const plotH = Math.max(120, height - pad.top - pad.bottom);

    const xs = allPts.map(p => p.x);
    const ys = allPts.map(p => p.y);
    const sizes = allPts.map(p => p.size).filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
    const minSize = sizes.length > 0 ? Math.min(...sizes) : 1;
    const maxSize = sizes.length > 0 ? Math.max(...sizes) : 1;

    const xScale = computeNiceScale(xs.length ? Math.min(...xs) : 0, xs.length ? Math.max(...xs) : 1, { paddingRatio: 0.08 });
    const yScale = computeNiceScale(ys.length ? Math.min(...ys) : 0, ys.length ? Math.max(...ys) : 1, { paddingRatio: 0.08 });

    const xOf = (v: number) => pad.left + ((v - xScale.min) / Math.max(1e-9, xScale.max - xScale.min)) * plotW;
    const yOf = (v: number) => pad.top + plotH - ((v - yScale.min) / Math.max(1e-9, yScale.max - yScale.min)) * plotH;

    const regression = this.isShowTrendline ? computeLinearRegression(allPts) : null;

    return (
      <g>
        {xScale.ticks.map(t => {
          const x = xOf(t);
          return (
            <g key={`sx-${t}`}>
              {this.chart.showGrid !== false && <line x1={x} y1={pad.top} x2={x} y2={pad.top + plotH} class="chart-grid-line" />}
              <text x={x} y={pad.top + plotH + 18} text-anchor="middle" class="chart-tick-label">
                {formatAxisTick(t)}
              </text>
            </g>
          );
        })}
        {yScale.ticks.map(t => {
          const y = yOf(t);
          return (
            <g key={`sy-${t}`}>
              {this.chart.showGrid !== false && <line x1={pad.left} y1={y} x2={pad.left + plotW} y2={y} class="chart-grid-line" />}
              <text x={pad.left - 10} y={y + 3.5} text-anchor="end" class="chart-tick-label">
                {formatAxisTick(t, { format: this.chart.valueFormat, currencySymbol: this.chart.currencySymbol, unit: this.chart.unit })}
              </text>
            </g>
          );
        })}
        <line x1={pad.left} y1={pad.top} x2={pad.left} y2={pad.top + plotH} class="chart-axis-line" />
        <line x1={pad.left} y1={pad.top + plotH} x2={pad.left + plotW} y2={pad.top + plotH} class="chart-axis-line" />

        {/* OLS Regression trendline */}
        {regression && (
          <g>
            <line
              x1={xOf(xScale.min)}
              y1={yOf(regression.slope * xScale.min + regression.intercept)}
              x2={xOf(xScale.max)}
              y2={yOf(regression.slope * xScale.max + regression.intercept)}
              stroke="var(--lm-accent-text)"
              stroke-width="2"
              stroke-dasharray="6 4"
            />
            <text x={pad.left + plotW - 6} y={pad.top + 14} text-anchor="end" fill="var(--lm-accent-text)" class="chart-ref-label">
              {`${regression.equation}  (R² = ${regression.rSquared.toFixed(3)})`}
            </text>
          </g>
        )}

        {/* Scatter / Bubble points */}
        {visible.map(s => {
          const origIdx = allSeries.indexOf(s);
          const color = getSeriesColor(origIdx, this.activeTheme, s.color);
          return (
            <g key={`sc-${s.name}`}>
              {s.points.map((p, idx) => {
                const r =
                  typeof p.size === 'number' && Number.isFinite(p.size)
                    ? 5 + ((p.size - minSize) / Math.max(1e-9, maxSize - minSize)) * 16
                    : 5;
                const key = `sc-${s.name}-${idx}`;
                const isHovered = this.hoveredKey === key;
                return (
                  <circle
                    key={key}
                    cx={xOf(p.x)}
                    cy={yOf(p.y)}
                    r={isHovered ? r + 2 : r}
                    fill={color}
                    fill-opacity={sizes.length > 0 ? 0.62 : 0.84}
                    stroke={color}
                    stroke-width={isHovered ? 2.2 : 1.2}
                    class="chart-point"
                    onMouseMove={e =>
                      this.showTooltipFromEvent(
                        e,
                        p.label || s.name,
                        [
                          { color, label: this.chart.xLabel || 'X', value: formatChartValue(p.x) },
                          { color, label: this.chart.yLabel || 'Y', value: this.fmtPrimary(p.y) },
                          ...(p.size !== undefined ? [{ label: 'Size', value: formatChartValue(p.size) }] : []),
                        ],
                        key,
                      )
                    }
                    onMouseLeave={this.clearTooltip}
                  />
                );
              })}
            </g>
          );
        })}

        {this.chart.xLabel && (
          <text x={pad.left + plotW * 0.5} y={height - 10} text-anchor="middle" class="chart-axis-title">
            {this.chart.xLabel}
          </text>
        )}
        {this.chart.yLabel && (
          <text x={16} y={pad.top + plotH * 0.5} text-anchor="middle" transform={`rotate(-90 16 ${pad.top + plotH * 0.5})`} class="chart-axis-title">
            {this.chart.yLabel}
          </text>
        )}
      </g>
    );
  }

  private renderHistogram(width: number, height: number) {
    const allSeries = this.chart.histogramSeries ?? [];
    const visible = allSeries.filter(s => !this.hiddenSeries.has(s.name));
    const pad = { top: 24, right: 24, bottom: this.chart.xLabel ? 56 : 42, left: 58 };
    const plotW = Math.max(120, width - pad.left - pad.right);
    const plotH = Math.max(120, height - pad.top - pad.bottom);

    const computed = visible.map(s => ({
      series: s,
      bins: computeHistogramBins(s.values, this.chart.bins),
    }));

    const allBins = computed.flatMap(c => c.bins);
    if (allBins.length === 0) return null;

    const xMin = Math.min(...allBins.map(b => b.start));
    const xMax = Math.max(...allBins.map(b => b.end));
    const maxCount = Math.max(1, ...allBins.map(b => b.count));

    const xScale = computeNiceScale(xMin, xMax, { targetTicks: 6 });
    const yScale = computeNiceScale(0, maxCount, { includeZero: true, targetTicks: 5 });

    const xOf = (v: number) => pad.left + ((v - xMin) / Math.max(1e-9, xMax - xMin)) * plotW;
    const yOf = (v: number) => pad.top + plotH - ((v - yScale.min) / Math.max(1e-9, yScale.max - yScale.min)) * plotH;

    return (
      <g>
        {yScale.ticks.map(t => {
          const y = yOf(t);
          return (
            <g key={`hy-${t}`}>
              {this.chart.showGrid !== false && <line x1={pad.left} y1={y} x2={pad.left + plotW} y2={y} class="chart-grid-line" />}
              <text x={pad.left - 10} y={y + 3.5} text-anchor="end" class="chart-tick-label">
                {formatAxisTick(t)}
              </text>
            </g>
          );
        })}
        {xScale.ticks
          .filter(t => t >= xMin - 1e-9 && t <= xMax + 1e-9)
          .map(t => (
            <text key={`hx-${t}`} x={xOf(t)} y={pad.top + plotH + 18} text-anchor="middle" class="chart-tick-label">
              {formatAxisTick(t, { format: this.chart.valueFormat, currencySymbol: this.chart.currencySymbol, unit: this.chart.unit })}
            </text>
          ))}
        <line x1={pad.left} y1={pad.top} x2={pad.left} y2={pad.top + plotH} class="chart-axis-line" />
        <line x1={pad.left} y1={pad.top + plotH} x2={pad.left + plotW} y2={pad.top + plotH} class="chart-axis-line" />

        {computed.map(({ series, bins }) => {
          const origIdx = allSeries.indexOf(series);
          const color = getSeriesColor(origIdx, this.activeTheme, series.color);
          const binWidth = bins.length > 0 ? bins[0].end - bins[0].start : 1;
          const kdePoints = this.isShowKde ? computeKdeCurve(series.values, xMin, xMax, 72) : [];
          const kdeScaled = kdePoints.map(pt => ({
            x: xOf(pt.x),
            y: yOf(pt.y * series.values.length * binWidth),
          }));

          return (
            <g key={`hist-${series.name}`}>
              {bins.map((b, bIdx) => {
                const x1 = xOf(b.start);
                const x2 = xOf(b.end);
                const yTop = yOf(b.count);
                const key = `hb-${series.name}-${bIdx}`;
                const isHovered = this.hoveredKey === key;
                return (
                  <rect
                    key={key}
                    x={x1 + 1}
                    y={yTop}
                    width={Math.max(2, x2 - x1 - 2)}
                    height={Math.max(1, pad.top + plotH - yTop)}
                    rx={2}
                    fill={color}
                    fill-opacity={visible.length > 1 ? (isHovered ? 0.72 : 0.48) : isHovered ? 1 : 0.84}
                    stroke={color}
                    stroke-width="1"
                    class="chart-bar-rect"
                    onMouseMove={e =>
                      this.showTooltipFromEvent(
                        e,
                        `${series.name} (${b.label})`,
                        [
                          { color, label: 'Count', value: String(b.count) },
                          { label: 'Share', value: `${((b.count / Math.max(1, series.values.length)) * 100).toFixed(1)}%` },
                        ],
                        key,
                      )
                    }
                    onMouseLeave={this.clearTooltip}
                  />
                );
              })}
              {kdeScaled.length >= 2 && (
                <path d={buildSmoothPath(kdeScaled)} fill="none" stroke={color} stroke-width="2.4" />
              )}
            </g>
          );
        })}

        {this.chart.xLabel && (
          <text x={pad.left + plotW * 0.5} y={height - 10} text-anchor="middle" class="chart-axis-title">
            {this.chart.xLabel}
          </text>
        )}
        <text x={16} y={pad.top + plotH * 0.5} text-anchor="middle" transform={`rotate(-90 16 ${pad.top + plotH * 0.5})`} class="chart-axis-title">
          {this.chart.yLabel || 'Count'}
        </text>
      </g>
    );
  }

  private renderBoxplot(width: number, height: number) {
    const groups = (this.chart.boxplotGroups ?? [])
      .map((g, i) => ({
        group: g,
        origIdx: i,
        stats: g.stats ?? (g.values ? computeBoxplotStats(g.values) : null),
      }))
      .filter((item): item is { group: NonNullable<ChartAttachment['boxplotGroups']>[number]; origIdx: number; stats: NonNullable<ReturnType<typeof computeBoxplotStats>> } =>
        Boolean(item.stats) && !this.hiddenSeries.has(item.group.label),
      );

    if (groups.length === 0) return null;

    const pad = { top: 24, right: 24, bottom: this.chart.xLabel ? 56 : 42, left: 64 };
    const plotW = Math.max(120, width - pad.left - pad.right);
    const plotH = Math.max(120, height - pad.top - pad.bottom);

    const allVals = groups.flatMap(g => [g.stats.min, g.stats.max, ...(g.stats.outliers ?? [])]);
    const yScale = computeNiceScale(Math.min(...allVals), Math.max(...allVals), { paddingRatio: 0.1 });
    const yOf = (v: number) => pad.top + plotH - ((v - yScale.min) / Math.max(1e-9, yScale.max - yScale.min)) * plotH;
    const bandW = plotW / groups.length;
    const boxW = Math.min(54, Math.max(18, bandW * 0.48));

    return (
      <g>
        {yScale.ticks.map(t => {
          const y = yOf(t);
          return (
            <g key={`by-${t}`}>
              {this.chart.showGrid !== false && <line x1={pad.left} y1={y} x2={pad.left + plotW} y2={y} class="chart-grid-line" />}
              <text x={pad.left - 10} y={y + 3.5} text-anchor="end" class="chart-tick-label">
                {formatAxisTick(t, { format: this.chart.valueFormat, currencySymbol: this.chart.currencySymbol, unit: this.chart.unit })}
              </text>
            </g>
          );
        })}
        <line x1={pad.left} y1={pad.top} x2={pad.left} y2={pad.top + plotH} class="chart-axis-line" />
        <line x1={pad.left} y1={pad.top + plotH} x2={pad.left + plotW} y2={pad.top + plotH} class="chart-axis-line" />

        {groups.map(({ group, origIdx, stats }, idx) => {
          const cx = pad.left + (idx + 0.5) * bandW;
          const color = getSeriesColor(origIdx, this.activeTheme, group.color);
          const yMin = yOf(stats.min);
          const yQ1 = yOf(stats.q1);
          const yMed = yOf(stats.median);
          const yQ3 = yOf(stats.q3);
          const yMax = yOf(stats.max);
          const key = `box-${group.label}`;
          const isHovered = this.hoveredKey === key;

          return (
            <g
              key={key}
              class="chart-box-group"
              onMouseMove={e =>
                this.showTooltipFromEvent(
                  e,
                  group.label,
                  [
                    { color, label: 'Max (whisker)', value: this.fmtPrimary(stats.max) },
                    { color, label: 'Q3 (75%)', value: this.fmtPrimary(stats.q3) },
                    { color, label: 'Median', value: this.fmtPrimary(stats.median) },
                    ...(stats.mean !== undefined ? [{ label: 'Mean', value: this.fmtPrimary(stats.mean) }] : []),
                    { color, label: 'Q1 (25%)', value: this.fmtPrimary(stats.q1) },
                    { color, label: 'Min (whisker)', value: this.fmtPrimary(stats.min) },
                  ],
                  key,
                )
              }
              onMouseLeave={this.clearTooltip}
            >
              {/* Whisker stem */}
              <line x1={cx} y1={yMax} x2={cx} y2={yMin} stroke={color} stroke-width="1.8" />
              {/* Whisker caps */}
              <line x1={cx - boxW * 0.35} y1={yMax} x2={cx + boxW * 0.35} y2={yMax} stroke={color} stroke-width="1.8" />
              <line x1={cx - boxW * 0.35} y1={yMin} x2={cx + boxW * 0.35} y2={yMin} stroke={color} stroke-width="1.8" />
              {/* IQR box */}
              <rect
                x={cx - boxW * 0.5}
                y={Math.min(yQ3, yQ1)}
                width={boxW}
                height={Math.max(2, Math.abs(yQ1 - yQ3))}
                rx={4}
                fill={color}
                fill-opacity={isHovered ? 0.38 : 0.24}
                stroke={color}
                stroke-width="2"
              />
              {/* Median line */}
              <line x1={cx - boxW * 0.5} y1={yMed} x2={cx + boxW * 0.5} y2={yMed} stroke={color} stroke-width="3" />
              {/* Mean diamond */}
              {stats.mean !== undefined && (
                <polygon
                  points={`${cx},${yOf(stats.mean) - 4.5} ${cx + 4.5},${yOf(stats.mean)} ${cx},${yOf(stats.mean) + 4.5} ${cx - 4.5},${yOf(stats.mean)}`}
                  fill="var(--lm-settings-card-bg)"
                  stroke={color}
                  stroke-width="1.8"
                />
              )}
              {/* Outliers */}
              {(stats.outliers ?? []).map((o, oIdx) => (
                <circle key={`out-${oIdx}`} cx={cx} cy={yOf(o)} r={3.4} fill="none" stroke={color} stroke-width="1.6" />
              ))}
              <text x={cx} y={pad.top + plotH + 18} text-anchor="middle" class="chart-tick-label">
                {truncateLabel(group.label, 14)}
              </text>
            </g>
          );
        })}

        {this.chart.yLabel && (
          <text x={16} y={pad.top + plotH * 0.5} text-anchor="middle" transform={`rotate(-90 16 ${pad.top + plotH * 0.5})`} class="chart-axis-title">
            {this.chart.yLabel}
          </text>
        )}
      </g>
    );
  }

  private renderHeatmap(width: number, height: number) {
    const hm = this.chart.heatmap;
    if (!hm) return null;
    const rows = hm.yLabels.length;
    const cols = hm.xLabels.length;
    const { min, max } = computeHeatmapRange(hm.values, hm.min, hm.max);

    const pad = {
      top: 24,
      right: 60,
      bottom: 48,
      left: Math.min(140, Math.max(72, Math.max(...hm.yLabels.map(l => l.length)) * 7 + 16)),
    };
    const plotW = Math.max(120, width - pad.left - pad.right);
    const plotH = Math.max(120, height - pad.top - pad.bottom);
    const cellW = plotW / Math.max(1, cols);
    const cellH = plotH / Math.max(1, rows);
    const showCellText = (this.chart.showValues !== false) && cellW >= 34 && cellH >= 22;

    return (
      <g>
        {hm.yLabels.map((yLbl, r) => (
          <text
            key={`hm-y-${r}`}
            x={pad.left - 8}
            y={pad.top + (r + 0.5) * cellH + 4}
            text-anchor="end"
            class="chart-tick-label"
          >
            {truncateLabel(yLbl, 18)}
          </text>
        ))}

        {hm.xLabels.map((xLbl, c) => (
          <text
            key={`hm-x-${c}`}
            x={pad.left + (c + 0.5) * cellW}
            y={pad.top + plotH + 18}
            text-anchor="middle"
            class="chart-tick-label"
          >
            {truncateLabel(xLbl, 10)}
          </text>
        ))}

        {hm.values.map((row, r) =>
          row.map((val, c) => {
            const x = pad.left + c * cellW;
            const y = pad.top + r * cellH;
            const key = `hm-${r}-${c}`;
            const isHovered = this.hoveredKey === key;
            if (val === null || !Number.isFinite(val)) {
              return (
                <rect
                  key={key}
                  x={x + 1}
                  y={y + 1}
                  width={Math.max(2, cellW - 2)}
                  height={Math.max(2, cellH - 2)}
                  rx={3}
                  fill="var(--lm-settings-nested-bg)"
                />
              );
            }
            const colors = getHeatmapCellColor(val, min, max, this.activeTheme, this.chart.colorScheme);
            return (
              <g key={key}>
                <rect
                  x={x + 1}
                  y={y + 1}
                  width={Math.max(2, cellW - 2)}
                  height={Math.max(2, cellH - 2)}
                  rx={3}
                  fill={colors.bg}
                  stroke={isHovered ? 'var(--lm-text-primary)' : 'transparent'}
                  stroke-width={isHovered ? 1.8 : 0}
                  onMouseMove={e =>
                    this.showTooltipFromEvent(
                      e,
                      `${hm.yLabels[r]} × ${hm.xLabels[c]}`,
                      [{ color: colors.bg, label: this.chart.yLabel || 'Value', value: this.fmtPrimary(val) }],
                      key,
                    )
                  }
                  onMouseLeave={this.clearTooltip}
                />
                {showCellText && (
                  <text
                    x={x + cellW * 0.5}
                    y={y + cellH * 0.5 + 4}
                    text-anchor="middle"
                    fill={colors.text}
                    class="chart-heatmap-val"
                  >
                    {this.fmtPrimary(val, true)}
                  </text>
                )}
              </g>
            );
          }),
        )}

        {/* Colorbar */}
        {Array.from({ length: 24 }, (_, idx) => {
          const t = 1 - idx / 23;
          const v = min + t * (max - min);
          const { bg } = getHeatmapCellColor(v, min, max, this.activeTheme, this.chart.colorScheme);
          const segH = plotH / 24;
          return <rect key={`cb-${idx}`} x={pad.left + plotW + 14} y={pad.top + idx * segH} width={10} height={segH + 0.6} fill={bg} />;
        })}
        <text x={pad.left + plotW + 28} y={pad.top + 6} text-anchor="start" class="chart-tick-label">
          {formatAxisTick(max, { format: this.chart.valueFormat })}
        </text>
        <text x={pad.left + plotW + 28} y={pad.top + plotH} text-anchor="start" class="chart-tick-label">
          {formatAxisTick(min, { format: this.chart.valueFormat })}
        </text>
      </g>
    );
  }

  private renderWaterfall(width: number, height: number) {
    const steps = computeWaterfallSteps(this.chart.waterfallItems ?? []);
    if (steps.length === 0) return null;

    const pad = { top: 28, right: 24, bottom: 48, left: 64 };
    const plotW = Math.max(120, width - pad.left - pad.right);
    const plotH = Math.max(120, height - pad.top - pad.bottom);

    const allExtents = steps.flatMap(s => [s.start, s.end, 0]);
    const yScale = computeNiceScale(Math.min(...allExtents), Math.max(...allExtents), { includeZero: true, paddingRatio: 0.08 });
    const yOf = (v: number) => pad.top + plotH - ((v - yScale.min) / Math.max(1e-9, yScale.max - yScale.min)) * plotH;
    const zeroY = yOf(0);
    const bandW = plotW / steps.length;
    const barW = Math.min(58, Math.max(16, bandW * 0.62));

    const posColor = 'var(--lm-status-success)';
    const negColor = 'var(--lm-status-danger)';
    const totalColor = 'var(--lm-accent-primary)';

    return (
      <g>
        {yScale.ticks.map(t => {
          const y = yOf(t);
          return (
            <g key={`wy-${t}`}>
              {this.chart.showGrid !== false && <line x1={pad.left} y1={y} x2={pad.left + plotW} y2={y} class="chart-grid-line" />}
              <text x={pad.left - 10} y={y + 3.5} text-anchor="end" class="chart-tick-label">
                {formatAxisTick(t, { format: this.chart.valueFormat, currencySymbol: this.chart.currencySymbol, unit: this.chart.unit })}
              </text>
            </g>
          );
        })}
        <line x1={pad.left} y1={pad.top} x2={pad.left} y2={pad.top + plotH} class="chart-axis-line" />
        <line x1={pad.left} y1={zeroY} x2={pad.left + plotW} y2={zeroY} class="chart-axis-line" />

        {steps.map((step, idx) => {
          const cx = pad.left + (idx + 0.5) * bandW;
          const x = cx - barW * 0.5;
          const yTop = Math.min(yOf(step.start), yOf(step.end));
          const yBot = Math.max(yOf(step.start), yOf(step.end));
          const fill = step.kind === 'delta' ? (step.isPositive ? posColor : negColor) : totalColor;
          const key = `wf-${idx}`;
          const isHovered = this.hoveredKey === key;
          const nextStep = steps[idx + 1];

          return (
            <g key={key}>
              {nextStep && (
                <line
                  x1={x + barW}
                  y1={yOf(step.end)}
                  x2={pad.left + (idx + 1.5) * bandW - barW * 0.5}
                  y2={yOf(step.end)}
                  class="chart-waterfall-connector"
                />
              )}
              <rect
                x={x}
                y={yTop}
                width={barW}
                height={Math.max(2, yBot - yTop)}
                rx={3}
                fill={fill}
                opacity={isHovered ? 1 : 0.88}
                class="chart-bar-rect"
                onMouseMove={e =>
                  this.showTooltipFromEvent(
                    e,
                    step.label,
                    [
                      {
                        color: fill,
                        label: step.kind === 'delta' ? 'Change' : step.kind === 'subtotal' ? 'Subtotal' : 'Total',
                        value: `${step.kind === 'delta' && step.value > 0 ? '+' : ''}${this.fmtPrimary(step.value)}`,
                      },
                      { label: 'Running Total', value: this.fmtPrimary(step.end) },
                    ],
                    key,
                  )
                }
                onMouseLeave={this.clearTooltip}
              />
              {this.chart.showValues !== false && (
                <text x={cx} y={yTop - 6} text-anchor="middle" class="chart-value-label">
                  {`${step.kind === 'delta' && step.value > 0 ? '+' : ''}${this.fmtPrimary(step.value, true)}`}
                </text>
              )}
              <text x={cx} y={pad.top + plotH + 18} text-anchor="middle" class="chart-tick-label">
                {truncateLabel(step.label, 12)}
              </text>
            </g>
          );
        })}
      </g>
    );
  }

  private renderFunnel(width: number, height: number) {
    const steps = computeFunnelSteps(this.chart.slices ?? [], this.activeTheme);
    if (steps.length === 0) return null;

    const pad = { top: 18, right: 132, bottom: 18, left: 132 };
    const funnelW = Math.max(120, width - pad.left - pad.right);
    const funnelH = Math.max(120, height - pad.top - pad.bottom);
    const cx = pad.left + funnelW * 0.5;
    const stageH = funnelH / steps.length;

    return (
      <g>
        {steps.map((step, idx) => {
          const topRatio = Math.max(0.14, step.percentOfFirst / 100);
          const nextStep = steps[idx + 1];
          const botRatio = nextStep ? Math.max(0.14, nextStep.percentOfFirst / 100) : topRatio * 0.82;

          const topW = funnelW * topRatio;
          const botW = funnelW * botRatio;
          const y1 = pad.top + idx * stageH + 3;
          const y2 = pad.top + (idx + 1) * stageH - 3;

          const pts = [
            `${(cx - topW * 0.5).toFixed(1)},${y1.toFixed(1)}`,
            `${(cx + topW * 0.5).toFixed(1)},${y1.toFixed(1)}`,
            `${(cx + botW * 0.5).toFixed(1)},${y2.toFixed(1)}`,
            `${(cx - botW * 0.5).toFixed(1)},${y2.toFixed(1)}`,
          ].join(' ');

          const key = `fn-${idx}`;
          const isHovered = this.hoveredKey === key;

          return (
            <g key={key}>
              <polygon
                points={pts}
                fill={step.color}
                opacity={isHovered ? 1 : 0.88}
                class="chart-bar-rect"
                onMouseMove={e =>
                  this.showTooltipFromEvent(
                    e,
                    step.label,
                    [
                      { color: step.color, label: 'Value', value: this.fmtPrimary(step.value) },
                      { label: '% of Top', value: `${step.percentOfFirst.toFixed(1)}%` },
                      ...(idx > 0 ? [{ label: 'Step Conversion', value: `${step.conversionFromPrev.toFixed(1)}%` }] : []),
                    ],
                    key,
                  )
                }
                onMouseLeave={this.clearTooltip}
              />
              <text x={pad.left - 12} y={(y1 + y2) * 0.5 + 4} text-anchor="end" class="chart-tick-label">
                {truncateLabel(step.label, 18)}
              </text>
              <text x={cx} y={(y1 + y2) * 0.5 + 4} text-anchor="middle" class="chart-slice-pct">
                {this.fmtPrimary(step.value, true)}
              </text>
              <text x={pad.left + funnelW + 12} y={(y1 + y2) * 0.5 + 4} text-anchor="start" class="chart-tick-label">
                {idx === 0 ? '100%' : `${step.percentOfFirst.toFixed(1)}% (${step.conversionFromPrev.toFixed(0)}% step)`}
              </text>
            </g>
          );
        })}
      </g>
    );
  }

  private renderRadar(width: number, height: number) {
    const categories = this.chart.categories ?? [];
    const allSeries = this.chart.series ?? [];
    const visible = allSeries.filter(s => !this.hiddenSeries.has(s.name));
    if (categories.length < 3 || visible.length === 0) return null;

    const cx = width * 0.5;
    const cy = height * 0.52;
    const radius = Math.min(width, height) * 0.35;
    const allNums = visible.flatMap(s => s.data).filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
    const maxVal = Math.max(1e-9, ...allNums.map(Math.abs));
    const rings = 4;

    const angleFor = (idx: number) => -Math.PI / 2 + (idx / categories.length) * Math.PI * 2;
    const pointAt = (idx: number, val: number) => {
      const a = angleFor(idx);
      const r = (Math.max(0, val) / maxVal) * radius;
      return { x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r };
    };

    return (
      <g>
        {/* Concentric grid polygons */}
        {Array.from({ length: rings }, (_, rIdx) => {
          const frac = (rIdx + 1) / rings;
          const polyPts = categories
            .map((_, i) => {
              const a = angleFor(i);
              return `${(cx + Math.cos(a) * radius * frac).toFixed(1)},${(cy + Math.sin(a) * radius * frac).toFixed(1)}`;
            })
            .join(' ');
          return <polygon key={`ring-${rIdx}`} points={polyPts} fill="none" class="chart-grid-line" />;
        })}

        {/* Spokes & Labels */}
        {categories.map((cat, idx) => {
          const a = angleFor(idx);
          const x2 = cx + Math.cos(a) * radius;
          const y2 = cy + Math.sin(a) * radius;
          const lx = cx + Math.cos(a) * (radius + 18);
          const ly = cy + Math.sin(a) * (radius + 18);
          const anchor = Math.abs(Math.cos(a)) < 0.15 ? 'middle' : Math.cos(a) > 0 ? 'start' : 'end';
          return (
            <g key={`spoke-${idx}`}>
              <line x1={cx} y1={cy} x2={x2} y2={y2} class="chart-grid-line" />
              <text x={lx} y={ly + 4} text-anchor={anchor} class="chart-tick-label">
                {truncateLabel(cat, 14)}
              </text>
            </g>
          );
        })}

        {/* Series polygons */}
        {visible.map(s => {
          const origIdx = allSeries.indexOf(s);
          const color = getSeriesColor(origIdx, this.activeTheme, s.color);
          const pts = categories.map((_, idx) => pointAt(idx, Number(s.data[idx] ?? 0)));
          const polyPts = pts.map(p => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
          return (
            <g key={`rad-${s.name}`}>
              <polygon points={polyPts} fill={color} fill-opacity="0.18" stroke={color} stroke-width="2.2" />
              {pts.map((p, idx) => {
                const key = `rad-${s.name}-${idx}`;
                return (
                  <circle
                    key={key}
                    cx={p.x}
                    cy={p.y}
                    r={this.hoveredKey === key ? 5.5 : 3.5}
                    fill={color}
                    stroke="var(--lm-settings-card-bg)"
                    stroke-width="1.5"
                    class="chart-point"
                    onMouseMove={e =>
                      this.showTooltipFromEvent(
                        e,
                        categories[idx],
                        visible.map(vs => ({
                          color: getSeriesColor(allSeries.indexOf(vs), this.activeTheme, vs.color),
                          label: vs.name,
                          value: this.fmtPrimary(vs.data[idx]),
                        })),
                        key,
                      )
                    }
                    onMouseLeave={this.clearTooltip}
                  />
                );
              })}
            </g>
          );
        })}
      </g>
    );
  }

  private renderSvgBody(width: number, height: number) {
    const ct = this.effectiveChartType;
    if (ct === 'pie' || ct === 'donut') return this.renderPieOrDonut(width, height);
    if (ct === 'scatter' || ct === 'bubble') return this.renderScatterOrBubble(width, height);
    if (ct === 'histogram') return this.renderHistogram(width, height);
    if (ct === 'boxplot') return this.renderBoxplot(width, height);
    if (ct === 'heatmap') return this.renderHeatmap(width, height);
    if (ct === 'waterfall') return this.renderWaterfall(width, height);
    if (ct === 'funnel') return this.renderFunnel(width, height);
    if (ct === 'radar') return this.renderRadar(width, height);
    return this.renderCartesianChart(width, height);
  }

  private getLegendItems(): Array<{ key: string; label: string; color: string }> {
    const ct = this.effectiveChartType;
    if (ct === 'pie' || ct === 'donut') {
      return (this.chart.slices ?? []).map((s, i) => ({
        key: s.label,
        label: s.label,
        color: getSeriesColor(i, this.activeTheme, s.color),
      }));
    }
    if (ct === 'scatter' || ct === 'bubble') {
      return (this.chart.scatterSeries ?? []).map((s, i) => ({
        key: s.name,
        label: s.name,
        color: getSeriesColor(i, this.activeTheme, s.color),
      }));
    }
    if (ct === 'histogram') {
      return (this.chart.histogramSeries ?? []).map((s, i) => ({
        key: s.name,
        label: s.name,
        color: getSeriesColor(i, this.activeTheme, s.color),
      }));
    }
    if (ct === 'boxplot') {
      return (this.chart.boxplotGroups ?? []).map((g, i) => ({
        key: g.label,
        label: g.label,
        color: getSeriesColor(i, this.activeTheme, g.color),
      }));
    }
    if (this.chart.series?.length) {
      return this.chart.series.map((s, i) => ({
        key: s.name,
        label: s.name,
        color: getSeriesColor(i, this.activeTheme, s.color),
      }));
    }
    return [];
  }

  private renderDataTable() {
    const { headers, rows } = chartAttachmentToTable(this.chart);
    if (headers.length === 0) {
      return <div class="chart-empty-table">No tabular data available for this chart.</div>;
    }
    return (
      <div class="chart-table-scroll">
        <table class="chart-data-table">
          <thead>
            <tr>
              {headers.map((hText, i) => (
                <th key={`th-${i}`}>{hText}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, rIdx) => (
              <tr key={`tr-${rIdx}`}>
                {row.map((cell, cIdx) => (
                  <td key={`td-${rIdx}-${cIdx}`} class={{ 'is-numeric': cIdx > 0 }}>
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }

  render() {
    if (!this.chart) return null;

    const ct = this.effectiveChartType;
    const summary = this.chart.computedSummary ?? buildChartComputedSummary(this.chart);
    const legendItems = this.getLegendItems();
    const showLegend =
      this.chart.showLegend !== undefined
        ? this.chart.showLegend
        : ct === 'pie' || ct === 'donut' || legendItems.length > 1;

    const canToggleStack =
      (ct === 'bar' || ct === 'horizontal_bar' || ct === 'area') && (this.chart.series?.length ?? 0) > 1;
    const canTogglePieDonut = this.chart.chartType === 'pie' || this.chart.chartType === 'donut';
    const canToggleKde = ct === 'histogram';
    const canToggleTrendline = ct === 'scatter' || ct === 'bubble';

    const svgWidth = Math.max(320, this.stageWidth - 24);
    const svgHeight = this.getSvgHeight();

    const tooltipLeft = this.tooltip
      ? Math.min(Math.max(10, this.tooltip.x + 14), Math.max(10, this.stageWidth - 210))
      : 0;
    const tooltipTop = this.tooltip ? Math.max(8, this.tooltip.y - 16) : 0;

    return (
      <section class={{ 'chart-card': true, 'is-fullscreen': this.fullscreen }} aria-label={this.chart.title}>
        <div class="chart-header">
          <div class="chart-heading">
            <div class="chart-title-row">
              <h3 class="chart-title">{this.chart.title}</h3>
              <span class="chart-type-badge">{getChartTypeLabel(ct)}</span>
            </div>
            {this.chart.subtitle && <p class="chart-subtitle">{this.chart.subtitle}</p>}
          </div>

          <div class="chart-controls">
            {canToggleStack && this.viewMode === 'chart' && (
              <button
                type="button"
                class={{ 'chart-pill-btn': true, 'is-active': this.isStacked }}
                aria-pressed={String(this.isStacked)}
                onClick={() => (this.overrideStacked = !this.isStacked)}
              >
                {this.isStacked ? 'Stacked' : 'Grouped'}
              </button>
            )}
            {canTogglePieDonut && this.viewMode === 'chart' && (
              <button
                type="button"
                class={{ 'chart-pill-btn': true, 'is-active': ct === 'donut' }}
                onClick={() => (this.overridePieStyle = ct === 'donut' ? 'pie' : 'donut')}
              >
                {ct === 'donut' ? 'Donut' : 'Pie'}
              </button>
            )}
            {canToggleKde && this.viewMode === 'chart' && (
              <button
                type="button"
                class={{ 'chart-pill-btn': true, 'is-active': this.isShowKde }}
                aria-pressed={String(this.isShowKde)}
                onClick={() => (this.overrideShowKde = !this.isShowKde)}
              >
                KDE
              </button>
            )}
            {canToggleTrendline && this.viewMode === 'chart' && (
              <button
                type="button"
                class={{ 'chart-pill-btn': true, 'is-active': this.isShowTrendline }}
                aria-pressed={String(this.isShowTrendline)}
                onClick={() => (this.overrideShowTrendline = !this.isShowTrendline)}
              >
                Trendline
              </button>
            )}

            <div class="chart-view-toggle" role="group" aria-label="Chart view">
              <button
                type="button"
                class={{ 'chart-toggle-btn': true, 'is-active': this.viewMode === 'chart' }}
                aria-pressed={String(this.viewMode === 'chart')}
                onClick={() => (this.viewMode = 'chart')}
              >
                Chart
              </button>
              <button
                type="button"
                class={{ 'chart-toggle-btn': true, 'is-active': this.viewMode === 'data' }}
                aria-pressed={String(this.viewMode === 'data')}
                onClick={() => {
                  this.viewMode = 'data';
                  this.clearTooltip();
                }}
              >
                Data
              </button>
            </div>

            {this.viewMode === 'chart' && (
              <sl-tooltip content="Download PNG" placement="top">
                <button type="button" class="chart-icon-btn" aria-label="Download chart as PNG" onClick={this.handleDownloadPng}>
                  <sl-icon name="image"></sl-icon>
                </button>
              </sl-tooltip>
            )}
            {this.viewMode === 'chart' && (
              <sl-tooltip content="Download SVG" placement="top">
                <button type="button" class="chart-icon-btn" aria-label="Download chart as SVG" onClick={this.handleDownloadSvg}>
                  <sl-icon name="download"></sl-icon>
                </button>
              </sl-tooltip>
            )}
            <sl-tooltip content={this.copiedCsv ? 'Copied CSV' : 'Copy CSV data'} placement="top">
              <button type="button" class="chart-icon-btn" aria-label="Copy chart data as CSV" onClick={this.handleCopyCsv}>
                <sl-icon name={this.copiedCsv ? 'check-lg' : 'copy'}></sl-icon>
              </button>
            </sl-tooltip>
            <sl-tooltip content="Download CSV" placement="top">
              <button type="button" class="chart-icon-btn" aria-label="Download chart data as CSV" onClick={this.handleDownloadCsv}>
                <sl-icon name="table"></sl-icon>
              </button>
            </sl-tooltip>

            {this.fullscreen ? (
              <button
                type="button"
                class="chart-close-btn"
                aria-label="Close fullscreen chart"
                onClick={() => this.closeFullscreen.emit()}
              >
                <sl-icon name="x-lg"></sl-icon>
              </button>
            ) : (
              <sl-tooltip content="Expand fullscreen" placement="top">
                <button
                  type="button"
                  class="chart-icon-btn"
                  aria-label="View chart fullscreen"
                  onClick={this.handleOpenFullscreen}
                >
                  <sl-icon name="arrows-fullscreen"></sl-icon>
                </button>
              </sl-tooltip>
            )}
          </div>
        </div>

        {summary.metrics.length > 0 && (
          <div class="chart-summary-strip">
            {summary.metrics.map((m, idx) => (
              <div key={`metric-${idx}`} class="chart-metric-chip">
                <span class="chart-metric-label">{m.label}</span>
                <span class="chart-metric-value">{m.value}</span>
              </div>
            ))}
          </div>
        )}

        {this.viewMode === 'chart' ? (
          <div class="chart-stage" ref={el => (this.stageEl = el as HTMLDivElement | undefined)}>
            <svg
              ref={el => (this.svgEl = el as SVGSVGElement | undefined)}
              class="chart-svg"
              viewBox={`0 0 ${svgWidth} ${svgHeight}`}
              role="img"
              aria-label={this.chart.title}
            >
              {this.renderSvgBody(svgWidth, svgHeight)}
            </svg>

            {this.tooltip && (
              <div
                class="chart-tooltip"
                style={{ left: `${tooltipLeft}px`, top: `${tooltipTop}px` }}
                role="status"
              >
                <div class="chart-tooltip-title">{this.tooltip.title}</div>
                {this.tooltip.rows.map((row, idx) => (
                  <div key={`tt-${idx}`} class="chart-tooltip-row">
                    {row.color && <span class="chart-tooltip-swatch" style={{ backgroundColor: row.color }}></span>}
                    <span class="chart-tooltip-label">{row.label}</span>
                    <span class="chart-tooltip-val">{row.value}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : (
          this.renderDataTable()
        )}

        {showLegend && legendItems.length > 0 && this.viewMode === 'chart' && (
          <div class="chart-legend" role="list" aria-label="Series legend">
            {legendItems.map(item => {
              const hidden = this.hiddenSeries.has(item.key);
              return (
                <button
                  key={`leg-${item.key}`}
                  type="button"
                  class={{ 'chart-legend-item': true, 'is-hidden': hidden }}
                  aria-pressed={String(!hidden)}
                  onClick={() => this.toggleSeriesVisibility(item.key)}
                >
                  <span class="chart-legend-dot" style={{ backgroundColor: item.color }}></span>
                  <span class="chart-legend-label">{item.label}</span>
                </button>
              );
            })}
          </div>
        )}

        {this.chart.sourceNote && <div class="chart-source-note">{this.chart.sourceNote}</div>}
      </section>
    );
  }
}
