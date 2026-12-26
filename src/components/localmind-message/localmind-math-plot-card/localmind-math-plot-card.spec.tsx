import { newSpecPage } from '@stencil/core/testing';
import { describe, expect, it, jest } from '@jest/globals';
import { LocalMindMathPlotCard } from './localmind-math-plot-card';
import type { MathPlotAttachment } from '../../../types/interfaces';

describe('localmind-math-plot-card', () => {
  const sample2DPlot: MathPlotAttachment = {
    type: 'math-plot',
    id: 'mp-1',
    plotType: '2d_explicit',
    title: 'Cubic Function',
    expressions: [
      {
        id: 'expr_1',
        label: 'f(x) = x^3 - 3*x',
        expr: 'x^3 - 3*x',
        color: '#633cff',
        latex: 'x^3 - 3 x',
        derivative: '3 * x ^ 2 - 3',
        derivativeLatex: '3 x^2 - 3',
      },
    ],
    xRange: [-3, 3],
    yRange: [-5, 5],
    showGrid: true,
    showKeyPoints: true,
    parameters: [{ name: 'a', value: 1, min: -2, max: 2, step: 0.1 }],
    analysis: {
      roots: [{ x: 0, expressionIndex: 0, label: 'x = 0' }],
      extrema: [{ x: 1, y: -2, kind: 'min', expressionIndex: 0, label: 'Min (1, -2)' }],
    },
  };

  const sample3DPlot: MathPlotAttachment = {
    type: 'math-plot',
    id: 'mp-3d',
    plotType: '3d_surface',
    title: 'Saddle Surface',
    expressions: [
      {
        id: 'expr_1',
        label: 'z = x^2 - y^2',
        expr: 'x^2 - y^2',
        color: '#633cff',
        latex: 'z = x^2 - y^2',
        partialX: '2 * x',
        partialXLatex: '2 x',
        partialY: '-2 * y',
        partialYLatex: '-2 y',
      },
    ],
    xRange: [-3, 3],
    yRange: [-3, 3],
    colormap: 'viridis',
    wireframe: true,
    showContours: true,
    analysis: { zStats: { min: -9, max: 9 } },
  };

  it('renders 2D SVG plot, sliders, and toggles symbolic analysis drawer', async () => {
    const page = await newSpecPage({
      components: [LocalMindMathPlotCard],
      html: '<localmind-math-plot-card></localmind-math-plot-card>',
    });

    page.rootInstance.plot = sample2DPlot;
    await page.waitForChanges();

    const root = page.root!.shadowRoot!;
    expect(root.querySelector('.math-title')?.textContent).toBe('Cubic Function');
    expect(root.querySelector('svg.math-svg')).not.toBeNull();
    expect(root.querySelector('.math-params-bar')).not.toBeNull();
    expect(root.querySelector('.math-analysis-drawer')).toBeNull();

    const pills = Array.from(root.querySelectorAll('.math-pill-btn')) as HTMLButtonElement[];
    const analysisBtn = pills.find(b => b.textContent?.trim() === 'Analysis')!;
    analysisBtn.click();
    await page.waitForChanges();

    expect(root.querySelector('.math-analysis-drawer')).not.toBeNull();
  });

  it('renders 3D canvas viewport with camera presets and emits fullscreenMathPlotRequested', async () => {
    const page = await newSpecPage({
      components: [LocalMindMathPlotCard],
      html: '<localmind-math-plot-card></localmind-math-plot-card>',
    });

    page.rootInstance.plot = sample3DPlot;
    await page.waitForChanges();

    const root = page.root!.shadowRoot!;
    expect(root.querySelector('canvas.math-canvas')).not.toBeNull();
    expect(root.querySelector('.math-cam-toggle')).not.toBeNull();

    const onFullscreen = jest.fn();
    page.root!.addEventListener('fullscreenMathPlotRequested', onFullscreen);
    const fsBtn = root.querySelector('button[aria-label="View math plot fullscreen"]') as HTMLButtonElement;
    fsBtn.click();

    expect(onFullscreen).toHaveBeenCalledTimes(1);
    expect((onFullscreen.mock.calls[0][0] as CustomEvent).detail).toEqual({ plot: sample3DPlot });
  });
});
