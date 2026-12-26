import { describe, expect, it } from '@jest/globals';
import {
  chartAttachmentToCsv,
  computeBoxplotStats,
  computeFunnelSteps,
  computeHistogramBins,
  computeKdeCurve,
  computeLinearRegression,
  computeNiceScale,
  computeNumericStats,
  computeWaterfallSteps,
  formatChartValue,
} from './chart-stats';
import type { ChartAttachment } from '../types/interfaces';

describe('chart-stats', () => {
  it('computes clean nice axis scales with optional zero anchor', () => {
    const scale = computeNiceScale(12, 94, { includeZero: true, targetTicks: 5 });
    expect(scale.min).toBe(0);
    expect(scale.max).toBeGreaterThanOrEqual(94);
    expect(scale.ticks.length).toBeGreaterThanOrEqual(3);
    expect(scale.ticks[0]).toBe(0);
  });

  it('formats currency, percent, compact, and standard numbers', () => {
    expect(formatChartValue(12500, { format: 'currency', currencySymbol: '$' })).toBe('$12,500');
    expect(formatChartValue(1500000, { format: 'currency', compact: true })).toBe('$1.5M');
    expect(formatChartValue(24.5, { format: 'percent' })).toBe('25%');
    expect(formatChartValue(3.45, { format: 'percent' })).toBe('3.5%');
    expect(formatChartValue(4200, { format: 'compact', unit: 'ms' })).toBe('4.2K ms');
  });

  it('computes numeric stats and Tukey boxplot quartiles with outliers', () => {
    const sample = [10, 12, 13, 14, 15, 16, 18, 19, 20, 60];
    const stats = computeNumericStats(sample)!;
    expect(stats.count).toBe(10);
    expect(stats.min).toBe(10);
    expect(stats.max).toBe(60);
    expect(stats.median).toBe(15.5);

    const box = computeBoxplotStats(sample)!;
    expect(box.outliers).toEqual([60]);
    expect(box.max).toBe(20);
    expect(box.min).toBe(10);
  });

  it('computes histogram bins and KDE curve cleanly', () => {
    const values = [1, 2, 2, 3, 3, 3, 4, 4, 5, 6, 7, 8];
    const bins = computeHistogramBins(values, 4);
    expect(bins).toHaveLength(4);
    expect(bins.reduce((s, b) => s + b.count, 0)).toBe(values.length);

    const kde = computeKdeCurve(values, 1, 8, 20);
    expect(kde).toHaveLength(20);
    expect(kde.every(p => Number.isFinite(p.y) && p.y >= 0)).toBe(true);
  });

  it('computes exact OLS linear regression for collinear points', () => {
    const reg = computeLinearRegression([
      { x: 1, y: 5 },
      { x: 2, y: 8 },
      { x: 3, y: 11 },
      { x: 4, y: 14 },
    ])!;
    expect(reg.slope).toBeCloseTo(3, 6);
    expect(reg.intercept).toBeCloseTo(2, 6);
    expect(reg.rSquared).toBeCloseTo(1, 6);
    expect(reg.equation).toContain('3x');
  });

  it('computes waterfall running totals and funnel conversion rates', () => {
    const steps = computeWaterfallSteps([
      { label: 'Start', value: 100, kind: 'total' },
      { label: 'New Sales', value: 45, kind: 'delta' },
      { label: 'Churn', value: -20, kind: 'delta' },
      { label: 'End', kind: 'total' },
    ]);
    expect(steps[3].value).toBe(125);
    expect(steps[3].end).toBe(125);

    const funnel = computeFunnelSteps(
      [
        { label: 'Visitors', value: 1000 },
        { label: 'Signups', value: 250 },
        { label: 'Paid', value: 50 },
      ],
      'light',
    );
    expect(funnel[1].percentOfFirst).toBeCloseTo(25, 5);
    expect(funnel[2].conversionFromPrev).toBeCloseTo(20, 5);
  });

  it('exports chart attachment to CSV', () => {
    const chart: ChartAttachment = {
      type: 'chart',
      id: 'c1',
      chartType: 'bar',
      title: 'Quarterly Sales',
      categories: ['Q1', 'Q2'],
      series: [{ name: 'Revenue', data: [100, 150] }],
    };
    expect(chartAttachmentToCsv(chart)).toBe('Category,Revenue\nQ1,100\nQ2,150');
  });
});
