import crypto from 'node:crypto';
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
const requirementsLockPath = path.join(rootDir, 'backend', 'requirements-lock.txt');
const checksumsPath = path.join(rootDir, 'backend', 'core', 'checksums.json');
const localUvDir = path.join(rootDir, 'modules', 'uv');
const venvPython = isWindows
  ? path.join(venvDir, 'Scripts', 'python.exe')
  : path.join(venvDir, 'bin', 'python');

const ALLOWED_DOWNLOAD_HOSTS = new Set([
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
]);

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
      path.join(localUvDir, 'uv.exe'),
      'uv',
      path.join(home, '.local', 'bin', 'uv.exe'),
      path.join(home, '.cargo', 'bin', 'uv.exe'),
      path.join(localAppData, 'uv', 'uv.exe'),
    ];
  }

  return [
    path.join(localUvDir, 'uv'),
    'uv',
    path.join(home, '.local', 'bin', 'uv'),
    path.join(home, '.cargo', 'bin', 'uv'),
  ];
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

function getUvAssetName() {
  const arch = process.arch;
  if (process.platform === 'win32') {
    if (arch === 'x64') return 'uv-x86_64-pc-windows-msvc.zip';
    if (arch === 'arm64') return 'uv-aarch64-pc-windows-msvc.zip';
  } else if (process.platform === 'darwin') {
    if (arch === 'arm64') return 'uv-aarch64-apple-darwin.tar.gz';
    if (arch === 'x64') return 'uv-x86_64-apple-darwin.tar.gz';
  } else if (process.platform === 'linux') {
    if (arch === 'x64') return 'uv-x86_64-unknown-linux-gnu.tar.gz';
    if (arch === 'arm64') return 'uv-aarch64-unknown-linux-gnu.tar.gz';
  }
  throw new Error(`Unsupported platform/architecture for pinned uv download: ${process.platform}/${arch}`);
}

function validateDownloadUrl(rawUrl) {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'https:') {
    throw new Error(`Refusing non-HTTPS download URL: ${rawUrl}`);
  }
  const host = parsed.hostname.toLowerCase();
  if (!ALLOWED_DOWNLOAD_HOSTS.has(host) && !host.endsWith('.githubusercontent.com')) {
    throw new Error(`Refusing untrusted download host: ${host}`);
  }
  return parsed.toString();
}

async function downloadVerifiedArchive(url, expectedSha256, destPath) {
  let currentUrl = validateDownloadUrl(url);
  let response = null;

  for (let redirectCount = 0; redirectCount < 6; redirectCount++) {
    response = await fetch(currentUrl, {
      redirect: 'manual',
      headers: { 'User-Agent': 'LocalMind' },
    });
    if (response.status >= 300 && response.status < 400 && response.headers.get('location')) {
      const nextUrl = new URL(response.headers.get('location'), currentUrl).toString();
      currentUrl = validateDownloadUrl(nextUrl);
      continue;
    }
    break;
  }

  if (!response || !response.ok) {
    throw new Error(`Failed to download uv archive (HTTP ${response?.status ?? 'unknown'}).`);
  }

  const buffer = Buffer.from(await response.arrayBuffer());
  const actualSha256 = crypto.createHash('sha256').update(buffer).digest('hex').toLowerCase();
  const normalizedExpected = expectedSha256.trim().toLowerCase();
  if (actualSha256.length !== normalizedExpected.length || !crypto.timingSafeEqual(Buffer.from(actualSha256), Buffer.from(normalizedExpected))) {
    throw new Error(`SHA-256 verification failed for ${path.basename(destPath)}: expected ${normalizedExpected}, got ${actualSha256}.`);
  }

  const partPath = `${destPath}.part`;
  try {
    fs.writeFileSync(partPath, buffer);
    fs.renameSync(partPath, destPath);
  } catch (error) {
    fs.rmSync(partPath, { force: true });
    throw error;
  }
}

function findFileRecursive(dir, targetName) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const found = findFileRecursive(full, targetName);
      if (found) return found;
    } else if (entry.isFile() && entry.name.toLowerCase() === targetName.toLowerCase()) {
      return full;
    }
  }
  return null;
}

async function installUv() {
  const checksums = JSON.parse(fs.readFileSync(checksumsPath, 'utf8'));
  const uvConfig = checksums?.uv;
  const assetName = getUvAssetName();
  const expectedSha256 = uvConfig?.assets?.[assetName];
  if (!uvConfig?.baseUrl || !expectedSha256) {
    throw new Error(`Missing pinned checksum entry for ${assetName} in backend/core/checksums.json.`);
  }

  const downloadUrl = `${uvConfig.baseUrl}/${assetName}`;
  console.log(`uv is not installed. Downloading verified uv ${uvConfig.version} (${assetName})...`);

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'localmind-uv-'));
  const archivePath = path.join(tempDir, assetName);
  const extractDir = path.join(tempDir, 'extracted');

  try {
    await downloadVerifiedArchive(downloadUrl, expectedSha256, archivePath);
    fs.mkdirSync(extractDir, { recursive: true });

    let status;
    if (assetName.endsWith('.zip')) {
      status = run('tar', ['-xf', archivePath, '-C', extractDir]);
    } else {
      status = run('tar', ['-xzf', archivePath, '-C', extractDir]);
    }
    if (status !== 0) {
      throw new Error(`Failed to extract ${assetName}.`);
    }

    const binaryName = isWindows ? 'uv.exe' : 'uv';
    const extractedBinary = findFileRecursive(extractDir, binaryName);
    if (!extractedBinary) {
      throw new Error(`Verified archive did not contain ${binaryName}.`);
    }

    fs.mkdirSync(localUvDir, { recursive: true });
    const targetBinary = path.join(localUvDir, binaryName);
    fs.copyFileSync(extractedBinary, targetBinary);
    if (!isWindows) {
      fs.chmodSync(targetBinary, 0o755);
    }
    console.log(`Installed verified uv ${uvConfig.version} to ${targetBinary}`);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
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
  const useLockfile = fs.existsSync(requirementsLockPath);
  const reqFile = useLockfile ? requirementsLockPath : requirementsPath;
  console.log(`Installing Python dependencies into .venv from ${path.basename(reqFile)}...`);
  const args = ['pip', 'install', '--python', venvPython];
  if (useLockfile) {
    args.push('--require-hashes');
  }
  args.push('-r', reqFile);
  const status = run(uvPath, args);
  if (status !== 0) {
    throw new Error(`Failed to install Python dependencies from ${path.relative(rootDir, reqFile)}.`);
  }
}

function installNodeDependencies() {
  console.log('Installing Node.js dependencies...');
  const status = process.env.npm_execpath
    ? run(process.execPath, [process.env.npm_execpath, 'install'])
    : isWindows
      ? run('npm.cmd', ['install'])
      : run('npm', ['install']);
  if (status !== 0) {
    throw new Error('npm install failed.');
  }
}

async function main() {
  let uvPath = findUv();
  if (!uvPath) {
    await installUv();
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

main().catch(error => {
  console.error(`\nSetup failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
