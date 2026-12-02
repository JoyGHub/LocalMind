import { describe, expect, it } from '@jest/globals';
import { sanitizeTerminalOutput } from './ansi';

describe('sanitizeTerminalOutput', () => {
  it('strips ANSI color escape sequences from Python tracebacks', () => {
    const raw =
      'Traceback (most recent call last):\r\n' +
      '  File \u001b[35m"main.py"\u001b[0m, line \u001b[35m4\u001b[0m, in \u001b[35m<module>\u001b[0m\r\n' +
      '    value = \u001b[31m1 \u001b[0m\u001b[1;31m/\u001b[0m\u001b[31m 0\u001b[0m\r\n' +
      '\u001b[1;35mZeroDivisionError\u001b[0m: \u001b[35mdivision by zero\u001b[0m\r\n';

    expect(sanitizeTerminalOutput(raw)).toBe(
      'Traceback (most recent call last):\n' +
        '  File "main.py", line 4, in <module>\n' +
        '    value = 1 / 0\n' +
        'ZeroDivisionError: division by zero\n',
    );
  });

  it('preserves emojis and unicode characters', () => {
    expect(sanitizeTerminalOutput('Hello 🚀🎉✅\r\n')).toBe('Hello 🚀🎉✅\n');
  });
});
