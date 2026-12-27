import { describe, expect, it } from '@jest/globals';
import { calculatorTool, normalizeCalculatorExpression } from './calculator.tool';

describe('calculatorTool', () => {
  it('evaluates numeric expressions accurately', async () => {
    const result = await calculatorTool.execute({ expression: 'sqrt(144) + 2^3' });
    expect(result).toEqual({
      expression: 'sqrt(144) + 2^3',
      result: '20',
    });
  });

  it('normalizes Unicode math operators, superscripts, roots, constants, ln(), and LaTeX delimiters', async () => {
    const arithmetic = (await calculatorTool.execute({ expression: '5 × 3 − 12 ÷ 4 + 3²' })) as any;
    expect(arithmetic.result).toBe('21');

    const negativeExp = (await calculatorTool.execute({ expression: '2 · 10⁻³' })) as any;
    expect(Number(negativeExp.result)).toBeCloseTo(0.002, 10);

    const roots = (await calculatorTool.execute({ expression: '√144 + √(25) + ∛27' })) as any;
    expect(roots.result).toBe('20');

    const trigPi = (await calculatorTool.execute({ expression: 'sin(π ÷ 2) + cos(2π)' })) as any;
    expect(Number(trigPi.result)).toBeCloseTo(2, 10);

    const naturalLog = (await calculatorTool.execute({ expression: 'ln(e**3)' })) as any;
    expect(Number(naturalLog.result)).toBeCloseTo(3, 10);

    const wrappedLatex = (await calculatorTool.execute({ expression: '$2 × 3²$' })) as any;
    expect(wrappedLatex.result).toBe('18');

    expect(normalizeCalculatorExpression('2π')).toBe('2*pi');
    expect(normalizeCalculatorExpression('(1 + 2)²')).toBe('(1 + 2)^2');
  });

  it('returns an actionable hint when asked to solve symbolic equations', async () => {
    const solveResult = await calculatorTool.execute({ expression: 'solve(x^2 - 25 = 0, x)' });
    expect(solveResult).toHaveProperty('error');
    expect((solveResult as { error: string }).error).toContain('execute_code');
    expect((solveResult as { error: string }).error).toContain('sympy');

    const eqResult = await calculatorTool.execute({ expression: 'x^2 - 25 = 0' });
    expect(eqResult).toHaveProperty('error');
    expect((eqResult as { error: string }).error).toContain('execute_code');
  });
});
