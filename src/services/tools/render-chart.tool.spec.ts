import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

let mockId = 0;
jest.mock('nanoid', () => ({ nanoid: () => `chart-test-${++mockId}` }));
jest.mock('html2pdf.js', () => ({}));

import { renderChartTool } from './render-chart.tool';
import { toolService } from '../tool.service';
import state, { storeService } from '../../store/store';

describe('render_chart tool', () => {
  beforeEach(() => {
    mockId = 0;
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('renders a bar chart from tabular rows automatically', async () => {
    const result = await renderChartTool.execute({
      chart_type: 'bar',
      title: 'Quarterly Revenue',
      value_format: 'currency',
      rows: [
        { quarter: 'Q1', revenue: 120000, profit: 32000 },
        { quarter: 'Q2', revenue: 155000, profit: 45000 },
        { quarter: 'Q3', revenue: 180000, profit: 58000 },
      ],
    });

    expect(result.status).toBe('rendered');
    expect(result.attachment?.type).toBe('chart');
    expect(result.attachment?.categories).toEqual(['Q1', 'Q2', 'Q3']);
    expect(result.attachment?.series?.map((s: any) => s.name)).toEqual(['revenue', 'profit']);
    expect(result.summaryMetrics.length).toBeGreaterThan(0);
  });

  it('renders a scatter plot with OLS regression summary', async () => {
    const result = await renderChartTool.execute({
      chart_type: 'scatter',
      title: 'Ad Spend vs Conversions',
      show_trendline: true,
      points: [
        { x: 10, y: 22 },
        { x: 20, y: 41 },
        { x: 30, y: 63 },
        { x: 40, y: 79 },
      ],
    });

    expect(result.status).toBe('rendered');
    expect(result.regression).toBeDefined();
    expect(result.regression.rSquared).toBeGreaterThan(0.99);
    expect(result.attachment?.showTrendline).toBe(true);
  });

  it('renders statistical histogram, boxplot, heatmap, waterfall, and funnel charts', async () => {
    const hist = await renderChartTool.execute({
      chart_type: 'histogram',
      title: 'Latency Distribution',
      values: [12, 15, 18, 19, 22, 25, 25, 28, 31, 45],
      show_kde: true,
    });
    expect(hist.status).toBe('rendered');
    expect(hist.binCount).toBeGreaterThanOrEqual(4);

    const box = await renderChartTool.execute({
      chart_type: 'boxplot',
      title: 'Response Time by Region',
      boxplot_groups: [
        { label: 'US-East', values: [10, 12, 14, 15, 16, 19, 42] },
        { label: 'EU-West', values: [18, 20, 22, 23, 25, 29] },
      ],
    });
    expect(box.status).toBe('rendered');
    expect(box.attachment?.boxplotGroups?.[0]?.stats?.outliers).toEqual([42]);

    const hm = await renderChartTool.execute({
      chart_type: 'heatmap',
      title: 'Correlation Matrix',
      heatmap: {
        x_labels: ['A', 'B'],
        y_labels: ['A', 'B'],
        values: [
          [1, -0.6],
          [-0.6, 1],
        ],
      },
    });
    expect(hm.status).toBe('rendered');

    const wf = await renderChartTool.execute({
      chart_type: 'waterfall',
      title: 'ARR Bridge',
      waterfall_items: [
        { label: 'Start ARR', value: 500, kind: 'total' },
        { label: 'Expansion', value: 120, kind: 'delta' },
        { label: 'Churn', value: -40, kind: 'delta' },
        { label: 'End ARR', kind: 'total' },
      ],
    });
    expect(wf.status).toBe('rendered');
    expect(wf.finalValue).toBe(580);

    const funnel = await renderChartTool.execute({
      chart_type: 'funnel',
      title: 'Checkout Funnel',
      slices: [
        { label: 'Visit', value: 5000 },
        { label: 'Cart', value: 1200 },
        { label: 'Purchase', value: 300 },
      ],
    });
    expect(funnel.status).toBe('rendered');
  });

  it('returns clear errors on invalid chart type or missing data', async () => {
    const badType = await renderChartTool.execute({ chart_type: 'unknown_viz', title: 'Bad' });
    expect(badType.error).toMatch(/unsupported chart_type/i);

    const missingData = await renderChartTool.execute({ chart_type: 'line', title: 'Empty' });
    expect(missingData.error).toMatch(/requires/i);
  });

  it('omits large chart attachment payload from tool log message while returning attachment', async () => {
    state.activeConversationId = 'conv-chart';
    state.activeMessages = [];
    jest.spyOn(storeService, 'commitMessageToDB').mockResolvedValue(undefined as any);

    const attachments = await toolService.executeToolCalls(
      [
        {
          function: {
            name: 'render_chart',
            arguments: {
              chart_type: 'donut',
              title: 'Market Share',
              slices: [
                { label: 'Alpha', value: 60 },
                { label: 'Beta', value: 40 },
              ],
            },
          },
        },
      ],
      'conv-chart',
      'wf-chart',
    );

    expect(attachments).toHaveLength(1);
    expect(attachments[0].type).toBe('chart');

    const toolMsg = state.activeMessages.find(m => m.role === 'tool' && m.name === 'render_chart');
    expect(toolMsg).toBeDefined();
    const parsed = JSON.parse(toolMsg!.content);
    expect(parsed.status).toBe('rendered');
    expect(parsed.attachment).toBeUndefined();
  });
});
