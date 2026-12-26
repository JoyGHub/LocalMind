import { describe, expect, it } from '@jest/globals';
import {
  analyzeSymbolic1D,
  analyzeSymbolic2D,
  compileSafeMathExpression,
  evaluateReal,
  findExtremaInRange,
  findRootsInRange,
  integrateDefinite,
  normalizeMathExpression,
  sampleExplicit1D,
  sampleImplicit2D,
} from './math-eval';
import { buildSurfaceMesh3D } from './math-3d-renderer';

describe('math-eval and 3D renderer', () => {
  it('normalizes natural math notation into mathjs syntax', () => {
    expect(normalizeMathExpression('y = x² + 2*x − 1')).toBe('x^2 + 2*x - 1');
    expect(normalizeMathExpression('f(x) = ln(x) + π')).toBe('log(x) + pi');
    expect(normalizeMathExpression('x^2 + y^2 = 9', { implicit: true })).toBe('(x^2 + y^2) - (9)');
  });

  it('blocks unsafe mathjs symbols and unknown variables', () => {
    expect(() => compileSafeMathExpression('import("fs")', ['x'])).toThrow(/disallowed|unsupported/i);
    expect(() => compileSafeMathExpression('x + unknownVar', ['x'])).toThrow(/unknown variable/i);
  });

  it('computes symbolic 1D derivatives and 2D partial derivatives with LaTeX', () => {
    const s1 = analyzeSymbolic1D('x^3 - 3*x', 'x');
    expect(s1.derivative).toBeDefined();
    expect(s1.secondDerivative).toBeDefined();
    expect(s1.latex).toContain('x');

    const dComp = compileSafeMathExpression(s1.derivative!, ['x']);
    expect(evaluateReal(dComp.compiled, { x: 2 })).toBeCloseTo(9, 6); // 3*(2^2) - 3 = 9

    const s2 = analyzeSymbolic2D('x^2 * y + sin(y)');
    expect(s2.partialX).toBeDefined();
    expect(s2.partialY).toBeDefined();
    const px = compileSafeMathExpression(s2.partialX!, ['x', 'y']);
    expect(evaluateReal(px.compiled, { x: 3, y: 2 })).toBeCloseTo(12, 6); // 2*3*2 = 12
  });

  it('finds roots, local extrema, and accurate definite integrals', () => {
    const fn = (x: number) => x * x - 4;
    const roots = findRootsInRange(fn, -5, 5);
    expect(roots.length).toBe(2);
    expect(roots[0]).toBeCloseTo(-2, 4);
    expect(roots[1]).toBeCloseTo(2, 4);

    const extrema = findExtremaInRange(fn, -5, 5);
    expect(extrema).toHaveLength(1);
    expect(extrema[0].kind).toBe('min');
    expect(extrema[0].x).toBeCloseTo(0, 4);
    expect(extrema[0].y).toBeCloseTo(-4, 4);

    // Integral of x^2 from 0 to 3 is 9
    expect(integrateDefinite(x => x * x, 0, 3)).toBeCloseTo(9, 5);
  });

  it('splits curves across vertical asymptotes (1/x) and extracts implicit circles', () => {
    const segs = sampleExplicit1D(x => 1 / x, -5, 5, [-10, 10], 400);
    expect(segs.length).toBeGreaterThanOrEqual(2);

    const circleSegs = sampleImplicit2D((x, y) => x * x + y * y - 4, -3, 3, -3, 3, 40);
    expect(circleSegs.length).toBeGreaterThan(20);
  });

  it('builds 3D surface meshes with accurate z extrema and contours', () => {
    const mesh = buildSurfaceMesh3D([(x, y) => Math.sin(x) * Math.cos(y)], [-3, 3], [-3, 3], undefined, 20);
    expect(mesh.quads.length).toBe(400);
    expect(mesh.zMaxActual).toBeLessThanOrEqual(1.001);
    expect(mesh.zMinActual).toBeGreaterThanOrEqual(-1.001);
    expect(mesh.contourSegments.length).toBeGreaterThan(0);
  });
});
