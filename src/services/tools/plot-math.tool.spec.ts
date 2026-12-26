import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

let mockId = 0;
jest.mock('nanoid', () => ({ nanoid: () => `math-test-${++mockId}` }));
jest.mock('html2pdf.js', () => ({}));

import { plotMathTool } from './plot-math.tool';
import { toolService } from '../tool.service';
import state, { storeService } from '../../store/store';

describe('plot_math tool', () => {
  beforeEach(() => {
    mockId = 0;
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('plots 2D explicit functions with symbolic derivatives, roots, extrema, integral, and tangent', async () => {
    const result = await plotMathTool.execute({
      title: 'Cubic Polynomial Analysis',
      plot_type: '2d_explicit',
      expressions: [{ expr: 'x^3 - 3*x', label: 'f(x)' }],
      x_range: [-3, 3],
      integral: { from: 0, to: 2 },
      tangent: { at: 1 },
    });

    expect(result.status).toBe('rendered');
    expect(result.plotType).toBe('2d_explicit');
    expect(result.symbolic[0].derivative).toBeDefined();
    expect(result.analysis.roots.length).toBe(3);
    expect(result.analysis.extrema.length).toBe(2);
    // Integral of x^3 - 3x from 0 to 2 = [x^4/4 - 3x^2/2]_0^2 = 4 - 6 = -2
    expect(result.analysis.integral.value).toBeCloseTo(-2, 4);
    expect(result.analysis.tangent.slope).toBeCloseTo(0, 4);
  });

  it('auto-infers 3d_surface and computes symbolic partials and zStats', async () => {
    const result = await plotMathTool.execute({
      title: 'Ripple Wave Surface',
      expressions: [{ expr: 'sin(sqrt(x^2 + y^2 + 0.1))' }],
      x_range: [-4, 4],
      y_range: [-4, 4],
      colormap: 'plasma',
    });

    expect(result.status).toBe('rendered');
    expect(result.plotType).toBe('3d_surface');
    expect(result.symbolic[0].partialX).toBeDefined();
    expect(result.symbolic[0].partialY).toBeDefined();
    expect(result.analysis.zStats.max).toBeLessThanOrEqual(1.001);
    expect(result.attachment?.colormap).toBe('plasma');
  });

  it('supports polar, parametric, implicit, vector field, 3D parametric, and parameter sliders', async () => {
    const polar = await plotMathTool.execute({
      title: 'Rose Curve',
      expressions: [{ expr: '2 * cos(3 * theta)' }],
    });
    expect(polar.status).toBe('rendered');
    expect(polar.plotType).toBe('2d_polar');

    const implicit = await plotMathTool.execute({
      title: 'Unit Circle',
      expressions: [{ expr: 'x^2 + y^2 = 1' }],
    });
    expect(implicit.status).toBe('rendered');
    expect(implicit.plotType).toBe('2d_implicit');

    const param3d = await plotMathTool.execute({
      title: '3D Helix',
      plot_type: '3d_parametric',
      expressions: [{ x_expr: 'cos(t)', y_expr: 'sin(t)', z_expr: 't / (2*pi)' }],
      t_range: [0, 12.566],
    });
    expect(param3d.status).toBe('rendered');

    const sliders = await plotMathTool.execute({
      title: 'Damped Sine',
      expressions: [{ expr: 'a * sin(b * x)' }],
      parameters: [
        { name: 'a', value: 1, min: 0.2, max: 3, step: 0.1 },
        { name: 'b', value: 2, min: 0.5, max: 5, step: 0.1 },
      ],
    });
    expect(sliders.status).toBe('rendered');
    expect(sliders.attachment?.parameters).toHaveLength(2);
  });

  it('rejects disallowed symbols and missing expressions', async () => {
    const empty = await plotMathTool.execute({ title: 'Empty' });
    expect(empty.error).toMatch(/at least one/i);

    const unsafe = await plotMathTool.execute({ title: 'Unsafe', expression: 'import("os")' });
    expect(unsafe.error).toMatch(/invalid mathematical expression/i);
  });

  it('omits large math-plot attachment from tool log message while returning attachment', async () => {
    state.activeConversationId = 'conv-math';
    state.activeMessages = [];
    jest.spyOn(storeService, 'commitMessageToDB').mockResolvedValue(undefined as any);

    const attachments = await toolService.executeToolCalls(
      [
        {
          function: {
            name: 'plot_math',
            arguments: { title: 'Sine', expression: 'sin(x)' },
          },
        },
      ],
      'conv-math',
      'wf-math',
    );

    expect(attachments).toHaveLength(1);
    expect(attachments[0].type).toBe('math-plot');

    const toolMsg = state.activeMessages.find(m => m.role === 'tool' && m.name === 'plot_math');
    expect(toolMsg).toBeDefined();
    const parsed = JSON.parse(toolMsg!.content);
    expect(parsed.status).toBe('rendered');
    expect(parsed.attachment).toBeUndefined();
  });
});
