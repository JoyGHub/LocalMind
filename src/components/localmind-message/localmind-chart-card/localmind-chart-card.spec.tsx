import { newSpecPage } from '@stencil/core/testing';
import { describe, expect, it, jest } from '@jest/globals';
import { LocalMindChartCard } from './localmind-chart-card';
import type { ChartAttachment } from '../../../types/interfaces';

describe('localmind-chart-card', () => {
  const sampleBarChart: ChartAttachment = {
    type: 'chart',
    id: 'chart-1',
    chartType: 'bar',
    title: 'Quarterly Revenue vs Cost',
    subtitle: 'FY 2026',
    valueFormat: 'currency',
    categories: ['Q1', 'Q2', 'Q3'],
    series: [
      { name: 'Revenue', data: [120, 150, 190] },
      { name: 'Cost', data: [80, 95, 110] },
    ],
  };

  it('renders chart SVG, summary metrics, legend, and toggles to Data table view', async () => {
    const page = await newSpecPage({
      components: [LocalMindChartCard],
      html: '<localmind-chart-card></localmind-chart-card>',
    });

    page.rootInstance.chart = sampleBarChart;
    await page.waitForChanges();

    const root = page.root!.shadowRoot!;
    expect(root.querySelector('.chart-title')?.textContent).toBe('Quarterly Revenue vs Cost');
    expect(root.querySelector('.chart-type-badge')?.textContent).toBe('Bar Chart');
    expect(root.querySelector('svg.chart-svg')).not.toBeNull();
    expect(root.querySelectorAll('.chart-legend-item').length).toBe(2);

    const toggleBtns = Array.from(root.querySelectorAll('.chart-toggle-btn')) as HTMLButtonElement[];
    const dataBtn = toggleBtns.find(b => b.textContent?.trim() === 'Data')!;
    dataBtn.click();
    await page.waitForChanges();

    expect(root.querySelector('svg.chart-svg')).toBeNull();
    expect(root.querySelector('table.chart-data-table')).not.toBeNull();
    expect(root.querySelectorAll('table.chart-data-table tbody tr').length).toBe(3);
  });

  it('toggles series visibility via legend button and emits fullscreenChartRequested', async () => {
    const page = await newSpecPage({
      components: [LocalMindChartCard],
      html: '<localmind-chart-card></localmind-chart-card>',
    });

    page.rootInstance.chart = sampleBarChart;
    await page.waitForChanges();

    const root = page.root!.shadowRoot!;
    const firstLegend = root.querySelector('.chart-legend-item') as HTMLButtonElement;
    firstLegend.click();
    await page.waitForChanges();
    expect(firstLegend.classList.contains('is-hidden')).toBe(true);

    const onFullscreen = jest.fn();
    page.root!.addEventListener('fullscreenChartRequested', onFullscreen);
    const fsBtn = root.querySelector('button[aria-label="View chart fullscreen"]') as HTMLButtonElement;
    fsBtn.click();

    expect(onFullscreen).toHaveBeenCalledTimes(1);
    expect((onFullscreen.mock.calls[0][0] as CustomEvent).detail).toEqual({ chart: sampleBarChart });
  });
});
