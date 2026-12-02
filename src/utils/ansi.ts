const ANSI_ESCAPE_PATTERN = new RegExp(
  '\\u001b(?:\\[[0-?]*[ -/]*[@-~]|\\][^\\u0007\\u001b]*(?:\\u0007|\\u001b\\\\)|\\([0-9A-Za-z]|[@-Z\\\\-_])',
  'g',
);

/**
 * Strips ANSI escape sequences and normalizes Windows CRLF line endings
 * so terminal output renders cleanly in plain `<pre>` elements.
 */
export function sanitizeTerminalOutput(text: string): string {
  if (!text) return '';
  return text.replace(ANSI_ESCAPE_PATTERN, '').replace(/\r\n/g, '\n');
}
