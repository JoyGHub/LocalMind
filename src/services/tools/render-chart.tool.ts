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

function parseJsonIfString(raw: unknown): unknown {
  if (typeof raw !== 'string') return raw;
  const trimmed = raw.trim();
  if (!trimmed || (trimmed[0] !== '[' && trimmed[0] !== '{')) return raw;
  try {
    return JSON.parse(trimmed);
  } catch {
    return raw;
  }
}

function asArray(raw: unknown): unknown[] | undefined {
  const parsed = parseJsonIfString(raw);
  return Array.isArray(parsed) ? parsed : undefined;
}

function asRecord(raw: unknown): Record<string, unknown> | undefined {
  const parsed = parseJsonIfString(raw);
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    return parsed as Record<string, unknown>;
  }
  return undefined;
}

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

function inferChartTypeFromArgs(args: Record<string, unknown>): ChartType | null {
  const rawSlices = asArray(args?.slices);
  if (rawSlices && rawSlices.length > 0) return 'donut';

  const hm = asRecord(args?.heatmap);
  if (hm && (asArray(hm.x_labels) || asArray(hm.xLabels)) && (asArray(hm.values) || asArray(hm.matrix) || asArray(hm.data))) {
    return 'heatmap';
  }

  const rawWaterfall = asArray(args?.waterfall_items);
  if (rawWaterfall && rawWaterfall.length > 0) return 'waterfall';

  const rawBoxplot = asArray(args?.boxplot_groups) ?? asArray(args?.groups);
  if (rawBoxplot && rawBoxplot.length > 0) return 'boxplot';

  const rawScatter = asArray(args?.scatter_series);
  const rawPoints = asArray(args?.points);
  if ((rawScatter && rawScatter.length > 0) || (rawPoints && rawPoints.length > 0)) {
    const samplePoints = rawPoints ?? asArray(asRecord(rawScatter?.[0])?.points) ?? [];
    const hasBubbleSize = samplePoints.some(pt => toFiniteNumber(asRecord(pt)?.size) !== null);
    return hasBubbleSize ? 'bubble' : 'scatter';
  }

  const rawHistogram = asArray(args?.histogram_series);
  if (rawHistogram && rawHistogram.length > 0) return 'histogram';

  const dataObj = asRecord(args?.data);
  const dataArr = asArray(args?.data);
  const rawCategories =
    asArray(args?.categories) ??
    asArray(args?.labels) ??
    asArray(dataObj?.categories) ??
    asArray(dataObj?.labels);
  const rawSeries =
    asArray(args?.series) ??
    asArray(args?.datasets) ??
    asArray(dataObj?.series) ??
    asArray(dataObj?.datasets);
  const rawValues = asArray(args?.values) ?? asArray(dataObj?.values);
  const rawRows =
    asArray(args?.rows) ??
    (dataArr && dataArr.some(item => item && typeof item === 'object' && !Array.isArray(item))
      ? dataArr
      : undefined);

  if (rawValues && rawValues.length > 0 && (!rawCategories || rawCategories.length === 0)) {
    return 'histogram';
  }
  if (
    (rawSeries && rawSeries.length > 0) ||
    (rawRows && rawRows.length > 0) ||
    (rawCategories && rawValues && rawValues.length > 0)
  ) {
    return 'bar';
  }

  return null;
}

const CURRENCY_PATTERNS: Array<{ re: RegExp; symbol: string }> = [
  { re: /€|\bEUR\b/i, symbol: '€' },
  { re: /£|\bGBP\b/i, symbol: '£' },
  { re: /¥|\bJPY\b/i, symbol: '¥' },
  { re: /₹|\bINR\b/i, symbol: '₹' },
  { re: /₩|\bKRW\b/i, symbol: '₩' },
  { re: /\bCHF\b/i, symbol: 'CHF ' },
  { re: /\$|\bUSD\b/i, symbol: '$' },
];

function inferCurrencySymbol(candidates: Array<string | undefined>): string | undefined {
  for (const text of candidates) {
    if (!text) continue;
    for (const { re, symbol } of CURRENCY_PATTERNS) {
      if (re.test(text)) return symbol;
    }
  }
  return undefined;
}

function normalizeReferenceLines(raw: unknown): ChartReferenceLine[] | undefined {
  const arr = asArray(raw);
  if (!arr) return undefined;
  const result: ChartReferenceLine[] = [];
  for (const item of arr) {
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
    allKeys.find(k => objects.some(o => typeof o[k] === 'string' && toFiniteNumber(o[k]) === null)) ||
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
        items: {
          type: 'object',
          properties: {
            name: { type: 'string', description: 'Series label shown in legend and tooltips.' },
            data: {
              type: 'array',
              items: { type: 'number' },
              description: 'Numeric values aligned with `categories` (use null for missing gaps).',
            },
            type: {
              type: 'string',
              enum: ['bar', 'line', 'area'],
              description: 'Per-series type override for combo charts.',
            },
            y_axis: {
              type: 'string',
              enum: ['left', 'right'],
              description: 'Y-axis assignment (default "left").',
            },
            color: { type: 'string', description: 'Optional hex color override (e.g. "#3b82f6").' },
            dashed: { type: 'boolean', description: 'Render line series with a dashed stroke.' },
          },
          required: ['name', 'data'],
        },
        description:
          'Data series for bar/horizontal_bar/line/area/combo/radar: [{ name, data: [number|null, ...], type?: "bar"|"line"|"area", y_axis?: "left"|"right", color?: "#hex", dashed?: boolean }].',
      },
      rows: {
        type: 'array',
        items: { type: 'object', additionalProperties: true },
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
        items: {
          type: 'object',
          properties: {
            label: { type: 'string', description: 'Segment label.' },
            value: { type: 'number', description: 'Non-negative numeric value.' },
            color: { type: 'string', description: 'Optional hex color override.' },
          },
          required: ['label', 'value'],
        },
        description: 'Segments for pie, donut, or funnel charts: [{ label, value, color? }].',
      },
      scatter_series: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            name: { type: 'string', description: 'Series label.' },
            points: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  x: { type: 'number', description: 'X coordinate.' },
                  y: { type: 'number', description: 'Y coordinate.' },
                  size: { type: 'number', description: 'Optional bubble size value.' },
                  label: { type: 'string', description: 'Optional point label.' },
                },
                required: ['x', 'y'],
              },
              description: 'Array of { x, y, size?, label? } points.',
            },
            color: { type: 'string', description: 'Optional hex color override.' },
          },
          required: ['name', 'points'],
        },
        description: 'Series for scatter or bubble plots: [{ name, points: [{ x, y, size?, label? }], color? }].',
      },
      points: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            x: { type: 'number', description: 'X coordinate.' },
            y: { type: 'number', description: 'Y coordinate.' },
            size: { type: 'number', description: 'Optional bubble size value.' },
            label: { type: 'string', description: 'Optional point label.' },
          },
          required: ['x', 'y'],
        },
        description: 'Convenience shorthand for single-series scatter/bubble plots: [{ x, y, size?, label? }].',
      },
      histogram_series: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            name: { type: 'string', description: 'Distribution label.' },
            values: { type: 'array', items: { type: 'number' }, description: 'Raw numeric sample values.' },
            color: { type: 'string', description: 'Optional hex color override.' },
          },
          required: ['name', 'values'],
        },
        description: 'Raw numeric sample series for histograms: [{ name, values: number[], color? }].',
      },
      values: {
        type: 'array',
        items: { type: 'number' },
        description: 'Convenience shorthand for a single-series histogram raw numeric array.',
      },
      boxplot_groups: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            label: { type: 'string', description: 'Group label.' },
            values: { type: 'array', items: { type: 'number' }, description: 'Raw numeric sample values.' },
            stats: {
              type: 'object',
              properties: {
                min: { type: 'number' },
                q1: { type: 'number' },
                median: { type: 'number' },
                q3: { type: 'number' },
                max: { type: 'number' },
                mean: { type: 'number' },
                outliers: { type: 'array', items: { type: 'number' } },
              },
              required: ['min', 'q1', 'median', 'q3', 'max'],
              description: 'Optional precomputed 5-number summary instead of raw `values`.',
            },
            color: { type: 'string', description: 'Optional hex color override.' },
          },
          required: ['label'],
        },
        description:
          'Groups for boxplot: [{ label, values?: number[], stats?: { min, q1, median, q3, max, mean?, outliers? }, color? }].',
      },
      heatmap: {
        type: 'object',
        properties: {
          x_labels: { type: 'array', items: { type: 'string' }, description: 'Column labels.' },
          y_labels: { type: 'array', items: { type: 'string' }, description: 'Row labels.' },
          values: {
            type: 'array',
            items: { type: 'array', items: { type: 'number' } },
            description: '2D numeric matrix indexed as values[row][col].',
          },
          min: { type: 'number', description: 'Optional color scale minimum.' },
          max: { type: 'number', description: 'Optional color scale maximum.' },
        },
        required: ['x_labels', 'y_labels', 'values'],
        description: 'Matrix payload for heatmap: { x_labels: string[], y_labels: string[], values: (number|null)[][], min?, max? }.',
      },
      waterfall_items: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            label: { type: 'string', description: 'Step label.' },
            value: { type: 'number', description: 'Numeric delta (or explicit total/subtotal).' },
            kind: { type: 'string', enum: ['delta', 'subtotal', 'total'], description: 'Step type (default "delta").' },
          },
          required: ['label'],
        },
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
        items: {
          type: 'object',
          properties: {
            axis: { type: 'string', enum: ['x', 'y', 'y2'], description: 'Target axis (default "y").' },
            value: { type: 'number', description: 'Threshold value along the axis.' },
            label: { type: 'string', description: 'Optional annotation label.' },
            color: { type: 'string', description: 'Optional hex color override.' },
          },
          required: ['value'],
        },
        description: 'Optional threshold/benchmark reference lines: [{ axis: "x"|"y"|"y2", value, label?, color? }].',
      },
      source_note: {
        type: 'string',
        description: 'Optional footnote / data source attribution displayed below the chart.',
      },
    },
    required: ['chart_type', 'title'],
  },
  execute: async (rawArgs: RenderChartArgs) => {
    const args = (asRecord(rawArgs) ?? rawArgs ?? {}) as RenderChartArgs & Record<string, unknown>;
    const title = typeof args?.title === 'string' ? args.title.trim() : '';
    if (!title) {
      return { error: 'A chart title is required.' };
    }

    const rawTypeCandidate = args?.chart_type ?? args?.chartType ?? args?.type;
    const rawType = typeof rawTypeCandidate === 'string' ? rawTypeCandidate.trim().toLowerCase() : '';
    let chartType: ChartType | null;
    if (!rawType) {
      chartType = inferChartTypeFromArgs(args);
      if (!chartType) {
        return {
          error: `Missing required parameter "chart_type". Choose one of: ${Array.from(VALID_CHART_TYPES).join(', ')}.`,
        };
      }
    } else {
      chartType = normalizeChartType(rawType);
      if (!chartType) {
        return {
          error: `Unsupported chart_type "${String(rawTypeCandidate)}". Choose one of: ${Array.from(VALID_CHART_TYPES).join(', ')}.`,
        };
      }
    }

    const subtitle = typeof args?.subtitle === 'string' && args.subtitle.trim() ? args.subtitle.trim() : undefined;
    const xLabel = typeof args?.x_label === 'string' && args.x_label.trim() ? args.x_label.trim() : undefined;
    const yLabel = typeof args?.y_label === 'string' && args.y_label.trim() ? args.y_label.trim() : undefined;
    const y2Label = typeof args?.y2_label === 'string' && args.y2_label.trim() ? args.y2_label.trim() : undefined;
    const valueFormat = normalizeValueFormat(args?.value_format);
    const y2ValueFormat = normalizeValueFormat(args?.y2_value_format);
    const unit = typeof args?.unit === 'string' && args.unit.trim() ? args.unit.trim() : undefined;
    const y2Unit = typeof args?.y2_unit === 'string' && args.y2_unit.trim() ? args.y2_unit.trim() : undefined;
    const explicitCurrencySymbol =
      typeof args?.currency_symbol === 'string' && args.currency_symbol.trim()
        ? args.currency_symbol.trim().slice(0, 5)
        : undefined;
    const currencySymbol =
      explicitCurrencySymbol ??
      (valueFormat === 'currency' ? inferCurrencySymbol([unit, yLabel, title, subtitle]) : undefined);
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

    const dataObj = asRecord(args?.data);
    const dataArr = asArray(args?.data);
    const rawCategories =
      asArray(args?.categories) ??
      asArray(args?.labels) ??
      asArray(dataObj?.categories) ??
      asArray(dataObj?.labels);
    const rawSeries =
      asArray(args?.series) ??
      asArray(args?.datasets) ??
      asArray(dataObj?.series) ??
      asArray(dataObj?.datasets);
    const rawValues = asArray(args?.values) ?? asArray(dataObj?.values);
    const rawRows =
      asArray(args?.rows) ??
      (dataArr && dataArr.some(item => item && typeof item === 'object' && !Array.isArray(item))
        ? dataArr
        : undefined);
    const rawYFields = asArray(args?.y_fields)?.map(v => String(v));

    const tabular =
      rawRows && rawRows.length > 0
        ? normalizeTabularRows(rawRows, typeof args?.x_field === 'string' ? args.x_field : undefined, rawYFields)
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
      const rawSlices = asArray(args?.slices);
      if (rawSlices && rawSlices.length > 0) {
        slices = rawSlices
          .map(item => {
            const s = asRecord(item);
            if (!s) return null;
            const label = String(s.label ?? s.name ?? s.category ?? '').trim();
            const val = toFiniteNumber(s.value ?? s.count ?? s.y);
            if (!label || val === null || val < 0) return null;
            return {
              label,
              value: val,
              ...(typeof s.color === 'string' && s.color.trim() ? { color: s.color.trim() } : {}),
            };
          })
          .filter((s): s is ChartSlice => s !== null);
      } else if (tabular && tabular.slices.length > 0) {
        slices = tabular.slices.filter(s => s.value >= 0);
      } else if (rawCategories && rawSeries && rawSeries.length > 0) {
        const firstSeries = asRecord(rawSeries[0]);
        const firstData = asArray(firstSeries?.data) ?? asArray(firstSeries?.values);
        if (firstData) {
          slices = rawCategories
            .map((cat, idx) => {
              const val = toFiniteNumber(firstData[idx]);
              return val !== null && val >= 0 ? { label: String(cat), value: val } : null;
            })
            .filter((s): s is ChartSlice => s !== null);
        }
      } else if (rawCategories) {
        const numericArr = rawValues ?? (dataArr && dataArr.some(v => toFiniteNumber(v) !== null) ? dataArr : undefined);
        if (numericArr) {
          slices = rawCategories
            .map((cat, idx) => {
              const val = toFiniteNumber(numericArr[idx]);
              return val !== null && val >= 0 ? { label: String(cat), value: val } : null;
            })
            .filter((s): s is ChartSlice => s !== null);
        }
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
      const rawScatterSeries = asArray(args?.scatter_series);
      const rawPoints =
        asArray(args?.points) ??
        (dataArr && dataArr.some(p => p && typeof p === 'object' && ('x' in (p as object) || 'y' in (p as object)))
          ? dataArr
          : undefined);
      if (rawScatterSeries && rawScatterSeries.length > 0) {
        for (let i = 0; i < rawScatterSeries.length; i++) {
          const s = asRecord(rawScatterSeries[i]);
          const sPoints = asArray(s?.points) ?? asArray(s?.data) ?? [];
          const pts: ChartScatterPoint[] = sPoints
            .slice(0, MAX_POINTS_PER_SERIES)
            .map(rawPt => {
              const p = asRecord(rawPt);
              const x = toFiniteNumber(p?.x);
              const y = toFiniteNumber(p?.y);
              if (x === null || y === null) return null;
              const size = toFiniteNumber(p?.size) ?? undefined;
              const label = typeof p?.label === 'string' && p.label.trim() ? p.label.trim() : undefined;
              return { x, y, ...(size !== undefined ? { size } : {}), ...(label ? { label } : {}) };
            })
            .filter((p): p is ChartScatterPoint => p !== null);
          if (pts.length > 0) {
            const rawName = s?.name ?? s?.label;
            scatterSeries.push({
              name: typeof rawName === 'string' && rawName.trim() ? rawName.trim() : `Series ${i + 1}`,
              points: pts,
              ...(typeof s?.color === 'string' && s.color.trim() ? { color: s.color.trim() } : {}),
            });
          }
        }
      } else if (rawPoints && rawPoints.length > 0) {
        const pts: ChartScatterPoint[] = rawPoints
          .slice(0, MAX_POINTS_PER_SERIES)
          .map(rawPt => {
            const p = asRecord(rawPt);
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
      const rawHistogramSeries = asArray(args?.histogram_series);
      const numericFallback = rawValues ?? (dataArr && dataArr.some(v => toFiniteNumber(v) !== null) ? dataArr : undefined);
      if (rawHistogramSeries && rawHistogramSeries.length > 0) {
        for (let i = 0; i < rawHistogramSeries.length; i++) {
          const s = asRecord(rawHistogramSeries[i]);
          const rawVals = asArray(s?.values) ?? asArray(s?.data) ?? [];
          const vals = rawVals
            .slice(0, MAX_POINTS_PER_SERIES)
            .map(toFiniteNumber)
            .filter((v): v is number => v !== null);
          if (vals.length > 0) {
            const rawName = s?.name ?? s?.label;
            histogramSeries.push({
              name: typeof rawName === 'string' && rawName.trim() ? rawName.trim() : `Distribution ${i + 1}`,
              values: vals,
              ...(typeof s?.color === 'string' && s.color.trim() ? { color: s.color.trim() } : {}),
            });
          }
        }
      } else if (numericFallback && numericFallback.length > 0) {
        const vals = numericFallback
          .slice(0, MAX_POINTS_PER_SERIES)
          .map(toFiniteNumber)
          .filter((v): v is number => v !== null);
        if (vals.length > 0) {
          histogramSeries.push({ name: xLabel || title, values: vals });
        }
      } else if (rawSeries && rawSeries.length > 0) {
        for (let i = 0; i < rawSeries.length; i++) {
          const s = asRecord(rawSeries[i]);
          const rawVals = asArray(s?.data) ?? asArray(s?.values) ?? [];
          const vals = rawVals
            .slice(0, MAX_POINTS_PER_SERIES)
            .map(toFiniteNumber)
            .filter((v): v is number => v !== null);
          if (vals.length > 0) {
            const rawName = s?.name ?? s?.label;
            histogramSeries.push({
              name: typeof rawName === 'string' && rawName.trim() ? rawName.trim() : `Distribution ${i + 1}`,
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
      const rawGroups =
        asArray(args?.boxplot_groups) ??
        asArray(args?.groups) ??
        (dataArr && dataArr.some(g => g && typeof g === 'object' && ('values' in (g as object) || 'stats' in (g as object)))
          ? dataArr
          : []);
      for (let i = 0; i < rawGroups.length; i++) {
        const g = asRecord(rawGroups[i]);
        if (!g) continue;
        const label = String(g.label ?? g.name ?? `Group ${i + 1}`).trim() || `Group ${i + 1}`;
        const color = typeof g.color === 'string' && g.color.trim() ? g.color.trim() : undefined;
        const gValues = asArray(g.values) ?? asArray(g.data);
        const gStats = asRecord(g.stats);
        if (gValues && gValues.length > 0) {
          const clean = gValues
            .slice(0, MAX_POINTS_PER_SERIES)
            .map(toFiniteNumber)
            .filter((v): v is number => v !== null);
          const stats = computeBoxplotStats(clean);
          if (stats) {
            groups.push({ label, stats, ...(color ? { color } : {}) });
          }
        } else if (gStats) {
          const min = toFiniteNumber(gStats.min);
          const q1 = toFiniteNumber(gStats.q1);
          const median = toFiniteNumber(gStats.median);
          const q3 = toFiniteNumber(gStats.q3);
          const max = toFiniteNumber(gStats.max);
          if (min !== null && q1 !== null && median !== null && q3 !== null && max !== null) {
            const mean = toFiniteNumber(gStats.mean) ?? undefined;
            const rawOutliers = asArray(gStats.outliers);
            const outliers = rawOutliers
              ? rawOutliers.map(toFiniteNumber).filter((v): v is number => v !== null)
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
      const hm = asRecord(args?.heatmap) ?? dataObj;
      const xLabels = (asArray(hm?.x_labels) ?? asArray(hm?.xLabels) ?? []).map(v => String(v));
      const yLabels = (asArray(hm?.y_labels) ?? asArray(hm?.yLabels) ?? []).map(v => String(v));
      const rawMatrix = asArray(hm?.values) ?? asArray(hm?.matrix) ?? asArray(hm?.data) ?? [];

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
        const row = asArray(rawMatrix[r]) ?? [];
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
      const rawItems =
        asArray(args?.waterfall_items) ??
        asArray(args?.items) ??
        (dataArr && dataArr.some(item => item && typeof item === 'object') ? dataArr : []);
      const items: ChartWaterfallItem[] = [];
      for (const rawItem of rawItems) {
        const raw = asRecord(rawItem);
        if (!raw) continue;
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

      if (rawSeries && rawSeries.length > 0) {
        const objectSeries = rawSeries
          .map((rawItem, idx): ChartSeries | null => {
            const s = asRecord(rawItem);
            if (!s) return null;
            const rawData = asArray(s.data) ?? asArray(s.values);
            if (!rawData) return null;
            const data = rawData.slice(0, MAX_POINTS_PER_SERIES).map(toFiniteNumber);
            if (!data.some(v => v !== null)) return null;
            const sType = s.type === 'bar' || s.type === 'line' || s.type === 'area' ? s.type : undefined;
            const yAxis = s.y_axis === 'right' ? 'right' : 'left';
            const rawName = s.name ?? s.label;
            return {
              name: typeof rawName === 'string' && rawName.trim() ? rawName.trim() : `Series ${idx + 1}`,
              data,
              ...(sType ? { type: sType } : {}),
              ...(yAxis === 'right' ? { yAxis: 'right' } : {}),
              ...(typeof s.color === 'string' && s.color.trim() ? { color: s.color.trim() } : {}),
              ...(s.dashed ? { dashed: true } : {}),
            };
          })
          .filter((s): s is ChartSeries => s !== null);

        if (objectSeries.length > 0) {
          series = objectSeries;
        } else {
          const flatNumbers = rawSeries.slice(0, MAX_POINTS_PER_SERIES).map(toFiniteNumber);
          if (flatNumbers.some(v => v !== null)) {
            series = [{ name: yLabel || title, data: flatNumbers }];
          }
        }

        if (series.length > 0) {
          const maxLen = Math.max(rawCategories ? rawCategories.length : 0, ...series.map(s => s.data.length));
          categories =
            rawCategories && rawCategories.length > 0
              ? rawCategories.map(c => String(c))
              : Array.from({ length: maxLen }, (_, idx) => `#${idx + 1}`);
        }
      }

      if (series.length === 0 && tabular && tabular.categories.length > 0 && tabular.series.length > 0) {
        categories = tabular.categories;
        series = tabular.series;
      }

      if (series.length === 0) {
        const numericFallback =
          rawValues ?? (dataArr && dataArr.some(v => toFiniteNumber(v) !== null) ? dataArr : undefined);
        if (numericFallback && numericFallback.length > 0) {
          const data = numericFallback.slice(0, MAX_POINTS_PER_SERIES).map(toFiniteNumber);
          if (data.some(v => v !== null)) {
            series = [{ name: yLabel || title, data }];
            const maxLen = Math.max(rawCategories ? rawCategories.length : 0, data.length);
            categories =
              rawCategories && rawCategories.length > 0
                ? rawCategories.map(c => String(c))
                : Array.from({ length: maxLen }, (_, idx) => `#${idx + 1}`);
          }
        }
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
