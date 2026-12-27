import { describe, expect, it } from '@jest/globals';
import { calculatorTool } from './calculator.tool';

describe('calculatorTool', () => {
  it('evaluates numeric expressions accurately', async () => {
    const result = await calculatorTool.execute({ expression: 'sqrt(144) + 2^3' });
    expect(result).toEqual({
      expression: 'sqrt(144) + 2^3',
      result: '20',
    });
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
