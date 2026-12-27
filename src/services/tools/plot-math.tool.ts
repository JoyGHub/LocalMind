import type {
  MathColormapName,
  MathPlotAnalysis,
  MathPlotAttachment,
  MathPlotExpression,
  MathPlotParameter,
  MathPlotPoint,
  MathPlotType,
} from '../../types/interfaces';
import { LIGHT_CHART_PALETTE } from '../../utils/chart-stats';
import {
  analyzeSymbolic1D,
  analyzeSymbolic2D,
  compileSafeMathExpression,
  evaluateReal,
  findExtremaInRange,
  findInflectionsInRange,
  findRootsInRange,
  formatMathCoord,
  integrateDefinite,
  normalizeMathExpression,
  numericDerivative,
} from '../../utils/math-eval';
import { buildSurfaceMesh3D } from '../../utils/math-3d-renderer';
import type { ToolDefinition } from './tool.interface';

let mathPlotIdCounter = 0;

function createMathPlotId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `mathplot_${crypto.randomUUID()}`;
  }
  return `mathplot_${Date.now().toString(36)}_${++mathPlotIdCounter}`;
}

const VALID_PLOT_TYPES = new Set<MathPlotType>([
  '2d_explicit',
  '2d_parametric',
  '2d_polar',
  '2d_implicit',
  '2d_vector_field',
  '3d_surface',
  '3d_parametric',
]);

const VALID_COLORMAPS = new Set<MathColormapName>(['viridis', 'coolwarm', 'plasma', 'accent']);

function parseRange(raw: unknown, fallback: [number, number]): [number, number] {
  if (Array.isArray(raw) && raw.length >= 2) {
    const a = Number(raw[0]);
    const b = Number(raw[1]);
    if (Number.isFinite(a) && Number.isFinite(b) && a !== b) {
      return a < b ? [a, b] : [b, a];
    }
  }
  return fallback;
}

function parseOptionalRange(raw: unknown): [number, number] | undefined {
  if (Array.isArray(raw) && raw.length >= 2) {
    const a = Number(raw[0]);
    const b = Number(raw[1]);
    if (Number.isFinite(a) && Number.isFinite(b) && a !== b) {
      return a < b ? [a, b] : [b, a];
    }
  }
  return undefined;
}

function normalizeParameters(raw: unknown): MathPlotParameter[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const reserved = new Set(['x', 'y', 'z', 't', 'u', 'v', 'theta', 'pi', 'e', 'tau', 'phi', 'i']);
  const params: MathPlotParameter[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const name = typeof obj.name === 'string' ? obj.name.trim() : '';
    if (!name || !/^[a-zA-Z][a-zA-Z0-9_]*$/.test(name) || reserved.has(name)) continue;
    const min = Number(obj.min ?? -5);
    const max = Number(obj.max ?? 5);
    if (!Number.isFinite(min) || !Number.isFinite(max) || min === max) continue;
    const lo = Math.min(min, max);
    const hi = Math.max(min, max);
    const rawVal = Number(obj.value ?? (lo + hi) * 0.5);
    const value = Number.isFinite(rawVal) ? Math.max(lo, Math.min(hi, rawVal)) : (lo + hi) * 0.5;
    const rawStep = Number(obj.step);
    const step = Number.isFinite(rawStep) && rawStep > 0 ? rawStep : Number(((hi - lo) / 100).toPrecision(2)) || 0.1;
    params.push({
      name,
      value,
      min: lo,
      max: hi,
      step,
      ...(typeof obj.label === 'string' && obj.label.trim() ? { label: obj.label.trim() } : {}),
    });
  }
  return params.length > 0 ? params.slice(0, 6) : undefined;
}

function normalizePoints(raw: unknown): MathPlotPoint[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const pts: MathPlotPoint[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const x = Number(obj.x);
    const y = Number(obj.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    const z = obj.z !== undefined ? Number(obj.z) : undefined;
    pts.push({
      x,
      y,
      ...(z !== undefined && Number.isFinite(z) ? { z } : {}),
      ...(typeof obj.label === 'string' && obj.label.trim() ? { label: obj.label.trim() } : {}),
      ...(typeof obj.color === 'string' && obj.color.trim() ? { color: obj.color.trim() } : {}),
    });
  }
  return pts.length > 0 ? pts.slice(0, 50) : undefined;
}

interface RawExpressionInput {
  expr?: string;
  expression?: string;
  x_expr?: string;
  y_expr?: string;
  z_expr?: string;
  dx_expr?: string;
  dy_expr?: string;
  r_expr?: string;
  label?: string;
  color?: string;
  dashed?: boolean;
}

function inferPlotType(rawType: unknown, items: RawExpressionInput[]): MathPlotType {
  if (typeof rawType === 'string') {
    const norm = rawType.trim().toLowerCase().replace(/[\s-]+/g, '_');
    if (VALID_PLOT_TYPES.has(norm as MathPlotType)) return norm as MathPlotType;
    if (norm === '2d' || norm === 'explicit' || norm === 'function') return '2d_explicit';
    if (norm === 'parametric' || norm === 'parametric_2d') return '2d_parametric';
    if (norm === 'polar') return '2d_polar';
    if (norm === 'implicit' || norm === 'contour') return '2d_implicit';
    if (norm === 'vector' || norm === 'vector_field' || norm === 'slope_field') return '2d_vector_field';
    if (norm === '3d' || norm === 'surface' || norm === '3d_function') return '3d_surface';
    if (norm === 'parametric_3d' || norm === '3d_curve' || norm === '3d_parametric_surface') return '3d_parametric';
  }

  const first = items[0];
  if (!first) return '2d_explicit';
  if (first.dx_expr || first.dy_expr) return '2d_vector_field';
  if (first.x_expr && first.y_expr && first.z_expr) return '3d_parametric';
  if (first.x_expr && first.y_expr) return '2d_parametric';
  if (first.r_expr) return '2d_polar';

  const expr = String(first.expr || first.expression || '').trim();
  if (/\btheta\b|θ/i.test(expr)) return '2d_polar';
  if (/^\s*z\s*=|^\s*f\s*\(\s*x\s*,\s*y\s*\)\s*=/i.test(expr)) return '3d_surface';
  if (expr.includes('=') && !/^\s*(?:y|f\s*\(\s*x\s*\))\s*=/i.test(expr)) return '2d_implicit';
  // If expression references both x and y without leading y = ...
  const stripped = normalizeMathExpression(expr);
  if (/\bx\b/.test(stripped) && /\by\b/.test(stripped)) return '3d_surface';
  return '2d_explicit';
}

export interface PlotMathArgs {
  title: string;
  subtitle?: string;
  plot_type?: string;
  expressions?: Array<string | RawExpressionInput>;
  expression?: string;
  x_range?: [number, number];
  y_range?: [number, number];
  z_range?: [number, number];
  t_range?: [number, number];
  u_range?: [number, number];
  v_range?: [number, number];
  x_label?: string;
  y_label?: string;
  z_label?: string;
  equal_aspect?: boolean;
  show_grid?: boolean;
  show_derivatives?: boolean;
  show_second_derivatives?: boolean;
  show_key_points?: boolean;
  integral?: { from: number; to: number; expression_index?: number };
  tangent?: { at: number; expression_index?: number };
  points?: Array<{ x: number; y: number; z?: number; label?: string; color?: string }>;
  parameters?: Array<{ name: string; value?: number; min?: number; max?: number; step?: number; label?: string }>;
  resolution?: number;
  colormap?: string;
  wireframe?: boolean;
  show_contours?: boolean;
}

export const plotMathTool: ToolDefinition = {
  name: 'plot_math',
  description:
    'Plot symbolic mathematical functions and interactive 2D/3D visualizations inline in the chat with real-time pan/zoom/3D orbit, KaTeX symbolic formulas, automatic symbolic differentiation (f\'(x), f\'\'(x), ∂f/∂x, ∂f/∂y), root/extrema/inflection/intersection detection, definite integral shading, tangent lines, and live parameter sliders. ' +
    'Supports 7 plot modes: "2d_explicit" (y = f(x)), "2d_parametric" (x(t), y(t)), "2d_polar" (r(theta)), "2d_implicit" (F(x, y) = 0 via Marching Squares), "2d_vector_field" (dx(x, y), dy(x, y) or slope field), "3d_surface" (interactive rotatable z = f(x, y) with lighting, contours, and colormaps), and "3d_parametric" (3D space curves (x(t), y(t), z(t)) or parametric surfaces (x(u,v), y(u,v), z(u,v))). ' +
    'Use standard math expressions (e.g., "sin(x) * exp(-0.2 * x)", "sin(sqrt(x^2 + y^2)) / sqrt(x^2 + y^2)", "x^2 + y^2 = 9"). Use this tool whenever the user wants to graph equations, explore calculus/derivatives/integrals, inspect vector fields, or visualize 3D mathematical surfaces.',
  parameters: {
    type: 'object',
    properties: {
      title: {
        type: 'string',
        description: 'Short descriptive title for the math plot card.',
      },
      subtitle: {
        type: 'string',
        description: 'Optional concise subtitle or domain note.',
      },
      plot_type: {
        type: 'string',
        enum: [
          '2d_explicit',
          '2d_parametric',
          '2d_polar',
          '2d_implicit',
          '2d_vector_field',
          '3d_surface',
          '3d_parametric',
        ],
        description:
          'Plot mode. Auto-inferred from the expressions if omitted (e.g., expressions with x and y default to 3d_surface; implicit equations with "=" default to 2d_implicit).',
      },
      expressions: {
        type: 'array',
        items: { type: 'object' },
        description:
          'Array of expressions to plot. Each item can be an object: { expr?, x_expr?, y_expr?, z_expr?, dx_expr?, dy_expr?, label?, color?, dashed? } (plain expression strings are also accepted). For 2d_explicit use expr in x; for 2d_polar use expr in theta; for 2d_implicit use expr in x,y (e.g. "x^2 + y^2 = 9"); for 3d_surface use expr in x,y; for 2d_parametric use x_expr & y_expr in t; for 3d_parametric use x_expr, y_expr, z_expr in t (curve) or u,v (surface); for 2d_vector_field use dx_expr & dy_expr in x,y.',
      },
      expression: {
        type: 'string',
        description: 'Convenience shorthand for plotting a single expression string.',
      },
      x_range: {
        type: 'array',
        items: { type: 'number' },
        description: 'X-axis domain [min, max] (default [-10, 10] for 2D, [-5, 5] for 3D).',
      },
      y_range: {
        type: 'array',
        items: { type: 'number' },
        description: 'Optional Y-axis range [min, max]. Auto-scaled for 2d_explicit; defaults to [-5, 5] for 3D/implicit/vector fields.',
      },
      z_range: {
        type: 'array',
        items: { type: 'number' },
        description: 'Optional Z-axis range [min, max] for 3D plots (auto-fitted from surface values when omitted).',
      },
      t_range: {
        type: 'array',
        items: { type: 'number' },
        description: 'Parameter range [min, max] for 2d_parametric, 2d_polar (theta), or 3d_parametric space curves (default [0, 2*pi]).',
      },
      u_range: {
        type: 'array',
        items: { type: 'number' },
        description: 'Parameter u range [min, max] for 3d_parametric surfaces (default [0, 2*pi]).',
      },
      v_range: {
        type: 'array',
        items: { type: 'number' },
        description: 'Parameter v range [min, max] for 3d_parametric surfaces (default [0, 2*pi]).',
      },
      x_label: {
        type: 'string',
        description: 'Optional X-axis label (default "x").',
      },
      y_label: {
        type: 'string',
        description: 'Optional Y-axis label (default "y").',
      },
      z_label: {
        type: 'string',
        description: 'Optional Z-axis label for 3D plots (default "z").',
      },
      equal_aspect: {
        type: 'boolean',
        description: 'Lock equal 1:1 X/Y aspect ratio (recommended for circles, polar curves, and geometry).',
      },
      show_grid: {
        type: 'boolean',
        description: 'Display coordinate gridlines (default true).',
      },
      show_derivatives: {
        type: 'boolean',
        description: 'Overlay symbolic first derivative f\'(x) curves on 2d_explicit plots (default false).',
      },
      show_second_derivatives: {
        type: 'boolean',
        description: 'Overlay symbolic second derivative f\'\'(x) curves on 2d_explicit plots (default false).',
      },
      show_key_points: {
        type: 'boolean',
        description: 'Annotate automatically detected roots, local extrema, and intersections on 2d_explicit plots (default true).',
      },
      integral: {
        type: 'object',
        description: 'Optional definite integral shading for 2d_explicit: { from: number, to: number, expression_index?: number }.',
      },
      tangent: {
        type: 'object',
        description: 'Optional tangent line for 2d_explicit: { at: number, expression_index?: number }.',
      },
      points: {
        type: 'array',
        items: { type: 'object' },
        description: 'Optional highlighted custom points: [{ x, y, z?, label?, color? }].',
      },
      parameters: {
        type: 'array',
        items: { type: 'object' },
        description:
          'Optional interactive Desmos-style parameter sliders usable inside expressions: [{ name, value, min, max, step?, label? }].',
      },
      resolution: {
        type: 'number',
        minimum: 12,
        maximum: 64,
        description: 'Optional 3D mesh grid resolution per axis (default 36).',
      },
      colormap: {
        type: 'string',
        enum: ['viridis', 'coolwarm', 'plasma', 'accent'],
        description: '3D surface height colormap (default "viridis").',
      },
      wireframe: {
        type: 'boolean',
        description: 'Show subtle mesh wireframe overlay on 3D surfaces (default true).',
      },
      show_contours: {
        type: 'boolean',
        description: 'Project contour level lines onto the base XY plane for 3D surfaces (default true).',
      },
    },
    required: ['title'],
  },
  execute: async (args: PlotMathArgs) => {
    const title = typeof args?.title === 'string' ? args.title.trim() : '';
    if (!title) {
      return { error: 'A plot title is required.' };
    }

    const rawItems: RawExpressionInput[] = [];
    if (Array.isArray(args?.expressions) && args.expressions.length > 0) {
      for (const item of args.expressions) {
        if (typeof item === 'string' && item.trim()) {
          rawItems.push({ expr: item.trim() });
        } else if (item && typeof item === 'object') {
          rawItems.push(item);
        }
      }
    } else if (typeof args?.expression === 'string' && args.expression.trim()) {
      rawItems.push({ expr: args.expression.trim() });
    }

    if (rawItems.length === 0) {
      return {
        error: 'Provide at least one mathematical expression in `expressions` (or `expression`).',
      };
    }

    const plotType = inferPlotType(args?.plot_type, rawItems);
    const parameters = normalizeParameters(args?.parameters);
    const paramNames = parameters ? parameters.map(p => p.name) : [];
    const paramScope: Record<string, number> = {};
    for (const p of parameters ?? []) {
      paramScope[p.name] = p.value;
    }

    const is3D = plotType === '3d_surface' || plotType === '3d_parametric';
    const defaultXRange: [number, number] = is3D || plotType === '2d_implicit' || plotType === '2d_vector_field' ? [-5, 5] : [-10, 10];
    const xRange = parseRange(args?.x_range, defaultXRange);
    const yRange =
      parseOptionalRange(args?.y_range) ??
      (is3D || plotType === '2d_implicit' || plotType === '2d_vector_field' ? [-5, 5] : undefined);
    const zRange = parseOptionalRange(args?.z_range);
    const tRange =
      plotType === '2d_parametric' || plotType === '2d_polar' || plotType === '3d_parametric'
        ? parseRange(args?.t_range, [0, Number((2 * Math.PI).toFixed(6))])
        : undefined;
    const uRange = plotType === '3d_parametric' ? parseRange(args?.u_range ?? args?.t_range, [0, Number((2 * Math.PI).toFixed(6))]) : undefined;
    const vRange = plotType === '3d_parametric' ? parseOptionalRange(args?.v_range) : undefined;

    const normalizedExpressions: MathPlotExpression[] = [];
    const compiled1DEvaluators: Array<(x: number) => number> = [];
    const compiled1DDerivatives: Array<((x: number) => number) | undefined> = [];
    const compiled1DSecondDerivatives: Array<((x: number) => number) | undefined> = [];
    const compiledSurfaceEvaluators: Array<(x: number, y: number) => number> = [];

    try {
      for (let i = 0; i < Math.min(rawItems.length, 8); i++) {
        const item = rawItems[i];
        const color =
          typeof item.color === 'string' && /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(item.color.trim())
            ? item.color.trim()
            : LIGHT_CHART_PALETTE[i % LIGHT_CHART_PALETTE.length];
        const dashed = item.dashed === true;
        const exprId = `expr_${i + 1}`;

        if (plotType === '2d_explicit') {
          const rawExpr = String(item.expr || item.expression || '').trim();
          if (!rawExpr) throw new Error(`Expression #${i + 1} is missing \`expr\`.`);
          const sym = analyzeSymbolic1D(rawExpr, 'x', paramNames);
          const compiled = compileSafeMathExpression(rawExpr, ['x', ...paramNames]);
          const fn = (x: number) => evaluateReal(compiled.compiled, { ...paramScope, x });
          compiled1DEvaluators.push(fn);

          let dFn: ((x: number) => number) | undefined;
          if (sym.derivative) {
            try {
              const dComp = compileSafeMathExpression(sym.derivative, ['x', ...paramNames]);
              dFn = (x: number) => evaluateReal(dComp.compiled, { ...paramScope, x });
            } catch {
              dFn = undefined;
            }
          }
          compiled1DDerivatives.push(dFn);

          let d2Fn: ((x: number) => number) | undefined;
          if (sym.secondDerivative) {
            try {
              const d2Comp = compileSafeMathExpression(sym.secondDerivative, ['x', ...paramNames]);
              d2Fn = (x: number) => evaluateReal(d2Comp.compiled, { ...paramScope, x });
            } catch {
              d2Fn = undefined;
            }
          }
          compiled1DSecondDerivatives.push(d2Fn);

          normalizedExpressions.push({
            id: exprId,
            label: typeof item.label === 'string' && item.label.trim() ? item.label.trim() : `f_${i + 1}(x) = ${sym.normalized}`,
            expr: sym.normalized,
            color,
            ...(dashed ? { dashed: true } : {}),
            latex: sym.latex,
            ...(sym.simplified ? { simplified: sym.simplified, simplifiedLatex: sym.simplifiedLatex } : {}),
            ...(sym.derivative ? { derivative: sym.derivative, derivativeLatex: sym.derivativeLatex } : {}),
            ...(sym.secondDerivative
              ? { secondDerivative: sym.secondDerivative, secondDerivativeLatex: sym.secondDerivativeLatex }
              : {}),
          });
        } else if (plotType === '2d_polar') {
          const rawExpr = String(item.r_expr || item.expr || item.expression || '').trim();
          if (!rawExpr) throw new Error(`Polar expression #${i + 1} is missing \`expr\`.`);
          const sym = analyzeSymbolic1D(rawExpr, 'theta', ['t', ...paramNames]);
          compileSafeMathExpression(rawExpr, ['theta', 't', ...paramNames]);
          normalizedExpressions.push({
            id: exprId,
            label: typeof item.label === 'string' && item.label.trim() ? item.label.trim() : `r(θ) = ${sym.normalized}`,
            expr: sym.normalized,
            color,
            ...(dashed ? { dashed: true } : {}),
            latex: `r(\\theta) = ${sym.latex}`,
            ...(sym.derivative ? { derivative: sym.derivative, derivativeLatex: sym.derivativeLatex } : {}),
          });
        } else if (plotType === '2d_parametric') {
          const rawX = String(item.x_expr || '').trim();
          const rawY = String(item.y_expr || '').trim();
          if (!rawX || !rawY) {
            throw new Error(`Parametric 2D expression #${i + 1} requires both \`x_expr\` and \`y_expr\`.`);
          }
          const cx = compileSafeMathExpression(rawX, ['t', ...paramNames]);
          const cy = compileSafeMathExpression(rawY, ['t', ...paramNames]);
          normalizedExpressions.push({
            id: exprId,
            label:
              typeof item.label === 'string' && item.label.trim()
                ? item.label.trim()
                : `(${cx.normalized}, ${cy.normalized})`,
            xExpr: cx.normalized,
            yExpr: cy.normalized,
            color,
            ...(dashed ? { dashed: true } : {}),
            latex: `\\left(${cx.latex},\\; ${cy.latex}\\right)`,
          });
        } else if (plotType === '2d_implicit') {
          const rawExpr = String(item.expr || item.expression || '').trim();
          if (!rawExpr) throw new Error(`Implicit expression #${i + 1} is missing \`expr\`.`);
          const compiled = compileSafeMathExpression(rawExpr, ['x', 'y', ...paramNames], { implicit: true });
          const displayLabel =
            typeof item.label === 'string' && item.label.trim()
              ? item.label.trim()
              : rawExpr.includes('=')
                ? rawExpr
                : `${compiled.normalized} = 0`;
          normalizedExpressions.push({
            id: exprId,
            label: displayLabel,
            expr: compiled.normalized,
            color,
            ...(dashed ? { dashed: true } : {}),
            latex: `${compiled.latex} = 0`,
          });
        } else if (plotType === '2d_vector_field') {
          const rawDx = String(item.dx_expr || '1').trim();
          const rawDy = String(item.dy_expr || item.expr || item.expression || '').trim();
          if (!rawDy) {
            throw new Error('Vector field requires `dx_expr` and `dy_expr` (or `expr` as slope dy/dx).');
          }
          const cdx = compileSafeMathExpression(rawDx, ['x', 'y', ...paramNames]);
          const cdy = compileSafeMathExpression(rawDy, ['x', 'y', ...paramNames]);
          normalizedExpressions.push({
            id: exprId,
            label:
              typeof item.label === 'string' && item.label.trim()
                ? item.label.trim()
                : `F(x, y) = (${cdx.normalized}, ${cdy.normalized})`,
            dxExpr: cdx.normalized,
            dyExpr: cdy.normalized,
            color,
            latex: `\\vec{F}(x,y) = \\langle ${cdx.latex},\\; ${cdy.latex} \\rangle`,
          });
        } else if (plotType === '3d_surface') {
          const rawExpr = String(item.expr || item.expression || '').trim();
          if (!rawExpr) throw new Error(`3D surface expression #${i + 1} is missing \`expr\`.`);
          const sym = analyzeSymbolic2D(rawExpr, paramNames);
          const compiled = compileSafeMathExpression(rawExpr, ['x', 'y', ...paramNames]);
          compiledSurfaceEvaluators.push((x, y) => evaluateReal(compiled.compiled, { ...paramScope, x, y }));
          normalizedExpressions.push({
            id: exprId,
            label:
              typeof item.label === 'string' && item.label.trim()
                ? item.label.trim()
                : `z = ${sym.normalized}`,
            expr: sym.normalized,
            color,
            latex: `z = ${sym.latex}`,
            ...(sym.simplified ? { simplified: sym.simplified, simplifiedLatex: sym.simplifiedLatex } : {}),
            ...(sym.partialX ? { partialX: sym.partialX, partialXLatex: sym.partialXLatex } : {}),
            ...(sym.partialY ? { partialY: sym.partialY, partialYLatex: sym.partialYLatex } : {}),
          });
        } else if (plotType === '3d_parametric') {
          const rawX = String(item.x_expr || '').trim();
          const rawY = String(item.y_expr || '').trim();
          const rawZ = String(item.z_expr || '').trim();
          if (!rawX || !rawY || !rawZ) {
            throw new Error(`3D parametric expression #${i + 1} requires \`x_expr\`, \`y_expr\`, and \`z_expr\`.`);
          }
          const vars = ['t', 'u', 'v', ...paramNames];
          const cx = compileSafeMathExpression(rawX, vars);
          const cy = compileSafeMathExpression(rawY, vars);
          const cz = compileSafeMathExpression(rawZ, vars);
          normalizedExpressions.push({
            id: exprId,
            label:
              typeof item.label === 'string' && item.label.trim()
                ? item.label.trim()
                : `(${cx.normalized}, ${cy.normalized}, ${cz.normalized})`,
            xExpr: cx.normalized,
            yExpr: cy.normalized,
            zExpr: cz.normalized,
            color,
            ...(dashed ? { dashed: true } : {}),
            latex: `\\left(${cx.latex},\\; ${cy.latex},\\; ${cz.latex}\\right)`,
          });
        }
      }
    } catch (error: any) {
      return {
        error: `Invalid mathematical expression: ${error?.message || String(error)}`,
      };
    }

    // Compute symbolic & numerical analysis
    const analysis: MathPlotAnalysis = {};

    if (plotType === '2d_explicit' && compiled1DEvaluators.length > 0) {
      const roots: NonNullable<MathPlotAnalysis['roots']> = [];
      const extrema: NonNullable<MathPlotAnalysis['extrema']> = [];
      const inflections: NonNullable<MathPlotAnalysis['inflections']> = [];
      const intersections: NonNullable<MathPlotAnalysis['intersections']> = [];

      compiled1DEvaluators.forEach((fn, idx) => {
        const exprLabel = normalizedExpressions[idx]?.label || `f_${idx + 1}`;
        const foundRoots = findRootsInRange(fn, xRange[0], xRange[1], 360, 8);
        for (const r of foundRoots) {
          roots.push({ x: Number(r.toFixed(6)), expressionIndex: idx, label: `${exprLabel}: x = ${formatMathCoord(r)}` });
        }

        const foundExtrema = findExtremaInRange(fn, xRange[0], xRange[1], compiled1DDerivatives[idx]);
        for (const ex of foundExtrema.slice(0, 8)) {
          extrema.push({
            x: Number(ex.x.toFixed(6)),
            y: Number(ex.y.toFixed(6)),
            kind: ex.kind,
            expressionIndex: idx,
            label: `${ex.kind === 'min' ? 'Min' : 'Max'} (${formatMathCoord(ex.x)}, ${formatMathCoord(ex.y)})`,
          });
        }

        const foundInfl = findInflectionsInRange(fn, xRange[0], xRange[1], compiled1DSecondDerivatives[idx]);
        for (const inf of foundInfl.slice(0, 6)) {
          inflections.push({
            x: Number(inf.x.toFixed(6)),
            y: Number(inf.y.toFixed(6)),
            expressionIndex: idx,
            label: `Inflection (${formatMathCoord(inf.x)}, ${formatMathCoord(inf.y)})`,
          });
        }
      });

      // Pairwise intersections between plotted curves
      for (let i = 0; i < compiled1DEvaluators.length; i++) {
        for (let j = i + 1; j < compiled1DEvaluators.length; j++) {
          const diffFn = (x: number) => compiled1DEvaluators[i](x) - compiled1DEvaluators[j](x);
          const xs = findRootsInRange(diffFn, xRange[0], xRange[1], 320, 8);
          for (const x of xs) {
            const y = compiled1DEvaluators[i](x);
            if (Number.isFinite(y)) {
              intersections.push({
                x: Number(x.toFixed(6)),
                y: Number(y.toFixed(6)),
                expressions: [i, j],
              });
            }
          }
        }
      }

      if (roots.length > 0) analysis.roots = roots;
      if (extrema.length > 0) analysis.extrema = extrema;
      if (inflections.length > 0) analysis.inflections = inflections;
      if (intersections.length > 0) analysis.intersections = intersections;

      if (args?.integral && typeof args.integral === 'object') {
        const from = Number(args.integral.from);
        const to = Number(args.integral.to);
        const exprIdx = Math.max(
          0,
          Math.min(compiled1DEvaluators.length - 1, Number(args.integral.expression_index ?? 0) || 0),
        );
        if (Number.isFinite(from) && Number.isFinite(to)) {
          const val = integrateDefinite(compiled1DEvaluators[exprIdx], from, to);
          if (Number.isFinite(val)) {
            analysis.integral = {
              from,
              to,
              expressionIndex: exprIdx,
              value: Number(val.toFixed(6)),
            };
          }
        }
      }

      if (args?.tangent && typeof args.tangent === 'object') {
        const at = Number(args.tangent.at);
        const exprIdx = Math.max(
          0,
          Math.min(compiled1DEvaluators.length - 1, Number(args.tangent.expression_index ?? 0) || 0),
        );
        if (Number.isFinite(at)) {
          const y0 = compiled1DEvaluators[exprIdx](at);
          const derivFn = compiled1DDerivatives[exprIdx];
          const slope = derivFn ? derivFn(at) : numericDerivative(compiled1DEvaluators[exprIdx], at);
          if (Number.isFinite(y0) && Number.isFinite(slope)) {
            const intercept = y0 - slope * at;
            const sign = intercept >= 0 ? '+' : '−';
            analysis.tangent = {
              at,
              y: Number(y0.toFixed(6)),
              slope: Number(slope.toFixed(6)),
              equation: `y = ${formatMathCoord(slope, 3)}x ${sign} ${formatMathCoord(Math.abs(intercept), 3)}`,
              expressionIndex: exprIdx,
            };
          }
        }
      }
    } else if (plotType === '3d_surface' && compiledSurfaceEvaluators.length > 0) {
      const previewMesh = buildSurfaceMesh3D(
        compiledSurfaceEvaluators,
        xRange,
        yRange ?? [-5, 5],
        zRange,
        24,
      );
      if (previewMesh.quads.length === 0) {
        return {
          error: 'The 3D surface expression produced no finite real values over the specified x/y domain. Adjust the expression or domain.',
        };
      }
      analysis.zStats = {
        min: Number(previewMesh.zMinActual.toFixed(5)),
        max: Number(previewMesh.zMaxActual.toFixed(5)),
        ...(previewMesh.minAt ? { minAt: [Number(previewMesh.minAt[0].toFixed(4)), Number(previewMesh.minAt[1].toFixed(4))] } : {}),
        ...(previewMesh.maxAt ? { maxAt: [Number(previewMesh.maxAt[0].toFixed(4)), Number(previewMesh.maxAt[1].toFixed(4))] } : {}),
      };
    }

    const colormap: MathColormapName =
      typeof args?.colormap === 'string' && VALID_COLORMAPS.has(args.colormap.trim().toLowerCase() as MathColormapName)
        ? (args.colormap.trim().toLowerCase() as MathColormapName)
        : 'viridis';
    const resolution =
      typeof args?.resolution === 'number' && Number.isFinite(args.resolution)
        ? Math.max(12, Math.min(64, Math.round(args.resolution)))
        : 36;
    const points = normalizePoints(args?.points);
    const subtitle = typeof args?.subtitle === 'string' && args.subtitle.trim() ? args.subtitle.trim() : undefined;

    const attachment: MathPlotAttachment = {
      type: 'math-plot',
      id: createMathPlotId(),
      plotType,
      title,
      ...(subtitle ? { subtitle } : {}),
      expressions: normalizedExpressions,
      xRange,
      ...(yRange ? { yRange } : {}),
      ...(zRange ? { zRange } : {}),
      ...(tRange ? { tRange } : {}),
      ...(uRange ? { uRange } : {}),
      ...(vRange ? { vRange } : {}),
      xLabel: typeof args?.x_label === 'string' && args.x_label.trim() ? args.x_label.trim() : 'x',
      yLabel: typeof args?.y_label === 'string' && args.y_label.trim() ? args.y_label.trim() : 'y',
      ...(is3D ? { zLabel: typeof args?.z_label === 'string' && args.z_label.trim() ? args.z_label.trim() : 'z' } : {}),
      equalAspect: args?.equal_aspect ?? (plotType === '2d_polar' || plotType === '2d_implicit'),
      showGrid: args?.show_grid !== false,
      showDerivatives: args?.show_derivatives === true,
      showSecondDerivatives: args?.show_second_derivatives === true,
      showKeyPoints: args?.show_key_points !== false,
      ...(args?.integral && analysis.integral
        ? {
            integral: {
              from: analysis.integral.from,
              to: analysis.integral.to,
              expressionIndex: analysis.integral.expressionIndex,
            },
          }
        : {}),
      ...(args?.tangent && analysis.tangent
        ? {
            tangent: {
              at: analysis.tangent.at,
              expressionIndex: analysis.tangent.expressionIndex,
            },
          }
        : {}),
      ...(points ? { points } : {}),
      ...(parameters ? { parameters } : {}),
      ...(is3D
        ? {
            resolution,
            colormap,
            wireframe: args?.wireframe !== false,
            showContours: args?.show_contours !== false && plotType === '3d_surface',
            camera: { azimuth: -0.68, elevation: 0.48, zoom: 1.0 },
          }
        : {}),
      ...(Object.keys(analysis).length > 0 ? { analysis } : {}),
    };

    const symbolicSummary = normalizedExpressions.map(e => ({
      label: e.label,
      ...(e.expr ? { expr: e.expr } : {}),
      ...(e.simplified ? { simplified: e.simplified } : {}),
      ...(e.derivative ? { derivative: e.derivative } : {}),
      ...(e.secondDerivative ? { secondDerivative: e.secondDerivative } : {}),
      ...(e.partialX ? { partialX: e.partialX } : {}),
      ...(e.partialY ? { partialY: e.partialY } : {}),
    }));

    return {
      status: 'rendered',
      plotId: attachment.id,
      plotType,
      title,
      symbolic: symbolicSummary,
      ...(Object.keys(analysis).length > 0 ? { analysis } : {}),
      message: `Rendered ${plotType.replace(/_/g, ' ')} math plot "${title}". The interactive plot card will be displayed above your reply in the chat UI.`,
      attachment,
    };
  },
};
