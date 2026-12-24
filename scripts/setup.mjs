import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PYTHON_VERSION = '3.14';
const isWindows = process.platform === 'win32';
const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(scriptDir, '..');
const venvDir = path.join(rootDir, '.venv');
const requirementsPath = path.join(rootDir, 'backend', 'requirements.txt');
const venvPython = isWindows
  ? path.join(venvDir, 'Scripts', 'python.exe')
  : path.join(venvDir, 'bin', 'python');

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: rootDir,
    stdio: 'inherit',
    ...options,
  });

  if (result.error) {
    throw result.error;
  }

  return result.status ?? 1;
}

function getCandidateUvPaths() {
  const home = os.homedir();
  if (isWindows) {
    const localAppData = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    return [
      'uv',
      path.join(home, '.local', 'bin', 'uv.exe'),
      path.join(home, '.cargo', 'bin', 'uv.exe'),
      path.join(localAppData, 'uv', 'uv.exe'),
    ];
  }

  return ['uv', path.join(home, '.local', 'bin', 'uv'), path.join(home, '.cargo', 'bin', 'uv')];
}

function findUv() {
  for (const candidate of getCandidateUvPaths()) {
    if (candidate !== 'uv' && !fs.existsSync(candidate)) {
      continue;
    }

    const result = spawnSync(candidate, ['--version'], {
      stdio: 'ignore',
    });

    if (!result.error && result.status === 0) {
      return candidate;
    }
  }

  return null;
}

function installUv() {
  console.log('uv is not installed. Installing uv automatically...');

  let status;
  if (isWindows) {
    status = run('powershell', [
      '-NoProfile',
      '-ExecutionPolicy',
      'ByPass',
      '-c',
      'irm https://astral.sh/uv/install.ps1 | iex',
    ]);
  } else {
    status = run('sh', ['-c', 'curl -LsSf https://astral.sh/uv/install.sh | sh']);
  }

  if (status !== 0) {
    throw new Error('Failed to install uv automatically. Please install it from https://docs.astral.sh/uv/ and re-run npm run setup.');
  }
}

function getVenvPythonVersion() {
  if (!fs.existsSync(venvPython)) {
    return null;
  }

  const result = spawnSync(
    venvPython,
    ['-c', 'import sys; print(f"{sys.version_info[0]}.{sys.version_info[1]}")'],
    { encoding: 'utf8' },
  );

  if (result.error || result.status !== 0) {
    return 'invalid';
  }

  return result.stdout.trim();
}

function ensureVenv(uvPath) {
  const existingVersion = getVenvPythonVersion();

  if (existingVersion === PYTHON_VERSION) {
    console.log(`Found existing .venv with Python ${PYTHON_VERSION}. Reusing it.`);
    return;
  }

  const args = ['venv', '--python', PYTHON_VERSION, venvDir];
  if (existingVersion !== null) {
    console.log(
      `Existing .venv uses Python ${existingVersion} instead of ${PYTHON_VERSION}. Recreating .venv...`,
    );
    args.push('--clear');
  } else {
    console.log(`Creating .venv with Python ${PYTHON_VERSION} using uv...`);
  }

  const status = run(uvPath, args);
  if (status !== 0) {
    throw new Error(`uv failed to create .venv with Python ${PYTHON_VERSION}.`);
  }
}

function installPythonDependencies(uvPath) {
  console.log('Installing Python dependencies into .venv...');
  const status = run(uvPath, ['pip', 'install', '--python', venvPython, '-r', requirementsPath]);
  if (status !== 0) {
    throw new Error('Failed to install Python dependencies from backend/requirements.txt.');
  }
}

function installNodeDependencies() {
  console.log('Installing Node.js dependencies...');
  const status = process.env.npm_execpath
    ? run(process.execPath, [process.env.npm_execpath, 'install'])
    : isWindows
      ? run('npm.cmd install', [], { shell: true })
      : run('npm', ['install']);
  if (status !== 0) {
    throw new Error('npm install failed.');
  }
}

function main() {
  let uvPath = findUv();
  if (!uvPath) {
    installUv();
    uvPath = findUv();
  }

  if (!uvPath) {
    throw new Error(
      'uv was installed, but could not be found in this session. Restart your terminal and run npm run setup again.',
    );
  }

  console.log(`Using uv: ${uvPath}`);
  ensureVenv(uvPath);
  installPythonDependencies(uvPath);
  installNodeDependencies();

  console.log('\nSetup complete! Run `npm run start` to launch LocalMind.');
}

try {
  main();
} catch (error) {
  console.error(`\nSetup failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
