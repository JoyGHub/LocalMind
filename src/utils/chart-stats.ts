import type {
  ChartAttachment,
  ChartBoxplotStats,
  ChartComputedSummary,
  ChartType,
  ChartValueFormat,
  ChartWaterfallItem,
} from '../types/interfaces';
import type { EffectiveTheme } from '../services/theme.service';

export interface NiceScale {
  min: number;
  max: number;
  step: number;
  ticks: number[];
}

export interface NumericStats {
  count: number;
  sum: number;
  mean: number;
  median: number;
  min: number;
  max: number;
  std: number;
  q1: number;
  q3: number;
  iqr: number;
}

export interface HistogramBin {
  start: number;
  end: number;
  center: number;
  count: number;
  density: number;
  label: string;
}

export interface LinearRegressionResult {
  slope: number;
  intercept: number;
  rSquared: number;
  r: number;
  equation: string;
}

export interface ComputedWaterfallStep {
  label: string;
  kind: 'delta' | 'subtotal' | 'total';
  value: number;
  start: number;
  end: number;
  isPositive: boolean;
}

export interface ComputedFunnelStep {
  label: string;
  value: number;
  percentOfFirst: number;
  conversionFromPrev: number;
  color: string;
}

// Eye-comfort, theme-calibrated categorical palettes aligned with LocalMind's design tokens.
export const LIGHT_CHART_PALETTE = [
  '#633cff', // brand indigo/violet
  '#2563eb', // info blue
  '#0d9488', // teal
  '#ea580c', // warm orange
  '#e11d48', // rose
  '#d97706', // amber
  '#16a34a', // emerald
  '#7c3aed', // violet
  '#0284c7', // sky
  '#db2777', // pink
];

export const DARK_CHART_PALETTE = [
  '#b2a1e8', // muted LocalMind lavender
  '#7eaad4', // muted steel blue
  '#6fb8ae', // muted teal
  '#d99568', // muted peach-orange
  '#d98c9a', // muted rose
  '#d9ae68', // muted warm gold
  '#6bc28b', // muted sage green
  '#9e8cd4', // soft amethyst
  '#6faed4', // soft sky
  '#cc8cb8', // dusty mauve
];

export function getChartPalette(theme: EffectiveTheme): string[] {
  return theme === 'dark' ? DARK_CHART_PALETTE : LIGHT_CHART_PALETTE;
}

export function getSeriesColor(index: number, theme: EffectiveTheme, customColor?: string): string {
  if (customColor && /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(customColor.trim())) {
    return customColor.trim();
  }
  const palette = getChartPalette(theme);
  return palette[((index % palette.length) + palette.length) % palette.length];
}

export function getChartTypeLabel(chartType: ChartType): string {
  switch (chartType) {
    case 'bar':
      return 'Bar Chart';
    case 'horizontal_bar':
      return 'Horizontal Bar';
    case 'line':
      return 'Line Chart';
    case 'area':
      return 'Area Chart';
    case 'combo':
      return 'Combo Chart';
    case 'pie':
      return 'Pie Chart';
    case 'donut':
      return 'Donut Chart';
    case 'scatter':
      return 'Scatter Plot';
    case 'bubble':
      return 'Bubble Chart';
    case 'histogram':
      return 'Histogram';
    case 'boxplot':
      return 'Box Plot';
    case 'heatmap':
      return 'Heatmap';
    case 'waterfall':
      return 'Waterfall Chart';
    case 'funnel':
      return 'Funnel Chart';
    case 'radar':
      return 'Radar Chart';
    default:
      return 'Chart';
  }
}

export function niceNumber(range: number, round: boolean): number {
  if (!Number.isFinite(range) || range <= 0) return 1;
  const exponent = Math.floor(Math.log10(range));
  const fraction = range / Math.pow(10, exponent);
  let niceFraction: number;
  if (round) {
    if (fraction < 1.5) niceFraction = 1;
    else if (fraction < 3) niceFraction = 2;
    else if (fraction < 7) niceFraction = 5;
    else niceFraction = 10;
  } else {
    if (fraction <= 1) niceFraction = 1;
    else if (fraction <= 2) niceFraction = 2;
    else if (fraction <= 5) niceFraction = 5;
    else niceFraction = 10;
  }
  return niceFraction * Math.pow(10, exponent);
}

export function computeNiceScale(
  rawMin: number,
  rawMax: number,
  options?: { targetTicks?: number; includeZero?: boolean; paddingRatio?: number },
): NiceScale {
  const targetTicks = Math.max(2, Math.min(12, options?.targetTicks ?? 5));
  let min = Number.isFinite(rawMin) ? rawMin : 0;
  let max = Number.isFinite(rawMax) ? rawMax : 1;

  if (options?.includeZero) {
    if (min > 0) min = 0;
    if (max < 0) max = 0;
  }

  if (min > max) {
    const tmp = min;
    min = max;
    max = tmp;
  }

  if (min === max) {
    if (min === 0) {
      min = 0;
      max = 1;
    } else {
      const pad = Math.abs(min) * 0.2 || 1;
      min = options?.includeZero && min > 0 ? 0 : min - pad;
      max = options?.includeZero && max < 0 ? 0 : max + pad;
    }
  } else if (options?.paddingRatio && options.paddingRatio > 0) {
    const span = max - min;
    if (!(options.includeZero && min === 0)) {
      min -= span * options.paddingRatio;
    }
    if (!(options.includeZero && max === 0)) {
      max += span * options.paddingRatio;
    }
  }

  const range = niceNumber(max - min, false);
  const step = niceNumber(range / Math.max(1, targetTicks - 1), true);
  const niceMin = Math.floor(min / step) * step;
  const niceMax = Math.ceil(max / step) * step;

  const ticks: number[] = [];
  const maxSteps = 20;
  const precision = Math.max(0, -Math.floor(Math.log10(step)) + 2);
  for (let i = 0; i <= maxSteps; i++) {
    const val = niceMin + i * step;
    const rounded = Number(val.toFixed(Math.min(10, precision)));
    if (rounded > niceMax + step * 1e-6) break;
    ticks.push(Object.is(rounded, -0) ? 0 : rounded);
    if (rounded >= niceMax - step * 1e-6) break;
  }

  if (ticks.length < 2) {
    ticks.push(niceMax);
  }

  return {
    min: ticks[0],
    max: ticks[ticks.length - 1],
    step,
    ticks,
  };
}

export function formatCompactNumber(value: number, maxDecimals = 2): string {
  if (!Number.isFinite(value)) return '—';
  const abs = Math.abs(value);
  const sign = value < 0 ? '-' : '';
  if (abs >= 1e12) return `${sign}${trimZeros((abs / 1e12).toFixed(maxDecimals))}T`;
  if (abs >= 1e9) return `${sign}${trimZeros((abs / 1e9).toFixed(maxDecimals))}B`;
  if (abs >= 1e6) return `${sign}${trimZeros((abs / 1e6).toFixed(maxDecimals))}M`;
  if (abs >= 1e3) return `${sign}${trimZeros((abs / 1e3).toFixed(maxDecimals))}K`;
  if (abs === 0) return '0';
  if (abs < 0.001) return value.toExponential(1);
  return `${sign}${trimZeros(abs.toFixed(maxDecimals))}`;
}

function trimZeros(formatted: string): string {
  if (!formatted.includes('.')) return formatted;
  return formatted.replace(/\.?0+$/, '');
}

export function formatChartValue(
  value: number | null | undefined,
  options?: {
    format?: ChartValueFormat;
    currencySymbol?: string;
    unit?: string;
    compact?: boolean;
    decimals?: number;
  },
): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const fmt = options?.format ?? 'number';
  const symbol = options?.currencySymbol || '$';
  const unit = options?.unit ? ` ${options.unit.trim()}` : '';
  const sign = value < 0 ? '-' : '';
  const abs = Math.abs(value);

  if (fmt === 'currency') {
    if (options?.compact && (abs >= 1000 || value === 0)) {
      return value === 0 ? `${symbol}0` : `${sign}${symbol}${formatCompactNumber(abs, 1)}`;
    }
    const decimals = options?.decimals ?? (Number.isInteger(value) && abs >= 100 ? 0 : 2);
    return `${sign}${symbol}${abs.toLocaleString('en-US', {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    })}`;
  }

  if (fmt === 'percent') {
    const decimals = options?.decimals ?? (Math.abs(value) < 10 ? 1 : 0);
    return `${trimZeros(value.toFixed(decimals))}%`;
  }

  if (fmt === 'compact' || (options?.compact && abs >= 10000)) {
    return `${formatCompactNumber(value, options?.decimals ?? 1)}${unit}`;
  }

  if (abs !== 0 && (abs >= 1e7 || abs < 1e-4)) {
    return `${value.toExponential(2)}${unit}`;
  }

  const decimals = options?.decimals ?? (Number.isInteger(value) ? 0 : abs >= 100 ? 1 : abs >= 1 ? 2 : 3);
  const formatted = value.toLocaleString('en-US', {
    maximumFractionDigits: decimals,
  });
  return `${formatted}${unit}`;
}

export function formatAxisTick(
  value: number,
  options?: { format?: ChartValueFormat; currencySymbol?: string; unit?: string },
): string {
  return formatChartValue(value, {
    format: options?.format,
    currencySymbol: options?.currencySymbol,
    unit: options?.unit,
    compact: true,
  });
}

export function quantileSorted(sorted: number[], p: number): number {
  if (sorted.length === 0) return NaN;
  if (sorted.length === 1) return sorted[0];
  const idx = (sorted.length - 1) * Math.max(0, Math.min(1, p));
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  const weight = idx - lo;
  return sorted[lo] * (1 - weight) + sorted[hi] * weight;
}

export function computeNumericStats(values: number[]): NumericStats | null {
  const clean = values.filter(v => Number.isFinite(v));
  if (clean.length === 0) return null;
  const sorted = [...clean].sort((a, b) => a - b);
  const count = sorted.length;
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const mean = sum / count;
  const variance =
    count > 1 ? sorted.reduce((acc, v) => acc + (v - mean) * (v - mean), 0) / (count - 1) : 0;
  const std = Math.sqrt(Math.max(0, variance));
  const q1 = quantileSorted(sorted, 0.25);
  const median = quantileSorted(sorted, 0.5);
  const q3 = quantileSorted(sorted, 0.75);
  return {
    count,
    sum,
    mean,
    median,
    min: sorted[0],
    max: sorted[count - 1],
    std,
    q1,
    q3,
    iqr: q3 - q1,
  };
}

export function computeBoxplotStats(values: number[]): ChartBoxplotStats | null {
  const stats = computeNumericStats(values);
  if (!stats) return null;
  const sorted = values.filter(v => Number.isFinite(v)).sort((a, b) => a - b);
  const lowerFence = stats.q1 - 1.5 * stats.iqr;
  const upperFence = stats.q3 + 1.5 * stats.iqr;

  const inliers = sorted.filter(v => v >= lowerFence && v <= upperFence);
  const outliers = sorted.filter(v => v < lowerFence || v > upperFence);
  const whiskerMin = inliers.length > 0 ? inliers[0] : stats.min;
  const whiskerMax = inliers.length > 0 ? inliers[inliers.length - 1] : stats.max;

  return {
    min: whiskerMin,
    q1: stats.q1,
    median: stats.median,
    q3: stats.q3,
    max: whiskerMax,
    mean: stats.mean,
    count: stats.count,
    outliers,
  };
}

export function computeHistogramBins(values: number[], requestedBins?: number): HistogramBin[] {
  const clean = values.filter(v => Number.isFinite(v));
  if (clean.length === 0) return [];
  const stats = computeNumericStats(clean)!;

  let binCount: number;
  if (typeof requestedBins === 'number' && Number.isFinite(requestedBins) && requestedBins >= 2) {
    binCount = Math.min(60, Math.max(2, Math.round(requestedBins)));
  } else if (stats.max === stats.min) {
    binCount = 1;
  } else {
    // Freedman-Diaconis rule with Sturges fallback
    const fdWidth = stats.iqr > 0 ? (2 * stats.iqr) / Math.cbrt(clean.length) : 0;
    const sturges = Math.ceil(Math.log2(clean.length) + 1);
    const fdBins = fdWidth > 0 ? Math.ceil((stats.max - stats.min) / fdWidth) : sturges;
    binCount = Math.max(4, Math.min(30, Number.isFinite(fdBins) && fdBins > 0 ? fdBins : sturges));
  }

  if (stats.max === stats.min) {
    return [
      {
        start: stats.min - 0.5,
        end: stats.max + 0.5,
        center: stats.min,
        count: clean.length,
        density: 1,
        label: formatChartValue(stats.min),
      },
    ];
  }

  const width = (stats.max - stats.min) / binCount;
  const bins: HistogramBin[] = Array.from({ length: binCount }, (_, i) => {
    const start = stats.min + i * width;
    const end = i === binCount - 1 ? stats.max : stats.min + (i + 1) * width;
    return {
      start,
      end,
      center: (start + end) / 2,
      count: 0,
      density: 0,
      label: `${formatCompactNumber(start, 2)}–${formatCompactNumber(end, 2)}`,
    };
  });

  for (const v of clean) {
    let idx = Math.floor((v - stats.min) / width);
    if (idx >= binCount) idx = binCount - 1;
    if (idx < 0) idx = 0;
    bins[idx].count++;
  }

  const total = clean.length;
  for (const bin of bins) {
    bin.density = width > 0 ? bin.count / (total * width) : 0;
  }

  return bins;
}

export function computeKdeCurve(
  values: number[],
  xMin: number,
  xMax: number,
  sampleCount = 64,
): Array<{ x: number; y: number }> {
  const clean = values.filter(v => Number.isFinite(v));
  if (clean.length < 2 || xMax <= xMin) return [];
  const stats = computeNumericStats(clean)!;
  const sigma = stats.std > 0 ? stats.std : (xMax - xMin) / 6;
  const iqrScale = stats.iqr > 0 ? stats.iqr / 1.34 : sigma;
  // Silverman's rule of thumb
  const bandwidth = Math.max(1e-6, 0.9 * Math.min(sigma, iqrScale) * Math.pow(clean.length, -0.2));
  const invSqrt2Pi = 1 / Math.sqrt(2 * Math.PI);

  const pts: Array<{ x: number; y: number }> = [];
  for (let i = 0; i < sampleCount; i++) {
    const x = xMin + (i / (sampleCount - 1)) * (xMax - xMin);
    let sum = 0;
    for (let j = 0; j < clean.length; j++) {
      const u = (x - clean[j]) / bandwidth;
      sum += Math.exp(-0.5 * u * u) * invSqrt2Pi;
    }
    pts.push({ x, y: sum / (clean.length * bandwidth) });
  }
  return pts;
}

export function computeLinearRegression(points: Array<{ x: number; y: number }>): LinearRegressionResult | null {
  const clean = points.filter(p => Number.isFinite(p.x) && Number.isFinite(p.y));
  const n = clean.length;
  if (n < 2) return null;

  let sumX = 0;
  let sumY = 0;
  for (const p of clean) {
    sumX += p.x;
    sumY += p.y;
  }
  const meanX = sumX / n;
  const meanY = sumY / n;

  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  for (const p of clean) {
    const dx = p.x - meanX;
    const dy = p.y - meanY;
    sxx += dx * dx;
    syy += dy * dy;
    sxy += dx * dy;
  }

  if (sxx <= 0) return null;
  const slope = sxy / sxx;
  const intercept = meanY - slope * meanX;
  const r = syy > 0 ? sxy / Math.sqrt(sxx * syy) : 0;
  const rSquared = Math.max(0, Math.min(1, r * r));

  const slopeStr = formatCompactNumber(slope, 3);
  const absIntercept = Math.abs(intercept);
  const sign = intercept >= 0 ? '+' : '−';
  const equation = `y = ${slopeStr}x ${sign} ${formatCompactNumber(absIntercept, 3)}`;

  return { slope, intercept, rSquared, r, equation };
}

export function computeWaterfallSteps(items: ChartWaterfallItem[]): ComputedWaterfallStep[] {
  let running = 0;
  const steps: ComputedWaterfallStep[] = [];

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const kind = item.kind ?? (i === 0 && items.length > 1 ? 'delta' : 'delta');
    if (kind === 'subtotal' || kind === 'total') {
      const val = typeof item.value === 'number' && Number.isFinite(item.value) ? item.value : running;
      steps.push({
        label: item.label,
        kind,
        value: val,
        start: 0,
        end: val,
        isPositive: val >= 0,
      });
      running = val;
    } else {
      const delta = typeof item.value === 'number' && Number.isFinite(item.value) ? item.value : 0;
      const start = running;
      const end = running + delta;
      steps.push({
        label: item.label,
        kind: 'delta',
        value: delta,
        start,
        end,
        isPositive: delta >= 0,
      });
      running = end;
    }
  }

  return steps;
}

export function computeFunnelSteps(
  slices: Array<{ label: string; value: number; color?: string }>,
  theme: EffectiveTheme,
): ComputedFunnelStep[] {
  if (slices.length === 0) return [];
  const firstVal = Math.max(1e-9, Math.abs(slices[0].value));
  return slices.map((slice, i) => {
    const prevVal = i === 0 ? slice.value : slices[i - 1].value;
    return {
      label: slice.label,
      value: slice.value,
      percentOfFirst: (slice.value / firstVal) * 100,
      conversionFromPrev: i === 0 ? 100 : prevVal > 0 ? (slice.value / prevVal) * 100 : 0,
      color: getSeriesColor(i, theme, slice.color),
    };
  });
}

export function computeHeatmapRange(
  values: Array<Array<number | null>>,
  explicitMin?: number,
  explicitMax?: number,
): { min: number; max: number; hasNegative: boolean } {
  let min = Infinity;
  let max = -Infinity;
  for (const row of values) {
    for (const v of row) {
      if (typeof v === 'number' && Number.isFinite(v)) {
        if (v < min) min = v;
        if (v > max) max = v;
      }
    }
  }
  if (!Number.isFinite(min)) {
    min = 0;
    max = 1;
  }
  const finalMin = typeof explicitMin === 'number' && Number.isFinite(explicitMin) ? explicitMin : min;
  const finalMax = typeof explicitMax === 'number' && Number.isFinite(explicitMax) ? explicitMax : max;
  return {
    min: finalMin,
    max: finalMax === finalMin ? finalMin + 1 : finalMax,
    hasNegative: finalMin < 0 && finalMax > 0,
  };
}

export function interpolateColorHex(a: [number, number, number], b: [number, number, number], t: number): string {
  const clamped = Math.max(0, Math.min(1, t));
  const r = Math.round(a[0] + (b[0] - a[0]) * clamped);
  const g = Math.round(a[1] + (b[1] - a[1]) * clamped);
  const bl = Math.round(a[2] + (b[2] - a[2]) * clamped);
  return `rgb(${r}, ${g}, ${bl})`;
}

export function getHeatmapCellColor(
  value: number,
  min: number,
  max: number,
  theme: EffectiveTheme,
  scheme?: 'default' | 'sequential' | 'diverging',
): { bg: string; text: string } {
  const isDiverging = scheme === 'diverging' || (scheme !== 'sequential' && min < 0 && max > 0);
  if (isDiverging) {
    const absMax = Math.max(Math.abs(min), Math.abs(max), 1e-9);
    const norm = Math.max(-1, Math.min(1, value / absMax));
    const neutral: [number, number, number] = theme === 'dark' ? [42, 40, 38] : [245, 245, 247];
    const negColor: [number, number, number] = theme === 'dark' ? [184, 92, 92] : [220, 76, 86];
    const posColor: [number, number, number] = theme === 'dark' ? [96, 152, 204] : [59, 114, 224];
    const bg =
      norm >= 0 ? interpolateColorHex(neutral, posColor, norm) : interpolateColorHex(neutral, negColor, -norm);
    const strong = Math.abs(norm) > 0.55;
    const text = strong ? '#ffffff' : theme === 'dark' ? '#e5e1dc' : '#1a1a1a';
    return { bg, text };
  }

  const t = max > min ? (value - min) / (max - min) : 0.5;
  const low: [number, number, number] = theme === 'dark' ? [38, 36, 44] : [241, 238, 255];
  const mid: [number, number, number] = theme === 'dark' ? [110, 88, 181] : [132, 96, 245];
  const high: [number, number, number] = theme === 'dark' ? [178, 161, 232] : [79, 44, 214];
  const bg = t <= 0.5 ? interpolateColorHex(low, mid, t * 2) : interpolateColorHex(mid, high, (t - 0.5) * 2);
  const text =
    theme === 'dark'
      ? t > 0.65
        ? '#171615'
        : '#ece8e2'
      : t > 0.5
        ? '#ffffff'
        : '#1a1a1a';
  return { bg, text };
}

export function buildChartComputedSummary(chart: ChartAttachment): ChartComputedSummary {
  const fmtOpts = {
    format: chart.valueFormat,
    currencySymbol: chart.currencySymbol,
    unit: chart.unit,
  };
  const metrics: Array<{ label: string; value: string }> = [];

  if (chart.chartType === 'histogram' && chart.histogramSeries?.length) {
    const allVals = chart.histogramSeries.flatMap(s => s.values).filter(v => Number.isFinite(v));
    const stats = computeNumericStats(allVals);
    if (stats) {
      metrics.push({ label: 'n', value: stats.count.toLocaleString('en-US') });
      metrics.push({ label: 'Mean', value: formatChartValue(stats.mean, fmtOpts) });
      metrics.push({ label: 'Median', value: formatChartValue(stats.median, fmtOpts) });
      metrics.push({ label: 'Std Dev', value: formatChartValue(stats.std, fmtOpts) });
      metrics.push({ label: 'Range', value: `${formatChartValue(stats.min, fmtOpts)} – ${formatChartValue(stats.max, fmtOpts)}` });
    }
    return { metrics };
  }

  if (chart.chartType === 'boxplot' && chart.boxplotGroups?.length) {
    metrics.push({ label: 'Groups', value: String(chart.boxplotGroups.length) });
    const medians = chart.boxplotGroups
      .map(g => g.stats?.median ?? (g.values ? computeBoxplotStats(g.values)?.median : undefined))
      .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
    if (medians.length > 0) {
      metrics.push({
        label: 'Median Range',
        value: `${formatChartValue(Math.min(...medians), fmtOpts)} – ${formatChartValue(Math.max(...medians), fmtOpts)}`,
      });
    }
    return { metrics };
  }

  if ((chart.chartType === 'scatter' || chart.chartType === 'bubble') && chart.scatterSeries?.length) {
    const allPoints = chart.scatterSeries.flatMap(s => s.points);
    metrics.push({ label: 'Points', value: allPoints.length.toLocaleString('en-US') });
    const reg = computeLinearRegression(allPoints);
    if (reg) {
      metrics.push({ label: 'R²', value: reg.rSquared.toFixed(3) });
      metrics.push({ label: 'r', value: reg.r.toFixed(3) });
      return { metrics, regression: reg };
    }
    return { metrics };
  }

  if ((chart.chartType === 'pie' || chart.chartType === 'donut') && chart.slices?.length) {
    const total = chart.slices.reduce((sum, s) => sum + (Number.isFinite(s.value) ? s.value : 0), 0);
    const largest = [...chart.slices].sort((a, b) => b.value - a.value)[0];
    metrics.push({ label: 'Total', value: formatChartValue(total, fmtOpts) });
    metrics.push({ label: 'Segments', value: String(chart.slices.length) });
    if (largest && total > 0) {
      metrics.push({ label: 'Largest', value: `${largest.label} (${((largest.value / total) * 100).toFixed(1)}%)` });
    }
    return { metrics };
  }

  if (chart.chartType === 'funnel' && chart.slices?.length) {
    const first = chart.slices[0]?.value ?? 0;
    const last = chart.slices[chart.slices.length - 1]?.value ?? 0;
    const overall = first > 0 ? (last / first) * 100 : 0;
    metrics.push({ label: 'Stages', value: String(chart.slices.length) });
    metrics.push({ label: 'Top of Funnel', value: formatChartValue(first, fmtOpts) });
    metrics.push({ label: 'Overall Conv.', value: `${overall.toFixed(1)}%` });
    return { metrics };
  }

  if (chart.chartType === 'waterfall' && chart.waterfallItems?.length) {
    const steps = computeWaterfallSteps(chart.waterfallItems);
    const startVal = steps[0]?.end ?? 0;
    const endVal = steps[steps.length - 1]?.end ?? 0;
    metrics.push({ label: 'Start', value: formatChartValue(startVal, fmtOpts) });
    metrics.push({ label: 'End', value: formatChartValue(endVal, fmtOpts) });
    const delta = endVal - startVal;
    const sign = delta >= 0 ? '+' : '';
    metrics.push({ label: 'Net Change', value: `${sign}${formatChartValue(delta, fmtOpts)}` });
    return { metrics };
  }

  if (chart.chartType === 'heatmap' && chart.heatmap) {
    const flat = chart.heatmap.values.flat().filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
    const stats = computeNumericStats(flat);
    if (stats) {
      metrics.push({ label: 'Cells', value: `${chart.heatmap.yLabels.length}×${chart.heatmap.xLabels.length}` });
      metrics.push({ label: 'Min', value: formatChartValue(stats.min, fmtOpts) });
      metrics.push({ label: 'Max', value: formatChartValue(stats.max, fmtOpts) });
      metrics.push({ label: 'Mean', value: formatChartValue(stats.mean, fmtOpts) });
    }
    return { metrics };
  }

  if (chart.series?.length) {
    const primarySeries = chart.series.filter(s => s.yAxis !== 'right');
    const targetSeries = primarySeries.length > 0 ? primarySeries : chart.series;
    const allNums = targetSeries.flatMap(s => s.data).filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
    const stats = computeNumericStats(allNums);
    if (stats) {
      if (targetSeries.length === 1 && chart.chartType !== 'radar') {
        metrics.push({ label: 'Total', value: formatChartValue(stats.sum, fmtOpts) });
      }
      metrics.push({ label: 'Mean', value: formatChartValue(stats.mean, fmtOpts) });
      metrics.push({ label: 'Min', value: formatChartValue(stats.min, fmtOpts) });
      metrics.push({ label: 'Max', value: formatChartValue(stats.max, fmtOpts) });
    }
  }

  return { metrics };
}

function escapeCsvCell(value: unknown): string {
  const str = value === null || value === undefined ? '' : String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function chartAttachmentToTable(chart: ChartAttachment): { headers: string[]; rows: string[][] } {
  if ((chart.chartType === 'pie' || chart.chartType === 'donut' || chart.chartType === 'funnel') && chart.slices?.length) {
    const total = chart.slices.reduce((sum, s) => sum + s.value, 0);
    const first = chart.slices[0]?.value || 1;
    const pctHeader = chart.chartType === 'funnel' ? '% of First' : 'Share %';
    return {
      headers: ['Label', chart.yLabel || 'Value', pctHeader],
      rows: chart.slices.map(s => [
        s.label,
        String(s.value),
        chart.chartType === 'funnel'
          ? `${((s.value / first) * 100).toFixed(1)}%`
          : total > 0
            ? `${((s.value / total) * 100).toFixed(1)}%`
            : '0%',
      ]),
    };
  }

  if ((chart.chartType === 'scatter' || chart.chartType === 'bubble') && chart.scatterSeries?.length) {
    const hasSize = chart.scatterSeries.some(s => s.points.some(p => p.size !== undefined));
    const hasLabel = chart.scatterSeries.some(s => s.points.some(p => Boolean(p.label)));
    const headers = ['Series', ...(hasLabel ? ['Label'] : []), chart.xLabel || 'X', chart.yLabel || 'Y', ...(hasSize ? ['Size'] : [])];
    const rows: string[][] = [];
    for (const s of chart.scatterSeries) {
      for (const p of s.points) {
        rows.push([
          s.name,
          ...(hasLabel ? [p.label || ''] : []),
          String(p.x),
          String(p.y),
          ...(hasSize ? [p.size !== undefined ? String(p.size) : ''] : []),
        ]);
      }
    }
    return { headers, rows };
  }

  if (chart.chartType === 'histogram' && chart.histogramSeries?.length) {
    const bins = computeHistogramBins(chart.histogramSeries[0].values, chart.bins);
    return {
      headers: ['Bin Range', 'Count', 'Density'],
      rows: bins.map(b => [b.label, String(b.count), b.density.toFixed(4)]),
    };
  }

  if (chart.chartType === 'boxplot' && chart.boxplotGroups?.length) {
    return {
      headers: ['Group', 'Min', 'Q1', 'Median', 'Q3', 'Max', 'Mean', 'Outliers'],
      rows: chart.boxplotGroups.map(g => {
        const st = g.stats ?? (g.values ? computeBoxplotStats(g.values) : null);
        if (!st) return [g.label, '', '', '', '', '', '', ''];
        return [
          g.label,
          String(Number(st.min.toFixed(4))),
          String(Number(st.q1.toFixed(4))),
          String(Number(st.median.toFixed(4))),
          String(Number(st.q3.toFixed(4))),
          String(Number(st.max.toFixed(4))),
          st.mean !== undefined ? String(Number(st.mean.toFixed(4))) : '',
          String(st.outliers?.length ?? 0),
        ];
      }),
    };
  }

  if (chart.chartType === 'heatmap' && chart.heatmap) {
    return {
      headers: [chart.yLabel || 'Row \\ Col', ...chart.heatmap.xLabels],
      rows: chart.heatmap.yLabels.map((yl, r) => [
        yl,
        ...chart.heatmap!.xLabels.map((_, c) => {
          const val = chart.heatmap!.values[r]?.[c];
          return val === null || val === undefined ? '' : String(val);
        }),
      ]),
    };
  }

  if (chart.chartType === 'waterfall' && chart.waterfallItems?.length) {
    const steps = computeWaterfallSteps(chart.waterfallItems);
    return {
      headers: ['Step', 'Type', 'Delta / Value', 'Running Total'],
      rows: steps.map(s => [s.label, s.kind, String(s.value), String(s.end)]),
    };
  }

  if (chart.categories?.length && chart.series?.length) {
    return {
      headers: [chart.xLabel || 'Category', ...chart.series.map(s => s.name)],
      rows: chart.categories.map((cat, idx) => [
        cat,
        ...chart.series!.map(s => {
          const val = s.data[idx];
          return val === null || val === undefined ? '' : String(val);
        }),
      ]),
    };
  }

  return { headers: [], rows: [] };
}

export function chartAttachmentToCsv(chart: ChartAttachment): string {
  const { headers, rows } = chartAttachmentToTable(chart);
  if (headers.length === 0) return '';
  return [headers, ...rows].map(row => row.map(escapeCsvCell).join(',')).join('\n');
}
