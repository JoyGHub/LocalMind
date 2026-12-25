import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(scriptDir, '..');
const runtimeConfigPath = path.join(rootDir, 'src', 'assets', 'runtime-config.js');
const wwwRuntimeConfigPath = path.join(rootDir, 'www', 'assets', 'runtime-config.js');

const token = process.env.LOCALMIND_API_TOKEN?.trim() || crypto.randomBytes(32).toString('base64url');
const runtimeConfigSource =
  `// Auto-generated per-session config by scripts/start.mjs (gitignored).\n` +
  `window.__LOCALMIND_API_TOKEN__ = ${JSON.stringify(token)};\n`;

function writeRuntimeConfig() {
  fs.mkdirSync(path.dirname(runtimeConfigPath), { recursive: true });
  fs.writeFileSync(runtimeConfigPath, runtimeConfigSource, { encoding: 'utf8', mode: 0o600 });
  if (fs.existsSync(path.dirname(wwwRuntimeConfigPath))) {
    try {
      fs.writeFileSync(wwwRuntimeConfigPath, runtimeConfigSource, { encoding: 'utf8', mode: 0o600 });
    } catch {
      // Ignore if www/ is still initializing
    }
  }
}

function cleanupRuntimeConfig() {
  for (const target of [runtimeConfigPath, wwwRuntimeConfigPath]) {
    try {
      if (fs.existsSync(target)) {
        fs.unlinkSync(target);
      }
    } catch {
      // Best-effort cleanup on shutdown
    }
  }
}

writeRuntimeConfig();

const concurrentlyEntry = path.join(rootDir, 'node_modules', 'concurrently', 'dist', 'bin', 'index.js');

const args = [
  concurrentlyEntry,
  '-k',
  '-n',
  'UI,LLM,TTS',
  '-c',
  'green,blue,magenta',
  'npm run start:ui',
  'npm run start:llm',
  'npm run start:tts',
];

const child = spawn(process.execPath, args, {
  cwd: rootDir,
  stdio: 'inherit',
  shell: false,
  env: {
    ...process.env,
    LOCALMIND_API_TOKEN: token,
  },
});

let cleanedUp = false;
function handleExit(code = 0) {
  if (!cleanedUp) {
    cleanedUp = true;
    cleanupRuntimeConfig();
  }
  process.exit(code);
}

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    if (!child.killed) {
      child.kill(sig);
    }
    handleExit(0);
  });
}

child.on('exit', code => {
  handleExit(code ?? 0);
});

child.on('error', error => {
  console.error('Failed to launch LocalMind:', error);
  handleExit(1);
});
