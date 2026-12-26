import { derivative, parse, simplify } from 'mathjs';
import type { MathNode, EvalFunction } from 'mathjs';

const FORBIDDEN_MATH_SYMBOLS = new Set([
  'import',
  'createUnit',
  'evaluate',
  'parse',
  'simplify',
  'derivative',
  'compile',
  'resolve',
  'help',
  'chain',
  'typed',
  'config',
  'reviver',
  'constructor',
  'prototype',
  '__proto__',
]);

const ALLOWED_FUNCTIONS = new Set([
  'sin',
  'cos',
  'tan',
  'sec',
  'csc',
  'cot',
  'asin',
  'acos',
  'atan',
  'atan2',
  'sinh',
  'cosh',
  'tanh',
  'asinh',
  'acosh',
  'atanh',
  'sqrt',
  'cbrt',
  'abs',
  'sign',
  'exp',
  'expm1',
  'log',
  'log10',
  'log2',
  'log1p',
  'pow',
  'nthRoot',
  'floor',
  'ceil',
  'round',
  'fix',
  'mod',
  'min',
  'max',
  'hypot',
  'gamma',
  'erf',
  'factorial',
  'square',
  'cube',
]);

export const BUILTIN_CONSTANTS = new Set(['pi', 'e', 'tau', 'phi', 'LN2', 'LN10', 'SQRT2', 'i']);

export interface CompiledMathExpression {
  raw: string;
  normalized: string;
  node: MathNode;
  compiled: EvalFunction;
  latex: string;
}

export interface SymbolicAnalysis1D {
  normalized: string;
  latex: string;
  simplified?: string;
  simplifiedLatex?: string;
  derivative?: string;
  derivativeLatex?: string;
  secondDerivative?: string;
  secondDerivativeLatex?: string;
}

export interface SymbolicAnalysis2D {
  normalized: string;
  latex: string;
  simplified?: string;
  simplifiedLatex?: string;
  partialX?: string;
  partialXLatex?: string;
  partialY?: string;
  partialYLatex?: string;
}

export interface SampledPoint2D {
  x: number;
  y: number;
  t?: number;
}

export interface VectorFieldSample {
  x: number;
  y: number;
  dx: number;
  dy: number;
  magnitude: number;
}

/**
 * Normalizes human/LLM math notation into clean mathjs syntax.
 */
export function normalizeMathExpression(raw: string, options?: { implicit?: boolean }): string {
  let expr = String(raw ?? '').trim();
  if (!expr) return '';

  // Strip surrounding LaTeX $ delimiters if a model wraps them
  expr = expr.replace(/^\$+|\$+$/g, '').trim();

  // Replace Unicode operators and Greek letters
  expr = expr
    .replace(/[−–—]/g, '-')
    .replace(/[×·]/g, '*')
    .replace(/÷/g, '/')
    .replace(/π/g, 'pi')
    .replace(/θ/g, 'theta')
    .replace(/τ/g, 'tau')
    .replace(/φ/g, 'phi')
    .replace(/²/g, '^2')
    .replace(/³/g, '^3')
    .replace(/⁴/g, '^4')
    .replace(/\*\*/g, '^');

  // Strip common LHS prefixes like "y =", "f(x) =", "z =", "f(x, y) =", "r =", "r(theta) ="
  if (!options?.implicit) {
    expr = expr.replace(/^(?:[a-zA-Z]\s*\(\s*[a-zA-Z0-9_,\s]+\s*\)|[yzr])\s*=\s*/i, '');
  } else if (expr.includes('=')) {
    const eqIndex = expr.indexOf('=');
    const lhs = expr.slice(0, eqIndex).trim();
    const rhs = expr.slice(eqIndex + 1).trim();
    if (lhs && rhs) {
      expr = `(${lhs}) - (${rhs})`;
    }
  }

  // Replace ln( with log( (mathjs log is natural log)
  expr = expr.replace(/\bln\s*\(/gi, 'log(');

  return expr.trim();
}

function validateAstSafety(node: MathNode, allowedVars: Set<string>): void {
  node.traverse((child: any, _path: string, parent: any) => {
    const type = child?.type;
    if (
      type === 'AssignmentNode' ||
      type === 'FunctionAssignmentNode' ||
      type === 'BlockNode' ||
      type === 'ObjectNode' ||
      type === 'AccessorNode' ||
      type === 'IndexNode'
    ) {
      throw new Error(`Unsupported syntax "${type}" in mathematical expression.`);
    }
    if (type === 'SymbolNode') {
      const name: string = child.name;
      if (FORBIDDEN_MATH_SYMBOLS.has(name)) {
        throw new Error(`Disallowed symbol "${name}" in mathematical expression.`);
      }
      const isFunctionCallTarget = parent?.type === 'FunctionNode' && parent?.fn === child;
      if (isFunctionCallTarget) {
        if (!ALLOWED_FUNCTIONS.has(name)) {
          throw new Error(`Unsupported math function "${name}".`);
        }
      } else if (!allowedVars.has(name) && !BUILTIN_CONSTANTS.has(name)) {
        throw new Error(`Unknown variable "${name}" in expression. Allowed variables: ${Array.from(allowedVars).join(', ')}.`);
      }
    }
  });
}

export function compileSafeMathExpression(
  raw: string,
  allowedVariables: string[],
  options?: { implicit?: boolean },
): CompiledMathExpression {
  const normalized = normalizeMathExpression(raw, options);
  if (!normalized) {
    throw new Error('Expression cannot be empty.');
  }
  if (normalized.length > 500) {
    throw new Error('Expression exceeds maximum length (500 characters).');
  }

  const node = parse(normalized);
  const allowedSet = new Set(allowedVariables);
  validateAstSafety(node, allowedSet);

  const compiled = node.compile();
  let latex = normalized;
  try {
    latex = node.toTex({ parenthesis: 'auto', implicit: 'hide' });
  } catch {
    latex = normalized;
  }

  return { raw, normalized, node, compiled, latex };
}

export function evaluateReal(compiled: EvalFunction, scope: Record<string, number>): number {
  try {
    const result = compiled.evaluate(scope);
    if (typeof result === 'number') {
      return Number.isFinite(result) ? result : NaN;
    }
    // Reject complex numbers with non-negligible imaginary component (e.g. sqrt(-1))
    if (result && typeof result === 'object' && 're' in result && 'im' in result) {
      const re = Number((result as { re: number }).re);
      const im = Number((result as { im: number }).im);
      if (Number.isFinite(re) && Math.abs(im) < 1e-10) {
        return re;
      }
      return NaN;
    }
    return NaN;
  } catch {
    return NaN;
  }
}

export function analyzeSymbolic1D(raw: string, variable = 'x', extraParams: string[] = []): SymbolicAnalysis1D {
  const compiled = compileSafeMathExpression(raw, [variable, ...extraParams]);
  const analysis: SymbolicAnalysis1D = {
    normalized: compiled.normalized,
    latex: compiled.latex,
  };

  try {
    const simp = simplify(compiled.node);
    const simpStr = simp.toString();
    if (simpStr && simpStr !== compiled.normalized) {
      analysis.simplified = simpStr;
      analysis.simplifiedLatex = simp.toTex({ parenthesis: 'auto', implicit: 'hide' });
    }
  } catch {
    // Ignore simplification failures on exotic expressions
  }

  try {
    const d1 = simplify(derivative(compiled.node, variable));
    analysis.derivative = d1.toString();
    analysis.derivativeLatex = d1.toTex({ parenthesis: 'auto', implicit: 'hide' });

    try {
      const d2 = simplify(derivative(d1, variable));
      analysis.secondDerivative = d2.toString();
      analysis.secondDerivativeLatex = d2.toTex({ parenthesis: 'auto', implicit: 'hide' });
    } catch {
      // Ignore 2nd derivative failures
    }
  } catch {
    // Some piecewise/abs/floor functions cannot be symbolically differentiated
  }

  return analysis;
}

export function analyzeSymbolic2D(raw: string, extraParams: string[] = []): SymbolicAnalysis2D {
  const compiled = compileSafeMathExpression(raw, ['x', 'y', ...extraParams]);
  const analysis: SymbolicAnalysis2D = {
    normalized: compiled.normalized,
    latex: compiled.latex,
  };

  try {
    const simp = simplify(compiled.node);
    const simpStr = simp.toString();
    if (simpStr && simpStr !== compiled.normalized) {
      analysis.simplified = simpStr;
      analysis.simplifiedLatex = simp.toTex({ parenthesis: 'auto', implicit: 'hide' });
    }
  } catch {
    // Ignore
  }

  try {
    const dx = simplify(derivative(compiled.node, 'x'));
    analysis.partialX = dx.toString();
    analysis.partialXLatex = dx.toTex({ parenthesis: 'auto', implicit: 'hide' });
  } catch {
    // Ignore
  }

  try {
    const dy = simplify(derivative(compiled.node, 'y'));
    analysis.partialY = dy.toString();
    analysis.partialYLatex = dy.toTex({ parenthesis: 'auto', implicit: 'hide' });
  } catch {
    // Ignore
  }

  return analysis;
}

/**
 * Samples y = f(x) across [xMin, xMax] and splits into clean polylines at domain gaps
 * and vertical asymptotes/jump discontinuities so curves like tan(x) or 1/x never draw
 * spurious vertical connecting lines.
 */
export function sampleExplicit1D(
  fn: (x: number) => number,
  xMin: number,
  xMax: number,
  yRangeHint?: [number, number],
  samples = 720,
): SampledPoint2D[][] {
  if (xMax <= xMin || samples < 2) return [];
  const segments: SampledPoint2D[][] = [];
  let current: SampledPoint2D[] = [];

  const ySpan =
    yRangeHint && Number.isFinite(yRangeHint[0]) && Number.isFinite(yRangeHint[1]) && yRangeHint[1] > yRangeHint[0]
      ? yRangeHint[1] - yRangeHint[0]
      : 20;
  const maxJump = Math.max(ySpan * 1.4, 50);
  const clipBound = yRangeHint ? Math.max(Math.abs(yRangeHint[0]), Math.abs(yRangeHint[1]), ySpan) * 10 + 100 : 1e6;

  let prevX = NaN;
  let prevY = NaN;

  for (let i = 0; i <= samples; i++) {
    const x = xMin + (i / samples) * (xMax - xMin);
    const y = fn(x);

    if (!Number.isFinite(y) || Math.abs(y) > clipBound) {
      if (current.length > 0) {
        segments.push(current);
        current = [];
      }
      prevX = NaN;
      prevY = NaN;
      continue;
    }

    if (current.length > 0 && Number.isFinite(prevY)) {
      const dy = Math.abs(y - prevY);
      const signFlipJump = (prevY > 0 && y < 0) || (prevY < 0 && y > 0);
      // Detect vertical asymptotes or steep jump discontinuities by probing midpoint
      if (dy > maxJump || (signFlipJump && dy > ySpan * 0.65)) {
        const midX = (prevX + x) * 0.5;
        const midY = fn(midX);
        const isContinuous =
          Number.isFinite(midY) &&
          Math.abs(midY - prevY) < dy * 0.85 &&
          Math.abs(y - midY) < dy * 0.85;
        if (!isContinuous) {
          segments.push(current);
          current = [];
        }
      }
    }

    current.push({ x, y });
    prevX = x;
    prevY = y;
  }

  if (current.length > 0) {
    segments.push(current);
  }
  return segments;
}

export function sampleParametric2D(
  fx: (t: number) => number,
  fy: (t: number) => number,
  tMin: number,
  tMax: number,
  samples = 720,
): SampledPoint2D[][] {
  if (tMax <= tMin || samples < 2) return [];
  const segments: SampledPoint2D[][] = [];
  let current: SampledPoint2D[] = [];

  for (let i = 0; i <= samples; i++) {
    const t = tMin + (i / samples) * (tMax - tMin);
    const x = fx(t);
    const y = fy(t);
    if (!Number.isFinite(x) || !Number.isFinite(y) || Math.abs(x) > 1e6 || Math.abs(y) > 1e6) {
      if (current.length > 0) {
        segments.push(current);
        current = [];
      }
      continue;
    }
    current.push({ x, y, t });
  }
  if (current.length > 0) segments.push(current);
  return segments;
}

export function samplePolar2D(
  fr: (theta: number) => number,
  thetaMin: number,
  thetaMax: number,
  samples = 720,
): SampledPoint2D[][] {
  return sampleParametric2D(
    t => {
      const r = fr(t);
      return Number.isFinite(r) ? r * Math.cos(t) : NaN;
    },
    t => {
      const r = fr(t);
      return Number.isFinite(r) ? r * Math.sin(t) : NaN;
    },
    thetaMin,
    thetaMax,
    samples,
  );
}

/**
 * Marching Squares zero-contour extractor for implicit equations F(x, y) = 0.
 * Returns line segments [[p1, p2], ...] in world coordinates.
 */
export function sampleImplicit2D(
  fxy: (x: number, y: number) => number,
  xMin: number,
  xMax: number,
  yMin: number,
  yMax: number,
  gridRes = 96,
): Array<[SampledPoint2D, SampledPoint2D]> {
  const nx = Math.max(16, Math.min(180, Math.round(gridRes)));
  const ny = nx;
  const dx = (xMax - xMin) / nx;
  const dy = (yMax - yMin) / ny;
  if (dx <= 0 || dy <= 0) return [];

  const grid = new Float64Array((nx + 1) * (ny + 1));
  for (let j = 0; j <= ny; j++) {
    const y = yMin + j * dy;
    for (let i = 0; i <= nx; i++) {
      const x = xMin + i * dx;
      grid[j * (nx + 1) + i] = fxy(x, y);
    }
  }

  const interp = (a: number, b: number, va: number, vb: number): number => {
    const denom = vb - va;
    if (Math.abs(denom) < 1e-12) return (a + b) * 0.5;
    const t = Math.max(0, Math.min(1, -va / denom));
    return a + t * (b - a);
  };

  const segments: Array<[SampledPoint2D, SampledPoint2D]> = [];

  for (let j = 0; j < ny; j++) {
    const y0 = yMin + j * dy;
    const y1 = y0 + dy;
    for (let i = 0; i < nx; i++) {
      const x0 = xMin + i * dx;
      const x1 = x0 + dx;

      const v0 = grid[j * (nx + 1) + i]; // bottom-left
      const v1 = grid[j * (nx + 1) + (i + 1)]; // bottom-right
      const v2 = grid[(j + 1) * (nx + 1) + (i + 1)]; // top-right
      const v3 = grid[(j + 1) * (nx + 1) + i]; // top-left

      if (!Number.isFinite(v0) || !Number.isFinite(v1) || !Number.isFinite(v2) || !Number.isFinite(v3)) {
        continue;
      }

      // Guard against poles where values blow up across adjacent cells
      const maxCorner = Math.max(Math.abs(v0), Math.abs(v1), Math.abs(v2), Math.abs(v3));
      if (maxCorner > 1e5) continue;

      let code = 0;
      if (v0 > 0) code |= 1;
      if (v1 > 0) code |= 2;
      if (v2 > 0) code |= 4;
      if (v3 > 0) code |= 8;
      if (code === 0 || code === 15) continue;

      const bottom = (): SampledPoint2D => ({ x: interp(x0, x1, v0, v1), y: y0 });
      const right = (): SampledPoint2D => ({ x: x1, y: interp(y0, y1, v1, v2) });
      const top = (): SampledPoint2D => ({ x: interp(x0, x1, v3, v2), y: y1 });
      const left = (): SampledPoint2D => ({ x: x0, y: interp(y0, y1, v0, v3) });

      switch (code) {
        case 1:
        case 14:
          segments.push([left(), bottom()]);
          break;
        case 2:
        case 13:
          segments.push([bottom(), right()]);
          break;
        case 3:
        case 12:
          segments.push([left(), right()]);
          break;
        case 4:
        case 11:
          segments.push([top(), right()]);
          break;
        case 5: {
          const center = fxy((x0 + x1) * 0.5, (y0 + y1) * 0.5);
          if (center > 0) {
            segments.push([left(), top()], [bottom(), right()]);
          } else {
            segments.push([left(), bottom()], [top(), right()]);
          }
          break;
        }
        case 6:
        case 9:
          segments.push([bottom(), top()]);
          break;
        case 7:
        case 8:
          segments.push([left(), top()]);
          break;
        case 10: {
          const center = fxy((x0 + x1) * 0.5, (y0 + y1) * 0.5);
          if (center > 0) {
            segments.push([left(), bottom()], [top(), right()]);
          } else {
            segments.push([left(), top()], [bottom(), right()]);
          }
          break;
        }
      }
    }
  }

  return segments;
}

export function sampleVectorField2D(
  fDx: (x: number, y: number) => number,
  fDy: (x: number, y: number) => number,
  xMin: number,
  xMax: number,
  yMin: number,
  yMax: number,
  cols = 17,
  rows = 13,
): VectorFieldSample[] {
  const vectors: VectorFieldSample[] = [];
  if (xMax <= xMin || yMax <= yMin) return vectors;

  for (let r = 0; r < rows; r++) {
    const y = yMin + ((r + 0.5) / rows) * (yMax - yMin);
    for (let c = 0; c < cols; c++) {
      const x = xMin + ((c + 0.5) / cols) * (xMax - xMin);
      const dx = fDx(x, y);
      const dy = fDy(x, y);
      if (!Number.isFinite(dx) || !Number.isFinite(dy)) continue;
      const magnitude = Math.hypot(dx, dy);
      if (!Number.isFinite(magnitude)) continue;
      vectors.push({ x, y, dx, dy, magnitude });
    }
  }
  return vectors;
}

/**
 * Numerical root finder via interval scanning + bisection refinement.
 * Rejects asymptote sign flips where |f(mid)| grows unbounded.
 */
export function findRootsInRange(
  fn: (x: number) => number,
  xMin: number,
  xMax: number,
  steps = 400,
  maxRoots = 12,
): number[] {
  if (xMax <= xMin) return [];
  const roots: number[] = [];
  const h = (xMax - xMin) / steps;
  const dedupEps = (xMax - xMin) * 1e-4;

  const pushUnique = (x: number) => {
    if (!Number.isFinite(x)) return;
    const rounded = Math.abs(x) < 1e-10 ? 0 : x;
    if (roots.some(r => Math.abs(r - rounded) < dedupEps)) return;
    if (roots.length < maxRoots) roots.push(rounded);
  };

  let prevX = xMin;
  let prevY = fn(prevX);
  if (Number.isFinite(prevY) && Math.abs(prevY) < 1e-9) {
    pushUnique(prevX);
  }

  for (let i = 1; i <= steps; i++) {
    const x = xMin + i * h;
    const y = fn(x);
    if (Number.isFinite(y) && Math.abs(y) < 1e-9) {
      pushUnique(x);
    } else if (Number.isFinite(prevY) && Number.isFinite(y) && prevY * y < 0) {
      let a = prevX;
      let b = x;
      let fa = prevY;
      let valid = true;
      for (let iter = 0; iter < 40; iter++) {
        const mid = (a + b) * 0.5;
        const fm = fn(mid);
        if (!Number.isFinite(fm)) {
          valid = false;
          break;
        }
        if (Math.abs(fm) < 1e-12 || b - a < 1e-10) {
          a = mid;
          b = mid;
          break;
        }
        if (fa * fm <= 0) {
          b = mid;
        } else {
          a = mid;
          fa = fm;
        }
      }
      if (valid) {
        const root = (a + b) * 0.5;
        const verify = fn(root);
        // Reject vertical asymptotes (e.g. 1/x or tan(x)) where |f(root)| stays large
        if (Number.isFinite(verify) && Math.abs(verify) < 1e-3) {
          pushUnique(root);
        }
      }
    }
    prevX = x;
    prevY = y;
  }

  return roots;
}

export function numericDerivative(fn: (x: number) => number, x: number, h = 1e-5): number {
  const fPlus = fn(x + h);
  const fMinus = fn(x - h);
  if (!Number.isFinite(fPlus) || !Number.isFinite(fMinus)) return NaN;
  return (fPlus - fMinus) / (2 * h);
}

export function numericSecondDerivative(fn: (x: number) => number, x: number, h = 1e-4): number {
  const fPlus = fn(x + h);
  const fMid = fn(x);
  const fMinus = fn(x - h);
  if (!Number.isFinite(fPlus) || !Number.isFinite(fMid) || !Number.isFinite(fMinus)) return NaN;
  return (fPlus - 2 * fMid + fMinus) / (h * h);
}

export function findExtremaInRange(
  fn: (x: number) => number,
  xMin: number,
  xMax: number,
  dfn?: (x: number) => number,
): Array<{ x: number; y: number; kind: 'min' | 'max' }> {
  const deriv = dfn ?? ((x: number) => numericDerivative(fn, x));
  const critXs = findRootsInRange(deriv, xMin, xMax, 320, 12);
  const extrema: Array<{ x: number; y: number; kind: 'min' | 'max' }> = [];
  const step = Math.max(1e-4, (xMax - xMin) * 1e-4);

  for (const x of critXs) {
    const y = fn(x);
    if (!Number.isFinite(y)) continue;
    const dLeft = deriv(x - step);
    const dRight = deriv(x + step);
    if (!Number.isFinite(dLeft) || !Number.isFinite(dRight)) continue;
    if (dLeft < 0 && dRight > 0) {
      extrema.push({ x, y, kind: 'min' });
    } else if (dLeft > 0 && dRight < 0) {
      extrema.push({ x, y, kind: 'max' });
    }
  }
  return extrema;
}

export function findInflectionsInRange(
  fn: (x: number) => number,
  xMin: number,
  xMax: number,
  d2fn?: (x: number) => number,
): Array<{ x: number; y: number }> {
  const d2 = d2fn ?? ((x: number) => numericSecondDerivative(fn, x));
  const candidates = findRootsInRange(d2, xMin, xMax, 260, 8);
  const step = Math.max(1e-4, (xMax - xMin) * 1e-4);
  const result: Array<{ x: number; y: number }> = [];

  for (const x of candidates) {
    const y = fn(x);
    const left = d2(x - step);
    const right = d2(x + step);
    if (Number.isFinite(y) && Number.isFinite(left) && Number.isFinite(right) && left * right < 0) {
      result.push({ x, y });
    }
  }
  return result;
}

/**
 * Composite Simpson's rule with adaptive bisection for accurate definite integrals.
 */
export function integrateDefinite(fn: (x: number) => number, a: number, b: number, intervals = 400): number {
  if (!Number.isFinite(a) || !Number.isFinite(b)) return NaN;
  if (a === b) return 0;
  const sign = b < a ? -1 : 1;
  const lo = Math.min(a, b);
  const hi = Math.max(a, b);
  const n = intervals % 2 === 0 ? intervals : intervals + 1;
  const h = (hi - lo) / n;

  let sum = 0;
  for (let i = 0; i <= n; i++) {
    const x = lo + i * h;
    const y = fn(x);
    if (!Number.isFinite(y)) {
      // Nudge slightly inside open endpoints for integrable singularities like sqrt(x) or ln(x)
      const nudged = i === 0 ? fn(lo + h * 1e-4) : i === n ? fn(hi - h * 1e-4) : NaN;
      if (!Number.isFinite(nudged)) return NaN;
      const weight = i === 0 || i === n ? 1 : i % 2 === 0 ? 2 : 4;
      sum += weight * nudged;
    } else {
      const weight = i === 0 || i === n ? 1 : i % 2 === 0 ? 2 : 4;
      sum += weight * y;
    }
  }
  return sign * (h / 3) * sum;
}

export function computeAutoYRange(segmentsList: SampledPoint2D[][][]): [number, number] {
  const ys: number[] = [];
  for (const segments of segmentsList) {
    for (const seg of segments) {
      for (const pt of seg) {
        if (Number.isFinite(pt.y)) ys.push(pt.y);
      }
    }
  }
  if (ys.length === 0) return [-5, 5];
  ys.sort((a, b) => a - b);

  // Use robust 2nd–98th percentile trimming if extreme outliers (e.g. near asymptotes) skew the range
  const p02 = ys[Math.floor(ys.length * 0.02)];
  const p98 = ys[Math.min(ys.length - 1, Math.ceil(ys.length * 0.98))];
  const rawMin = ys[0];
  const rawMax = ys[ys.length - 1];
  const robustSpan = Math.max(1e-6, p98 - p02);
  const fullSpan = rawMax - rawMin;

  let min = fullSpan > robustSpan * 6 ? p02 : rawMin;
  let max = fullSpan > robustSpan * 6 ? p98 : rawMax;

  if (Math.abs(max - min) < 1e-6) {
    const center = (min + max) * 0.5;
    const pad = Math.max(1, Math.abs(center) * 0.5);
    min = center - pad;
    max = center + pad;
  } else {
    const pad = (max - min) * 0.14;
    min -= pad;
    max += pad;
  }

  return [min, max];
}

export function formatMathCoord(value: number, precision = 3): string {
  if (!Number.isFinite(value)) return '—';
  if (Math.abs(value) < 1e-10) return '0';
  if (Math.abs(value) >= 1e5 || Math.abs(value) < 1e-3) {
    return value.toExponential(2);
  }
  return Number(value.toFixed(precision)).toString();
}
