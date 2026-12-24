import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const isWindows = process.platform === 'win32';
const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(scriptDir, '..');
const venvPython = isWindows
  ? path.join(rootDir, '.venv', 'Scripts', 'python.exe')
  : path.join(rootDir, '.venv', 'bin', 'python');

const args = process.argv.slice(2);
if (args.length === 0) {
  console.error('Usage: node scripts/run-python.mjs <python-args...>');
  process.exit(1);
}

const pythonExecutable = fs.existsSync(venvPython) ? venvPython : 'python';
if (pythonExecutable === 'python') {
  console.warn('Warning: .venv not found. Falling back to global `python`. Run `npm run setup` to create .venv.');
}

const child = spawn(pythonExecutable, args, {
  stdio: 'inherit',
  cwd: process.cwd(),
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    if (!child.killed) {
      child.kill(signal);
    }
  });
}

child.on('error', error => {
  console.error(`Failed to start Python (${pythonExecutable}): ${error.message}`);
  process.exit(1);
});

child.on('exit', (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 0);
});
