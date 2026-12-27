import { ToolDefinition } from './tool.interface';
import { evaluate } from 'mathjs';

const SUPERSCRIPT_DIGITS: Record<string, string> = {
  '⁰': '0',
  '¹': '1',
  '²': '2',
  '³': '3',
  '⁴': '4',
  '⁵': '5',
  '⁶': '6',
  '⁷': '7',
  '⁸': '8',
  '⁹': '9',
  '⁻': '-',
  '⁺': '+',
};

function replaceUnicodeConstant(expr: string, symbol: string, replacement: string): string {
  return expr.replace(new RegExp(symbol, 'g'), (_match, offset: number, full: string) => {
    const prev = offset > 0 ? full[offset - 1] : '';
    const next = offset + symbol.length < full.length ? full[offset + symbol.length] : '';
    const prefix = /[0-9a-zA-Z_)]/.test(prev) ? '*' : '';
    const suffix = /[a-zA-Z_(]/.test(next) ? '*' : '';
    return `${prefix}${replacement}${suffix}`;
  });
}

export function normalizeCalculatorExpression(raw: string): string {
  let expr = String(raw ?? '').trim();
  if (!expr) return '';

  // Strip surrounding LaTeX math delimiters if a model wraps the expression
  expr = expr
    .replace(/^\$\$([\s\S]+)\$\$$/, '$1')
    .replace(/^\$([\s\S]+)\$$/, '$1')
    .replace(/^\\\(([\s\S]+)\\\)$/, '$1')
    .replace(/^\\\[([\s\S]+)\\\]$/, '$1')
    .trim();

  // Convert Unicode superscripts (e.g. "3²" -> "3^2", "10⁻³" -> "10^-3", "(2+1)³" -> "(2+1)^3")
  expr = expr.replace(/[⁻⁺]?[⁰¹²³⁴⁵⁶⁷⁸⁹]+/g, match => {
    const ascii = Array.from(match)
      .map(ch => SUPERSCRIPT_DIGITS[ch] ?? ch)
      .join('');
    return `^${ascii}`;
  });

  // Replace Unicode operators & Python power syntax
  expr = expr
    .replace(/[−–—]/g, '-')
    .replace(/[×·⋅]/g, '*')
    .replace(/÷/g, '/')
    .replace(/\*\*/g, '^');

  // Replace Unicode square/cube roots (both "√(144)" and shorthand "√144")
  expr = expr
    .replace(/√\s*\(/g, 'sqrt(')
    .replace(/√\s*([0-9]+(?:\.[0-9]+)?|[a-zA-Z_][a-zA-Z0-9_]*)/g, 'sqrt($1)')
    .replace(/∛\s*\(/g, 'cbrt(')
    .replace(/∛\s*([0-9]+(?:\.[0-9]+)?|[a-zA-Z_][a-zA-Z0-9_]*)/g, 'cbrt($1)');

  // Replace Unicode constants π, τ, φ
  expr = replaceUnicodeConstant(expr, 'π', 'pi');
  expr = replaceUnicodeConstant(expr, 'τ', 'tau');
  expr = replaceUnicodeConstant(expr, 'φ', 'phi');

  // Replace natural log alias ln( with mathjs log(
  expr = expr.replace(/\bln\s*\(/gi, 'log(');

  return expr.trim();
}

export const calculatorTool: ToolDefinition = {
  name: 'calculator',
  description:
    'Uses mathjs to evaluate numeric mathematical expressions (arithmetic, roots, logarithms, trigonometry, unit expressions, matrices, etc.). Does NOT solve algebraic equations or symbolic expressions (no solve(), no unknown variables with "="). For equation solving or symbolic algebra, use execute_code with Python (e.g., sympy) instead.',
  parameters: {
    type: 'object',
    properties: {
      expression: {
        type: 'string',
        description:
          'A numeric mathjs expression to evaluate (e.g., "2 + 2", "sqrt(144)", "sin(45 deg) ^ 2", "(12.5 / 100) * 80", "5 m/s * 10 s to m"). Do not pass symbolic equations like "solve(x^2 - 25 = 0, x)".',
      },
    },
    required: ['expression'],
  },
  execute: async (args: { expression: string }) => {
    try {
      const normalized = normalizeCalculatorExpression(args.expression);
      const rawResult = evaluate(normalized);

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
