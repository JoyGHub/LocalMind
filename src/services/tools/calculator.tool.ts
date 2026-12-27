import { ToolDefinition } from './tool.interface';
import { evaluate } from 'mathjs';

export const calculatorTool: ToolDefinition = {
  name: 'calculator',
  description:
    'Uses mathjs to evaluate numeric mathematical expressions (arithmetic, roots, trigonometry, percentages, matrices, etc.). Does NOT solve algebraic equations or symbolic expressions (no solve(), no unknown variables with "="). For equation solving or symbolic algebra, use execute_code with Python (e.g., sympy) instead.',
  parameters: {
    type: 'object',
    properties: {
      expression: {
        type: 'string',
        description:
          'A numeric mathjs expression to evaluate (e.g., "2 + 2", "sqrt(144)", "sin(45 deg) ^ 2", "12.5% of 80"). Do not pass symbolic equations like "solve(x^2 - 25 = 0, x)".',
      },
    },
    required: ['expression'],
  },
  execute: async (args: { expression: string }) => {
    try {
      const rawResult = evaluate(args.expression);

      return {
        expression: args.expression,
        result: rawResult.toString(),
      };
    } catch (error: any) {
      const looksSymbolic = /\bsolve\s*\(/i.test(args.expression) || /(?:^|[^=!<>])=(?!=)/.test(args.expression);
      const hint = looksSymbolic
        ? ' Note: calculator only evaluates numeric expressions and cannot solve equations symbolically; use execute_code with Python (e.g., sympy) instead.'
        : '';
      return {
        error: `Failed to evaluate "${args.expression}". Ensure it is a valid numeric mathjs expression.${hint} Details: ${error.message}`,
      };
    }
  },
};
