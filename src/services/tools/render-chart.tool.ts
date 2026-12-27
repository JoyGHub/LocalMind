import type {
  ChartAttachment,
  ChartBoxplotGroup,
  ChartBoxplotStats,
  ChartHeatmapData,
  ChartHistogramSeries,
  ChartReferenceLine,
  ChartScatterPoint,
  ChartScatterSeries,
  ChartSeries,
  ChartSlice,
  ChartType,
  ChartValueFormat,
  ChartWaterfallItem,
} from '../../types/interfaces';
import {
  buildChartComputedSummary,
  computeBoxplotStats,
  computeHistogramBins,
  computeWaterfallSteps,
  getChartTypeLabel,
} from '../../utils/chart-stats';
import type { ToolDefinition } from './tool.interface';

let chartIdCounter = 0;

function createChartId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `chart_${crypto.randomUUID()}`;
  }
  return `chart_${Date.now().toString(36)}_${++chartIdCounter}`;
}

const VALID_CHART_TYPES = new Set<ChartType>([
  'bar',
  'horizontal_bar',
  'line',
  'area',
  'combo',
  'pie',
  'donut',
  'scatter',
  'bubble',
  'histogram',
  'boxplot',
  'heatmap',
  'waterfall',
  'funnel',
  'radar',
]);

const VALID_VALUE_FORMATS = new Set<ChartValueFormat>(['number', 'currency', 'percent', 'compact']);

const MAX_POINTS_PER_SERIES = 5000;
const MAX_HEATMAP_DIM = 40;

function toFiniteNumber(val: unknown): number | null {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string' && val.trim() !== '') {
    const cleaned = val.trim().replace(/,/g, '');
    const parsed = Number(cleaned);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function normalizeValueFormat(raw: unknown): ChartValueFormat | undefined {
  if (typeof raw !== 'string') return undefined;
  const norm = raw.trim().toLowerCase() as ChartValueFormat;
  return VALID_VALUE_FORMATS.has(norm) ? norm : undefined;
}

function normalizeChartType(raw: unknown): ChartType | null {
  if (typeof raw !== 'string') return null;
  const norm = raw.trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (norm === 'column') return 'bar';
  if (norm === 'stacked_bar') return 'bar';
  if (norm === 'stacked_area') return 'area';
  if (norm === 'box' || norm === 'box_plot' || norm === 'whisker') return 'boxplot';
  if (norm === 'heat_map' || norm === 'matrix' || norm === 'correlation') return 'heatmap';
  if (norm === 'spider') return 'radar';
  if (norm === 'doughnut') return 'donut';
  if (VALID_CHART_TYPES.has(norm as ChartType)) {
    return norm as ChartType;
  }
  return null;
}

function normalizeReferenceLines(raw: unknown): ChartReferenceLine[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const result: ChartReferenceLine[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const axis = obj.axis === 'x' || obj.axis === 'y' || obj.axis === 'y2' ? obj.axis : 'y';
    const rawVal = obj.value;
    const val =
      axis === 'x'
        ? typeof rawVal === 'number' || typeof rawVal === 'string'
          ? rawVal
          : null
        : toFiniteNumber(rawVal);
    if (val === null) continue;
    result.push({
      axis,
      value: val,
      ...(typeof obj.label === 'string' && obj.label.trim() ? { label: obj.label.trim() } : {}),
      ...(typeof obj.color === 'string' && obj.color.trim() ? { color: obj.color.trim() } : {}),
    });
  }
  return result.length > 0 ? result : undefined;
}

function normalizeTabularRows(
  rows: unknown[],
  xField?: string,
  yFields?: string[],
): {
  categories: string[];
  series: ChartSeries[];
  slices: ChartSlice[];
  scatterPoints: ChartScatterPoint[];
} {
  const objects = rows.filter((r): r is Record<string, unknown> => Boolean(r) && typeof r === 'object' && !Array.isArray(r));
  if (objects.length === 0) {
    return { categories: [], series: [], slices: [], scatterPoints: [] };
  }

  const allKeys = Array.from(new Set(objects.flatMap(o => Object.keys(o))));
  const chosenX =
    (xField && allKeys.includes(xField) ? xField : undefined) ||
    allKeys.find(k => objects.some(o => typeof o[k] === 'string')) ||
    allKeys[0];

  const candidateYs =
    Array.isArray(yFields) && yFields.length > 0
      ? yFields.filter(k => allKeys.includes(k))
      : allKeys.filter(k => k !== chosenX && objects.some(o => toFiniteNumber(o[k]) !== null));

  const categories = objects.map((o, idx) => {
    const v = o[chosenX];
    return v !== undefined && v !== null && String(v).trim() !== '' ? String(v) : `#${idx + 1}`;
  });

  const series: ChartSeries[] = candidateYs.map(field => ({
    name: field,
    data: objects.map(o => toFiniteNumber(o[field])),
  }));

  const firstYField = candidateYs[0];
  const slices: ChartSlice[] = firstYField
    ? objects
        .map((o, idx) => {
          const val = toFiniteNumber(o[firstYField]);
          return val !== null ? { label: categories[idx], value: val } : null;
        })
        .filter((s): s is ChartSlice => s !== null)
    : [];

  const scatterPoints: ChartScatterPoint[] = [];
  if (chosenX && firstYField) {
    const sizeField = candidateYs[1];
    for (const o of objects) {
      const x = toFiniteNumber(o[chosenX]);
      const y = toFiniteNumber(o[firstYField]);
      if (x !== null && y !== null) {
        const size = sizeField ? (toFiniteNumber(o[sizeField]) ?? undefined) : undefined;
        scatterPoints.push({ x, y, ...(size !== undefined ? { size } : {}) });
      }
    }
  }

  return { categories, series, slices, scatterPoints };
}

export interface RenderChartArgs {
  chart_type: string;
  title: string;
  subtitle?: string;
  x_label?: string;
  y_label?: string;
  y2_label?: string;
  value_format?: string;
  y2_value_format?: string;
  currency_symbol?: string;
  unit?: string;
  y2_unit?: string;
  stacked?: boolean;
  smooth?: boolean;
  show_values?: boolean;
  show_legend?: boolean;
  show_grid?: boolean;
  show_trendline?: boolean;
  show_kde?: boolean;
  bins?: number;
  color_scheme?: 'default' | 'sequential' | 'diverging';
  categories?: string[];
  series?: Array<{
    name?: string;
    data?: Array<number | null>;
    type?: 'bar' | 'line' | 'area';
    y_axis?: 'left' | 'right';
    color?: string;
    dashed?: boolean;
  }>;
  rows?: Record<string, unknown>[];
  x_field?: string;
  y_fields?: string[];
  slices?: Array<{ label?: string; name?: string; value?: number; color?: string }>;
  scatter_series?: Array<{
    name?: string;
    points?: Array<{ x?: number; y?: number; size?: number; label?: string }>;
    color?: string;
  }>;
  points?: Array<{ x?: number; y?: number; size?: number; label?: string }>;
  histogram_series?: Array<{ name?: string; values?: number[]; color?: string }>;
  values?: number[];
  boxplot_groups?: Array<{
    label?: string;
    name?: string;
    values?: number[];
    stats?: Partial<ChartBoxplotStats>;
    color?: string;
  }>;
  heatmap?: {
    x_labels?: string[];
    y_labels?: string[];
    values?: Array<Array<number | null>>;
    min?: number;
    max?: number;
  };
  waterfall_items?: Array<{ label?: string; name?: string; value?: number; kind?: 'delta' | 'subtotal' | 'total' }>;
  reference_lines?: Array<{ axis?: 'x' | 'y' | 'y2'; value?: number | string; label?: string; color?: string }>;
  source_note?: string;
}

export const renderChartTool: ToolDefinition = {
  name: 'render_chart',
  description:
    'Render an interactive statistical or business chart card inline in the chat (with hover tooltips, series toggling, summary statistics, Data Table view, CSV/SVG/PNG download, and fullscreen mode). ' +
    'Supports 15 chart types: bar, horizontal_bar, line, area, combo (bar + line with optional dual Y-axis), pie, donut, scatter, bubble, histogram (auto-binned with optional KDE curve), boxplot (from raw values or 5-number stats), heatmap (2D matrices / correlations), waterfall (financial bridges), funnel (conversion pipelines), and radar (multi-metric comparison). ' +
    'Use this tool whenever visualizing real or computed numerical/business/statistical data instead of ASCII charts, raw Markdown tables alone, or custom render_widget boilerplate. ' +
    'For mathematical functions, symbolic calculus, implicit equations, or 3D surfaces, use plot_math instead. For flowcharts/architecture/sequence diagrams, use render_diagram instead. Never fabricate mock numbers when the user asked to analyze a specific file or dataset.',
  parameters: {
    type: 'object',
    properties: {
      chart_type: {
        type: 'string',
        enum: [
          'bar',
          'horizontal_bar',
          'line',
          'area',
          'combo',
          'pie',
          'donut',
          'scatter',
          'bubble',
          'histogram',
          'boxplot',
          'heatmap',
          'waterfall',
          'funnel',
          'radar',
        ],
        description: 'Chart type to render.',
      },
      title: {
        type: 'string',
        description: 'Short, clear chart title displayed in the card header.',
      },
      subtitle: {
        type: 'string',
        description: 'Optional one-line subtitle (e.g., time period, sample size, or unit context).',
      },
      categories: {
        type: 'array',
        items: { type: 'string' },
        description: 'Category / X-axis labels for bar, horizontal_bar, line, area, combo, and radar charts.',
      },
      series: {
        type: 'array',
        items: { type: 'object' },
        description:
          'Data series for bar/horizontal_bar/line/area/combo/radar: [{ name, data: [number|null, ...], type?: "bar"|"line"|"area", y_axis?: "left"|"right", color?: "#hex", dashed?: boolean }].',
      },
      rows: {
        type: 'array',
        items: { type: 'object' },
        description:
          'Optional tabular row objects (e.g., straight from query_tabular_data) such as [{ month: "Jan", revenue: 120, profit: 30 }]. Pair with optional x_field and y_fields.',
      },
      x_field: {
        type: 'string',
        description: 'Optional key in `rows` to use for X categories / labels / X coordinates.',
      },
      y_fields: {
        type: 'array',
        items: { type: 'string' },
        description: 'Optional list of numeric keys in `rows` to plot as series.',
      },
      slices: {
        type: 'array',
        items: { type: 'object' },
        description: 'Segments for pie, donut, or funnel charts: [{ label, value, color? }].',
      },
      scatter_series: {
        type: 'array',
        items: { type: 'object' },
        description: 'Series for scatter or bubble plots: [{ name, points: [{ x, y, size?, label? }], color? }].',
      },
      points: {
        type: 'array',
        items: { type: 'object' },
        description: 'Convenience shorthand for single-series scatter/bubble plots: [{ x, y, size?, label? }].',
      },
      histogram_series: {
        type: 'array',
        items: { type: 'object' },
        description: 'Raw numeric sample series for histograms: [{ name, values: number[], color? }].',
      },
      values: {
        type: 'array',
        items: { type: 'number' },
        description: 'Convenience shorthand for a single-series histogram raw numeric array.',
      },
      boxplot_groups: {
        type: 'array',
        items: { type: 'object' },
        description:
          'Groups for boxplot: [{ label, values?: number[], stats?: { min, q1, median, q3, max, mean?, outliers? }, color? }].',
      },
      heatmap: {
        type: 'object',
        description: 'Matrix payload for heatmap: { x_labels: string[], y_labels: string[], values: (number|null)[][], min?, max? }.',
      },
      waterfall_items: {
        type: 'array',
        items: { type: 'object' },
        description:
          'Steps for waterfall bridge chart: [{ label, value?, kind?: "delta"|"subtotal"|"total" }]. Subtotals/totals auto-compute from running sum when value is omitted.',
      },
      x_label: {
        type: 'string',
        description: 'Optional X-axis title.',
      },
      y_label: {
        type: 'string',
        description: 'Optional primary Y-axis title.',
      },
      y2_label: {
        type: 'string',
        description: 'Optional secondary (right) Y-axis title for combo/line charts.',
      },
      value_format: {
        type: 'string',
        enum: ['number', 'currency', 'percent', 'compact'],
        description: 'Primary numeric value formatting style (default "number").',
      },
      y2_value_format: {
        type: 'string',
        enum: ['number', 'currency', 'percent', 'compact'],
        description: 'Optional secondary Y-axis formatting style.',
      },
      currency_symbol: {
        type: 'string',
        description: 'Currency symbol when value_format is "currency" (default "$").',
      },
      unit: {
        type: 'string',
        description: 'Optional unit suffix appended to primary values (e.g. "ms", "kg", "users").',
      },
      y2_unit: {
        type: 'string',
        description: 'Optional unit suffix appended to secondary Y-axis values.',
      },
      stacked: {
        type: 'boolean',
        description: 'Stack bars or areas instead of grouping/overlapping (default false).',
      },
      smooth: {
        type: 'boolean',
        description: 'Use smooth monotone/cubic curves for line and area charts (default false).',
      },
      show_values: {
        type: 'boolean',
        description: 'Display direct value annotations on bars, slices, waterfall steps, or heatmap cells.',
      },
      show_legend: {
        type: 'boolean',
        description: 'Display interactive series legend (defaults automatically based on series count).',
      },
      show_grid: {
        type: 'boolean',
        description: 'Display background gridlines (default true).',
      },
      show_trendline: {
        type: 'boolean',
        description: 'Overlay an ordinary least squares (OLS) linear regression line and R² on scatter/bubble plots.',
      },
      show_kde: {
        type: 'boolean',
        description: 'Overlay a Gaussian kernel density estimate (KDE) curve on histogram charts.',
      },
      bins: {
        type: 'number',
        minimum: 2,
        maximum: 60,
        description: 'Optional explicit bin count for histograms (defaults to Freedman-Diaconis auto-binning).',
      },
      color_scheme: {
        type: 'string',
        enum: ['default', 'sequential', 'diverging'],
        description: 'Color scale mode for heatmaps ("diverging" is auto-selected when data spans negative and positive values).',
      },
      reference_lines: {
        type: 'array',
        items: { type: 'object' },
        description: 'Optional threshold/benchmark reference lines: [{ axis: "x"|"y"|"y2", value, label?, color? }].',
      },
      source_note: {
        type: 'string',
        description: 'Optional footnote / data source attribution displayed below the chart.',
      },
    },
    required: ['chart_type', 'title'],
  },
  execute: async (args: RenderChartArgs) => {
    const title = typeof args?.title === 'string' ? args.title.trim() : '';
    if (!title) {
      return { error: 'A chart title is required.' };
    }

    const rawType = typeof args?.chart_type === 'string' ? args.chart_type.trim().toLowerCase() : '';
    const chartType = normalizeChartType(rawType);
    if (!chartType) {
      return {
        error: `Unsupported chart_type "${args?.chart_type}". Choose one of: ${Array.from(VALID_CHART_TYPES).join(', ')}.`,
      };
    }

    const subtitle = typeof args?.subtitle === 'string' && args.subtitle.trim() ? args.subtitle.trim() : undefined;
    const xLabel = typeof args?.x_label === 'string' && args.x_label.trim() ? args.x_label.trim() : undefined;
    const yLabel = typeof args?.y_label === 'string' && args.y_label.trim() ? args.y_label.trim() : undefined;
    const y2Label = typeof args?.y2_label === 'string' && args.y2_label.trim() ? args.y2_label.trim() : undefined;
    const valueFormat = normalizeValueFormat(args?.value_format);
    const y2ValueFormat = normalizeValueFormat(args?.y2_value_format);
    const currencySymbol =
      typeof args?.currency_symbol === 'string' && args.currency_symbol.trim()
        ? args.currency_symbol.trim().slice(0, 5)
        : undefined;
    const unit = typeof args?.unit === 'string' && args.unit.trim() ? args.unit.trim() : undefined;
    const y2Unit = typeof args?.y2_unit === 'string' && args.y2_unit.trim() ? args.y2_unit.trim() : undefined;
    const stacked = args?.stacked === true || rawType === 'stacked_bar' || rawType === 'stacked_area';
    const smooth = args?.smooth === true;
    const showValues = typeof args?.show_values === 'boolean' ? args.show_values : undefined;
    const showLegend = typeof args?.show_legend === 'boolean' ? args.show_legend : undefined;
    const showGrid = args?.show_grid !== false;
    const showTrendline = args?.show_trendline === true;
    const showKde = args?.show_kde === true;
    const bins =
      typeof args?.bins === 'number' && Number.isFinite(args.bins)
        ? Math.max(2, Math.min(60, Math.round(args.bins)))
        : undefined;
    const colorScheme =
      args?.color_scheme === 'sequential' || args?.color_scheme === 'diverging' ? args.color_scheme : 'default';
    const referenceLines = normalizeReferenceLines(args?.reference_lines);
    const sourceNote =
      typeof args?.source_note === 'string' && args.source_note.trim() ? args.source_note.trim() : undefined;

    const tabular = Array.isArray(args?.rows) && args.rows.length > 0
      ? normalizeTabularRows(args.rows, args.x_field, args.y_fields)
      : null;

    const baseAttachment: ChartAttachment = {
      type: 'chart',
      id: createChartId(),
      chartType,
      title,
      ...(subtitle ? { subtitle } : {}),
      ...(xLabel ? { xLabel } : {}),
      ...(yLabel ? { yLabel } : {}),
      ...(y2Label ? { y2Label } : {}),
      ...(valueFormat ? { valueFormat } : {}),
      ...(y2ValueFormat ? { y2ValueFormat } : {}),
      ...(currencySymbol ? { currencySymbol } : {}),
      ...(unit ? { unit } : {}),
      ...(y2Unit ? { y2Unit } : {}),
      ...(stacked ? { stacked: true } : {}),
      ...(smooth ? { smooth: true } : {}),
      ...(showValues !== undefined ? { showValues } : {}),
      ...(showLegend !== undefined ? { showLegend } : {}),
      showGrid,
      ...(showTrendline ? { showTrendline: true } : {}),
      ...(showKde ? { showKde: true } : {}),
      ...(bins !== undefined ? { bins } : {}),
      ...(colorScheme !== 'default' ? { colorScheme } : {}),
      ...(referenceLines ? { referenceLines } : {}),
      ...(sourceNote ? { sourceNote } : {}),
    };

    // Validate & normalize data by chart family
    if (chartType === 'pie' || chartType === 'donut' || chartType === 'funnel') {
      let slices: ChartSlice[] = [];
      if (Array.isArray(args?.slices) && args.slices.length > 0) {
        slices = args.slices
          .map(s => {
            const label = String(s?.label ?? s?.name ?? '').trim();
            const val = toFiniteNumber(s?.value);
            if (!label || val === null || val < 0) return null;
            return {
              label,
              value: val,
              ...(typeof s?.color === 'string' && s.color.trim() ? { color: s.color.trim() } : {}),
            };
          })
          .filter((s): s is ChartSlice => s !== null);
      } else if (tabular && tabular.slices.length > 0) {
        slices = tabular.slices.filter(s => s.value >= 0);
      } else if (Array.isArray(args?.categories) && Array.isArray(args?.series) && args.series[0]?.data) {
        slices = args.categories
          .map((cat, idx) => {
            const val = toFiniteNumber(args.series![0].data?.[idx]);
            return val !== null && val >= 0 ? { label: String(cat), value: val } : null;
          })
          .filter((s): s is ChartSlice => s !== null);
      }

      if (slices.length === 0) {
        return {
          error: `Chart type "${chartType}" requires non-negative numeric items in \`slices: [{ label, value }]\` (or \`rows\` / \`categories\` + \`series\`).`,
        };
      }
      const total = slices.reduce((sum, s) => sum + s.value, 0);
      if (total <= 0) {
        return { error: `Chart type "${chartType}" requires at least one positive value.` };
      }

      baseAttachment.slices = slices.slice(0, 40);
    } else if (chartType === 'scatter' || chartType === 'bubble') {
      const scatterSeries: ChartScatterSeries[] = [];
      if (Array.isArray(args?.scatter_series) && args.scatter_series.length > 0) {
        for (let i = 0; i < args.scatter_series.length; i++) {
          const s = args.scatter_series[i];
          const pts: ChartScatterPoint[] = (Array.isArray(s?.points) ? s.points : [])
            .slice(0, MAX_POINTS_PER_SERIES)
            .map(p => {
              const x = toFiniteNumber(p?.x);
              const y = toFiniteNumber(p?.y);
              if (x === null || y === null) return null;
              const size = toFiniteNumber(p?.size) ?? undefined;
              const label = typeof p?.label === 'string' && p.label.trim() ? p.label.trim() : undefined;
              return { x, y, ...(size !== undefined ? { size } : {}), ...(label ? { label } : {}) };
            })
            .filter((p): p is ChartScatterPoint => p !== null);
          if (pts.length > 0) {
            scatterSeries.push({
              name: typeof s?.name === 'string' && s.name.trim() ? s.name.trim() : `Series ${i + 1}`,
              points: pts,
              ...(typeof s?.color === 'string' && s.color.trim() ? { color: s.color.trim() } : {}),
            });
          }
        }
      } else if (Array.isArray(args?.points) && args.points.length > 0) {
        const pts: ChartScatterPoint[] = args.points
          .slice(0, MAX_POINTS_PER_SERIES)
          .map(p => {
            const x = toFiniteNumber(p?.x);
            const y = toFiniteNumber(p?.y);
            if (x === null || y === null) return null;
            const size = toFiniteNumber(p?.size) ?? undefined;
            const label = typeof p?.label === 'string' && p.label.trim() ? p.label.trim() : undefined;
            return { x, y, ...(size !== undefined ? { size } : {}), ...(label ? { label } : {}) };
          })
          .filter((p): p is ChartScatterPoint => p !== null);
        if (pts.length > 0) {
          scatterSeries.push({ name: yLabel || title, points: pts });
        }
      } else if (tabular && tabular.scatterPoints.length > 0) {
        scatterSeries.push({ name: yLabel || title, points: tabular.scatterPoints.slice(0, MAX_POINTS_PER_SERIES) });
      }

      if (scatterSeries.length === 0) {
        return {
          error: `Chart type "${chartType}" requires numeric points in \`scatter_series: [{ name, points: [{ x, y, size? }] }]\` or \`points: [{ x, y }]\`.`,
        };
      }
      baseAttachment.scatterSeries = scatterSeries;
    } else if (chartType === 'histogram') {
      const histogramSeries: ChartHistogramSeries[] = [];
      if (Array.isArray(args?.histogram_series) && args.histogram_series.length > 0) {
        for (let i = 0; i < args.histogram_series.length; i++) {
          const s = args.histogram_series[i];
          const vals = (Array.isArray(s?.values) ? s.values : [])
            .slice(0, MAX_POINTS_PER_SERIES)
            .map(toFiniteNumber)
            .filter((v): v is number => v !== null);
          if (vals.length > 0) {
            histogramSeries.push({
              name: typeof s?.name === 'string' && s.name.trim() ? s.name.trim() : `Distribution ${i + 1}`,
              values: vals,
              ...(typeof s?.color === 'string' && s.color.trim() ? { color: s.color.trim() } : {}),
            });
          }
        }
      } else if (Array.isArray(args?.values) && args.values.length > 0) {
        const vals = args.values
          .slice(0, MAX_POINTS_PER_SERIES)
          .map(toFiniteNumber)
          .filter((v): v is number => v !== null);
        if (vals.length > 0) {
          histogramSeries.push({ name: xLabel || title, values: vals });
        }
      } else if (Array.isArray(args?.series) && args.series.length > 0) {
        for (let i = 0; i < args.series.length; i++) {
          const s = args.series[i];
          const vals = (Array.isArray(s?.data) ? s.data : [])
            .slice(0, MAX_POINTS_PER_SERIES)
            .map(toFiniteNumber)
            .filter((v): v is number => v !== null);
          if (vals.length > 0) {
            histogramSeries.push({
              name: typeof s?.name === 'string' && s.name.trim() ? s.name.trim() : `Distribution ${i + 1}`,
              values: vals,
              ...(typeof s?.color === 'string' && s.color.trim() ? { color: s.color.trim() } : {}),
            });
          }
        }
      }

      if (histogramSeries.length === 0) {
        return {
          error: 'Histogram requires numeric sample arrays in `values: number[]` or `histogram_series: [{ name, values }]`.',
        };
      }
      baseAttachment.histogramSeries = histogramSeries;
    } else if (chartType === 'boxplot') {
      const groups: ChartBoxplotGroup[] = [];
      const rawGroups = Array.isArray(args?.boxplot_groups) ? args.boxplot_groups : [];
      for (let i = 0; i < rawGroups.length; i++) {
        const g = rawGroups[i];
        const label = String(g?.label ?? g?.name ?? `Group ${i + 1}`).trim() || `Group ${i + 1}`;
        const color = typeof g?.color === 'string' && g.color.trim() ? g.color.trim() : undefined;
        if (Array.isArray(g?.values) && g.values.length > 0) {
          const clean = g.values
            .slice(0, MAX_POINTS_PER_SERIES)
            .map(toFiniteNumber)
            .filter((v): v is number => v !== null);
          const stats = computeBoxplotStats(clean);
          if (stats) {
            groups.push({ label, stats, ...(color ? { color } : {}) });
          }
        } else if (g?.stats && typeof g.stats === 'object') {
          const min = toFiniteNumber(g.stats.min);
          const q1 = toFiniteNumber(g.stats.q1);
          const median = toFiniteNumber(g.stats.median);
          const q3 = toFiniteNumber(g.stats.q3);
          const max = toFiniteNumber(g.stats.max);
          if (min !== null && q1 !== null && median !== null && q3 !== null && max !== null) {
            const mean = toFiniteNumber(g.stats.mean) ?? undefined;
            const outliers = Array.isArray(g.stats.outliers)
              ? g.stats.outliers.map(toFiniteNumber).filter((v): v is number => v !== null)
              : undefined;
            groups.push({
              label,
              stats: {
                min,
                q1,
                median,
                q3,
                max,
                ...(mean !== undefined ? { mean } : {}),
                ...(outliers?.length ? { outliers } : {}),
              },
              ...(color ? { color } : {}),
            });
          }
        }
      }

      if (groups.length === 0) {
        return {
          error:
            'Boxplot requires `boxplot_groups: [{ label, values: number[] }]` or precomputed `stats: { min, q1, median, q3, max }`.',
        };
      }
      baseAttachment.boxplotGroups = groups;
    } else if (chartType === 'heatmap') {
      const hm = args?.heatmap;
      const xLabels = Array.isArray(hm?.x_labels) ? hm.x_labels.map(v => String(v)) : [];
      const yLabels = Array.isArray(hm?.y_labels) ? hm.y_labels.map(v => String(v)) : [];
      const rawMatrix = Array.isArray(hm?.values) ? hm.values : [];

      if (xLabels.length === 0 || yLabels.length === 0 || rawMatrix.length === 0) {
        return {
          error: 'Heatmap requires `heatmap: { x_labels: string[], y_labels: string[], values: number[][] }`.',
        };
      }
      if (xLabels.length > MAX_HEATMAP_DIM || yLabels.length > MAX_HEATMAP_DIM) {
        return {
          error: `Heatmap dimensions exceed the ${MAX_HEATMAP_DIM}×${MAX_HEATMAP_DIM} display limit. Aggregate or slice the matrix first.`,
        };
      }

      const values: Array<Array<number | null>> = yLabels.map((_, r) => {
        const row = Array.isArray(rawMatrix[r]) ? rawMatrix[r] : [];
        return xLabels.map((__, c) => toFiniteNumber(row[c]));
      });
      const hasAnyValue = values.some(row => row.some(v => v !== null));
      if (!hasAnyValue) {
        return { error: 'Heatmap matrix contains no finite numeric values.' };
      }

      const heatmapData: ChartHeatmapData = {
        xLabels,
        yLabels,
        values,
        ...(toFiniteNumber(hm?.min) !== null ? { min: toFiniteNumber(hm?.min)! } : {}),
        ...(toFiniteNumber(hm?.max) !== null ? { max: toFiniteNumber(hm?.max)! } : {}),
      };
      baseAttachment.heatmap = heatmapData;
    } else if (chartType === 'waterfall') {
      const rawItems = Array.isArray(args?.waterfall_items) ? args.waterfall_items : [];
      const items: ChartWaterfallItem[] = [];
      for (const raw of rawItems) {
        if (!raw || typeof raw !== 'object') continue;
        const label = String(raw.label ?? raw.name ?? '').trim();
        if (!label) continue;
        const kind = raw.kind === 'subtotal' || raw.kind === 'total' ? raw.kind : 'delta';
        const val = toFiniteNumber(raw.value);
        if (kind === 'delta' && val === null) continue;
        items.push({
          label,
          kind,
          ...(val !== null ? { value: val } : {}),
        });
      }
      if (items.length === 0) {
        return {
          error:
            'Waterfall chart requires `waterfall_items: [{ label, value?, kind?: "delta"|"subtotal"|"total" }]`.',
        };
      }
      baseAttachment.waterfallItems = items;
    } else {
      // bar, horizontal_bar, line, area, combo, radar
      let categories: string[] = [];
      let series: ChartSeries[] = [];

      if (Array.isArray(args?.series) && args.series.length > 0) {
        const maxLen = Math.max(
          Array.isArray(args?.categories) ? args.categories.length : 0,
          ...args.series.map(s => (Array.isArray(s?.data) ? s.data.length : 0)),
        );
        categories =
          Array.isArray(args?.categories) && args.categories.length > 0
            ? args.categories.map(c => String(c))
            : Array.from({ length: maxLen }, (_, idx) => `#${idx + 1}`);

        series = args.series
          .map((s, idx): ChartSeries | null => {
            if (!Array.isArray(s?.data)) return null;
            const data = s.data.slice(0, MAX_POINTS_PER_SERIES).map(toFiniteNumber);
            if (!data.some(v => v !== null)) return null;
            const sType = s.type === 'bar' || s.type === 'line' || s.type === 'area' ? s.type : undefined;
            const yAxis = s.y_axis === 'right' ? 'right' : 'left';
            return {
              name: typeof s.name === 'string' && s.name.trim() ? s.name.trim() : `Series ${idx + 1}`,
              data,
              ...(sType ? { type: sType } : {}),
              ...(yAxis === 'right' ? { yAxis: 'right' } : {}),
              ...(typeof s.color === 'string' && s.color.trim() ? { color: s.color.trim() } : {}),
              ...(s.dashed ? { dashed: true } : {}),
            };
          })
          .filter((s): s is ChartSeries => s !== null);
      } else if (tabular && tabular.categories.length > 0 && tabular.series.length > 0) {
        categories = tabular.categories;
        series = tabular.series;
      }

      if (categories.length === 0 || series.length === 0) {
        return {
          error: `Chart type "${chartType}" requires \`categories: string[]\` and \`series: [{ name, data: number[] }]\` (or \`rows\` with numeric fields).`,
        };
      }
      if (chartType === 'radar' && categories.length < 3) {
        return { error: 'Radar charts require at least 3 category axes.' };
      }

      // For combo charts, default first series to 'bar' and subsequent series without explicit type to 'line'
      if (chartType === 'combo') {
        series = series.map((s, i) => ({
          ...s,
          type: s.type ?? (i === 0 ? 'bar' : 'line'),
        }));
      }

      baseAttachment.categories = categories.slice(0, MAX_POINTS_PER_SERIES);
      baseAttachment.series = series;
    }

    const computedSummary = buildChartComputedSummary(baseAttachment);
    baseAttachment.computedSummary = computedSummary;

    // Build rich structured feedback for the LLM so it can cite accurate computed stats
    const feedback: Record<string, unknown> = {
      status: 'rendered',
      chartId: baseAttachment.id,
      chartType,
      title,
      summaryMetrics: computedSummary.metrics,
      ...(computedSummary.regression ? { regression: computedSummary.regression } : {}),
    };

    if (chartType === 'histogram' && baseAttachment.histogramSeries?.[0]) {
      const binsSummary = computeHistogramBins(baseAttachment.histogramSeries[0].values, baseAttachment.bins);
      feedback.binCount = binsSummary.length;
    }
    if (chartType === 'waterfall' && baseAttachment.waterfallItems) {
      const steps = computeWaterfallSteps(baseAttachment.waterfallItems);
      feedback.finalValue = steps[steps.length - 1]?.end;
    }

    feedback.message = `Rendered ${getChartTypeLabel(chartType).toLowerCase()} "${title}". The interactive chart card will be displayed above your reply in the chat UI.`;
    feedback.attachment = baseAttachment;

    return feedback;
  },
};
