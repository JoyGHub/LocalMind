import codecs
import math
import os
import queue
import re
import shutil
import signal
import stat
import subprocess
import sys
import tempfile
import threading
import time
from abc import ABC, abstractmethod
from pathlib import Path
from typing import Any


DEFAULT_TIMEOUT_SECONDS = 10
MAX_TIMEOUT_SECONDS = 30
INSTALL_TIMEOUT_SECONDS = 300
MAX_CODE_LENGTH = 256 * 1024
MAX_OUTPUT_BYTES_PER_STREAM = 1024 * 1024
MAX_MOUNTED_FILES = 5
MAX_MOUNTED_TOTAL_BYTES = 150 * 1024 * 1024
MAX_CODE_PACKAGES_BYTES = 500 * 1024 * 1024  # 500 MB cumulative quota
MAX_PROCESS_MEMORY_BYTES = 512 * 1024 * 1024  # 512 MB per process / job
MAX_JOB_MEMORY_BYTES = 512 * 1024 * 1024
MAX_ACTIVE_PROCESSES = 16
MAX_FILE_SIZE_BYTES = 64 * 1024 * 1024  # 64 MB per file on POSIX
TIMEOUT_DRAIN_GRACE_SECONDS = 0.5
TRUNCATION_NOTICE = "\n... [output truncated: exceeded 1 MB limit]\n"
CODE_PACKAGES_DIR = Path(__file__).resolve().parent / "data" / "code_packages"

DEFAULT_PYTHON_SANDBOX_IMAGE = os.environ.get("LOCALMIND_PYTHON_SANDBOX_IMAGE", "python:3.12-alpine")
DEFAULT_NODE_SANDBOX_IMAGE = os.environ.get("LOCALMIND_NODE_SANDBOX_IMAGE", "node:22-alpine")
VALID_SANDBOX_MODES = frozenset({"auto", "container", "local"})

PYTHON_PACKAGE_PATTERN = re.compile(
  r"[A-Za-z0-9][A-Za-z0-9._-]*(?:\[[A-Za-z0-9][A-Za-z0-9._,-]*\])?(?:(?:===|==|~=|!=|<=|>=|<|>)[A-Za-z0-9.*+!-]+)?"
)
JAVASCRIPT_PACKAGE_PATTERN = re.compile(
  r"(?:@[A-Za-z0-9._-]+/)?[A-Za-z0-9][A-Za-z0-9._-]*(?:@[A-Za-z0-9][A-Za-z0-9._+-]*)?"
)

# Curated set of vetted common packages; non-curated packages require explicit user approval.
CURATED_PACKAGES: dict[str, frozenset[str]] = {
  "python": frozenset({
    "numpy",
    "pandas",
    "scipy",
    "matplotlib",
    "sympy",
    "pillow",
    "openpyxl",
    "tabulate",
    "pyyaml",
    "python-dateutil",
    "scikit-learn",
    "pytest",
  }),
  "javascript": frozenset({
    "lodash",
    "dayjs",
    "mathjs",
    "csv-parse",
    "yaml",
    "zod",
    "uuid",
  }),
}

_SENSITIVE_EXACT_NAMES = frozenset({
  ".env",
  ".npmrc",
  ".pypirc",
  ".netrc",
  "id_rsa",
  "id_ed25519",
  "id_ecdsa",
  "id_dsa",
  "credentials.json",
  "secrets.json",
})
_SENSITIVE_SUFFIXES = frozenset({".pem", ".key", ".p12", ".pfx", ".jks", ".kdbx"})

_CONTAINER_RUNTIME_CACHE: tuple[float, str | None] | None = None
_CONTAINER_CACHE_TTL_SECONDS = 30.0


def _extract_package_base_name(language: str, package_spec: str) -> str:
  if language == "python":
    base = re.split(r"[\[\s=<>!~]", package_spec, maxsplit=1)[0]
    return base.strip().lower().replace("_", "-")
  # JavaScript: handle @scope/pkg@version or pkg@version
  if package_spec.startswith("@"):
    slash_idx = package_spec.find("/")
    if slash_idx > 0:
      at_idx = package_spec.find("@", slash_idx + 1)
      return (package_spec[:at_idx] if at_idx > 0 else package_spec).lower()
  at_idx = package_spec.find("@")
  return (package_spec[:at_idx] if at_idx > 0 else package_spec).lower()


def is_curated_package(language: str, package_spec: str) -> bool:
  base = _extract_package_base_name(language, package_spec)
  return base in CURATED_PACKAGES.get(language, frozenset())


def is_sensitive_filename(filename: str) -> bool:
  name = Path(filename or "").name.strip().lower()
  if not name:
    return False
  if name in _SENSITIVE_EXACT_NAMES or name.startswith(".env."):
    return True
  suffix = Path(name).suffix.lower()
  return suffix in _SENSITIVE_SUFFIXES


def get_code_packages_usage_bytes() -> int:
  if not CODE_PACKAGES_DIR.exists():
    return 0
  total = 0
  for root, _dirs, files in os.walk(CODE_PACKAGES_DIR):
    for filename in files:
      try:
        total += (Path(root) / filename).stat().st_size
      except OSError:
        continue
  return total


def list_installed_code_packages() -> dict[str, list[str]]:
  result: dict[str, list[str]] = {"python": [], "javascript": []}
  py_dir = CODE_PACKAGES_DIR / "python"
  if py_dir.is_dir():
    dist_names = sorted({
      p.name.split("-", 1)[0]
      for p in py_dir.glob("*.dist-info")
      if p.is_dir()
    })
    result["python"] = dist_names

  js_pkg_json = CODE_PACKAGES_DIR / "javascript" / "package.json"
  if js_pkg_json.is_file():
    try:
      import json
      data = json.loads(js_pkg_json.read_text(encoding="utf-8"))
      deps = data.get("dependencies") if isinstance(data, dict) else None
      if isinstance(deps, dict):
        result["javascript"] = sorted(str(k) for k in deps.keys())
    except Exception:
      pass
  return result


def clear_installed_code_packages() -> dict[str, Any]:
  if CODE_PACKAGES_DIR.exists():
    shutil.rmtree(CODE_PACKAGES_DIR, ignore_errors=False)
  return {
    "cleared": True,
    "totalBytes": get_code_packages_usage_bytes(),
    "installedPackages": list_installed_code_packages(),
  }


def detect_container_runtime(force_refresh: bool = False) -> str | None:
  global _CONTAINER_RUNTIME_CACHE
  now = time.monotonic()
  if not force_refresh and _CONTAINER_RUNTIME_CACHE is not None:
    cached_at, runtime = _CONTAINER_RUNTIME_CACHE
    if now - cached_at < _CONTAINER_CACHE_TTL_SECONDS:
      return runtime

  detected: str | None = None
  for candidate in ("docker", "podman"):
    binary = shutil.which(candidate)
    if not binary:
      continue
    try:
      probe = subprocess.run(
        [binary, "info"],
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        timeout=3,
        check=False,
      )
      if probe.returncode == 0:
        detected = candidate
        break
    except (OSError, subprocess.SubprocessError):
      continue

  _CONTAINER_RUNTIME_CACHE = (now, detected)
  return detected


def _container_image_available(runtime: str, image: str) -> bool:
  binary = shutil.which(runtime)
  if not binary:
    return False
  try:
    probe = subprocess.run(
      [binary, "image", "inspect", image],
      stdin=subprocess.DEVNULL,
      stdout=subprocess.DEVNULL,
      stderr=subprocess.DEVNULL,
      timeout=3,
      check=False,
    )
    return probe.returncode == 0
  except (OSError, subprocess.SubprocessError):
    return False


def get_code_execution_status() -> dict[str, Any]:
  runtime = detect_container_runtime()
  return {
    "containerRuntime": runtime,
    "sandboxAvailable": runtime is not None,
    "pythonSandboxImage": DEFAULT_PYTHON_SANDBOX_IMAGE,
    "nodeSandboxImage": DEFAULT_NODE_SANDBOX_IMAGE,
    "packagesDir": str(CODE_PACKAGES_DIR),
    "totalPackageBytes": get_code_packages_usage_bytes(),
    "quotaBytes": MAX_CODE_PACKAGES_BYTES,
    "installedPackages": list_installed_code_packages(),
  }


class CodeRunner(ABC):
  language: str
  filename: str

  @abstractmethod
  def command(self, source_path: Path) -> list[str]:
    raise NotImplementedError


def _resolve_sandbox_python_executable() -> str:
  base_exe = getattr(sys, "_base_executable", None)
  if isinstance(base_exe, str) and base_exe and Path(base_exe).is_file():
    return base_exe
  return sys.executable


class PythonRunner(CodeRunner):
  language = "python"
  filename = "main.py"

  def command(self, source_path: Path) -> list[str]:
    # Use the base Python executable with -I -S so execute_code cannot access or mutate
    # LocalMind's own .venv site-packages, and append approved playground packages after stdlib.
    bootstrap = (
      "import runpy, sys\n"
      f"sys.path.append({str(CODE_PACKAGES_DIR / 'python')!r})\n"
      f"sys.argv = [{str(source_path)!r}]\n"
      f"runpy.run_path({str(source_path)!r}, run_name='__main__')\n"
    )
    return [_resolve_sandbox_python_executable(), "-I", "-S", "-X", "utf8", "-u", "-c", bootstrap]


class JavaScriptRunner(CodeRunner):
  language = "javascript"
  filename = "main.js"

  def __init__(self) -> None:
    self.executable = shutil.which("node")

  def command(self, source_path: Path) -> list[str]:
    if not self.executable:
      raise RuntimeError("The Node.js runtime is not installed or is not available on PATH.")
    return [self.executable, str(source_path)]


RUNNERS: dict[str, CodeRunner] = {
  runner.language: runner
  for runner in (PythonRunner(), JavaScriptRunner())
}


def _limit_timeout(timeout_seconds: Any) -> float:
  if timeout_seconds is None:
    return DEFAULT_TIMEOUT_SECONDS
  if isinstance(timeout_seconds, bool) or not isinstance(timeout_seconds, (int, float)):
    raise ValueError("timeout_seconds must be a number.")
  try:
    timeout = float(timeout_seconds)
  except OverflowError as error:
    raise ValueError("timeout_seconds must be a finite number.") from error
  if not math.isfinite(timeout) or timeout <= 0:
    raise ValueError("timeout_seconds must be finite and greater than zero.")
  return min(timeout, MAX_TIMEOUT_SECONDS)


def normalize_sandbox_mode(sandbox_mode: Any) -> str:
  if sandbox_mode is None:
    return "auto"
  if not isinstance(sandbox_mode, str) or sandbox_mode.strip().lower() not in VALID_SANDBOX_MODES:
    raise ValueError(f"Unsupported sandbox_mode {sandbox_mode!r}. Expected one of: auto, container, local.")
  return sandbox_mode.strip().lower()


def normalize_code_execution_request(language: Any, code: Any, timeout_seconds: Any = None) -> tuple[str, str, float]:
  if not isinstance(language, str) or language.lower() not in RUNNERS:
    supported = ", ".join(sorted(RUNNERS))
    received = repr(language) if language is not None else "<missing>"
    raise ValueError(f"Unsupported language {received}. Supported languages: {supported}.")
  if not isinstance(code, str) or not code.strip():
    raise ValueError("code must be a non-empty string.")
  if len(code) > MAX_CODE_LENGTH:
    raise ValueError(f"code must be at most {MAX_CODE_LENGTH} characters.")

  return language.lower(), code, _limit_timeout(timeout_seconds)


def normalize_module_install_request(language: Any, package: Any) -> tuple[str, str]:
  if not isinstance(language, str) or language.lower() not in RUNNERS:
    supported = ", ".join(sorted(RUNNERS))
    received = repr(language) if language is not None else "<missing>"
    raise ValueError(f"Unsupported language {received}. Supported languages: {supported}.")
  if not isinstance(package, str):
    raise ValueError("package must be a package name.")

  language = language.lower()
  pattern = PYTHON_PACKAGE_PATTERN if language == "python" else JAVASCRIPT_PACKAGE_PATTERN
  if not pattern.fullmatch(package):
    raise ValueError(f"Invalid {language} package name or version: {package!r}.")

  return language, package


def _resolve_npm_cli_js(npm_path: str, node_path: str | None) -> Path | None:
  candidates: list[Path] = []
  npm_file = Path(npm_path)
  candidates.append(npm_file.parent / "node_modules" / "npm" / "bin" / "npm-cli.js")
  try:
    resolved_npm = npm_file.resolve()
    candidates.append(resolved_npm.parent / "node_modules" / "npm" / "bin" / "npm-cli.js")
    candidates.append(resolved_npm.parent.parent / "lib" / "node_modules" / "npm" / "bin" / "npm-cli.js")
  except OSError:
    pass
  if node_path:
    node_file = Path(node_path)
    candidates.append(node_file.parent / "node_modules" / "npm" / "bin" / "npm-cli.js")
    candidates.append(node_file.parent.parent / "lib" / "node_modules" / "npm" / "bin" / "npm-cli.js")

  for candidate in candidates:
    if candidate.is_file():
      return candidate
  return None


def install_code_module(language: Any, package: Any, *, approved: bool = True) -> dict[str, Any]:
  language, package = normalize_module_install_request(language, package)
  if not approved:
    raise PermissionError("Package installation requires explicit user approval.")

  current_usage = get_code_packages_usage_bytes()
  if current_usage >= MAX_CODE_PACKAGES_BYTES:
    raise ValueError(
      f"Code packages storage quota ({MAX_CODE_PACKAGES_BYTES // (1024 * 1024)} MB) exceeded. "
      "Clear installed packages in Settings before installing more."
    )

  package_directory = CODE_PACKAGES_DIR / language
  package_directory.mkdir(parents=True, exist_ok=True)

  if language == "python":
    command = [
      sys.executable,
      "-I",
      "-m",
      "pip",
      "install",
      "--no-input",
      "--disable-pip-version-check",
      "--only-binary=:all:",
      "--upgrade",
      "--target",
      str(package_directory),
      package,
    ]
  else:
    npm = shutil.which("npm")
    if not npm:
      return {
        "language": language,
        "package": package,
        "stdout": "",
        "stderr": "",
        "exit_code": None,
        "success": False,
        "error": "The npm package manager is not installed or is not available on PATH.",
      }
    npm_args = [
      "install",
      "--prefix",
      str(package_directory),
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      package,
    ]
    node = shutil.which("node")
    npm_cli = _resolve_npm_cli_js(npm, node)
    if node and npm_cli is not None:
      command = [node, str(npm_cli), *npm_args]
    elif os.name == "nt":
      # Never wrap npm inside cmd.exe /c on Windows (cmd metacharacter injection hazard).
      return {
        "language": language,
        "package": package,
        "stdout": "",
        "stderr": "",
        "exit_code": None,
        "success": False,
        "error": "Could not locate npm-cli.js safely for Node.js execution on Windows.",
      }
    else:
      command = [npm, *npm_args]

  with tempfile.TemporaryDirectory(prefix="localmind-pkg-install-", ignore_cleanup_errors=True) as install_tmp:
    try:
      completed = subprocess.run(
        command,
        cwd=package_directory,
        env=_execution_env(language, work_dir=Path(install_tmp), for_install=True),
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        stdin=subprocess.DEVNULL,
        timeout=INSTALL_TIMEOUT_SECONDS,
        shell=False,
        check=False,
      )
    except subprocess.TimeoutExpired as error:
      stdout = error.stdout or ""
      stderr = error.stderr or ""
      if isinstance(stdout, bytes):
        stdout = stdout.decode("utf-8", errors="replace")
      if isinstance(stderr, bytes):
        stderr = stderr.decode("utf-8", errors="replace")
      return {
        "language": language,
        "package": package,
        "stdout": stdout,
        "stderr": stderr,
        "exit_code": None,
        "success": False,
        "error": f"Package installation timed out after {INSTALL_TIMEOUT_SECONDS} seconds.",
      }

  return {
    "language": language,
    "package": package,
    "stdout": completed.stdout,
    "stderr": completed.stderr,
    "exit_code": completed.returncode,
    "success": completed.returncode == 0,
    "error": None if completed.returncode == 0 else "Package installation failed.",
  }


def _build_minimal_path(language: str | None = None, for_install: bool = False) -> str:
  entries: list[str] = []

  def add_dir(path_str: str | Path | None) -> None:
    if not path_str:
      return
    p = str(path_str)
    if p and p not in entries:
      entries.append(p)

  add_dir(Path(_resolve_sandbox_python_executable()).resolve().parent)
  if for_install:
    add_dir(Path(sys.executable).resolve().parent)
  if language == "javascript" or for_install:
    node = shutil.which("node")
    if node:
      add_dir(Path(node).resolve().parent)
    npm = shutil.which("npm")
    if npm:
      add_dir(Path(npm).resolve().parent)

  if os.name == "nt":
    sys_root = os.environ.get("SYSTEMROOT") or os.environ.get("WINDIR") or r"C:\Windows"
    add_dir(Path(sys_root) / "System32")
    add_dir(sys_root)
  else:
    for posix_dir in ("/usr/local/bin", "/usr/bin", "/bin"):
      if os.path.isdir(posix_dir):
        add_dir(posix_dir)

  return os.pathsep.join(entries)


def _execution_env(
  language: str | None = None,
  work_dir: Path | str | None = None,
  for_install: bool = False,
) -> dict[str, str]:
  """Construct a strict allowlisted environment so host secrets are never exposed."""
  env: dict[str, str] = {
    "PATH": _build_minimal_path(language=language, for_install=for_install),
    "LANG": "C.UTF-8",
    "LC_ALL": "C.UTF-8",
    "NO_COLOR": "1",
    "PYTHON_COLORS": "0",
    "PYTHONUTF8": "1",
    "PYTHONIOENCODING": "utf-8",
    "PYTHONNOUSERSITE": "1",
    "PYTHONDONTWRITEBYTECODE": "1",
    "NODE_DISABLE_COLORS": "1",
    # Keep BLAS/OpenMP single-threaded so numerical libs stay within the 512 MB memory limit.
    "OPENBLAS_NUM_THREADS": "1",
    "OMP_NUM_THREADS": "1",
    "MKL_NUM_THREADS": "1",
    "VECLIB_MAXIMUM_THREADS": "1",
    "NUMEXPR_NUM_THREADS": "1",
    "BLIS_NUM_THREADS": "1",
  }

  if os.name == "nt":
    for key in ("SYSTEMROOT", "WINDIR", "COMSPEC", "PATHEXT"):
      val = os.environ.get(key)
      if val:
        env[key] = val

  if work_dir is not None:
    work_str = str(work_dir)
    env["HOME"] = work_str
    env["TMP"] = work_str
    env["TEMP"] = work_str
    env["TMPDIR"] = work_str
    if os.name == "nt":
      env["USERPROFILE"] = work_str

  if for_install:
    env["PIP_CONFIG_FILE"] = os.devnull
    env["PIP_DISABLE_PIP_VERSION_CHECK"] = "1"
    env["PIP_NO_INPUT"] = "1"
    env["NPM_CONFIG_USERCONFIG"] = os.devnull
    env["NPM_CONFIG_GLOBALCONFIG"] = os.devnull
    env["NPM_CONFIG_AUDIT"] = "false"
    env["NPM_CONFIG_FUND"] = "false"
    env["NPM_CONFIG_IGNORE_SCRIPTS"] = "true"
  else:
    # Block ad-hoc package manager bypasses (pip/npm install) inside execute_code.
    env["PIP_CONFIG_FILE"] = os.devnull
    env["PIP_DISABLE_PIP_VERSION_CHECK"] = "1"
    env["PIP_NO_INPUT"] = "1"
    env["PIP_NO_INDEX"] = "1"
    env["PIP_FIND_LINKS"] = ""
    env["PIP_REQUIRE_VIRTUALENV"] = "1"
    env["NPM_CONFIG_OFFLINE"] = "true"
    env["NPM_CONFIG_USERCONFIG"] = os.devnull
    env["NPM_CONFIG_GLOBALCONFIG"] = os.devnull
    env["NPM_CONFIG_IGNORE_SCRIPTS"] = "true"
    if language == "javascript":
      env["NODE_PATH"] = str(CODE_PACKAGES_DIR / "javascript" / "node_modules")

  return env


def _create_windows_job_object() -> int | None:
  if os.name != "nt":
    return None
  try:
    import ctypes
    from ctypes import wintypes

    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)

    class _JobObjectBasicLimitInformation(ctypes.Structure):
      _fields_ = [
        ("PerProcessUserTimeLimit", wintypes.LARGE_INTEGER),
        ("PerJobUserTimeLimit", wintypes.LARGE_INTEGER),
        ("LimitFlags", wintypes.DWORD),
        ("MinimumWorkingSetSize", ctypes.c_size_t),
        ("MaximumWorkingSetSize", ctypes.c_size_t),
        ("ActiveProcessLimit", wintypes.DWORD),
        ("Affinity", ctypes.c_size_t),
        ("PriorityClass", wintypes.DWORD),
        ("SchedulingClass", wintypes.DWORD),
      ]

    class _IoCounters(ctypes.Structure):
      _fields_ = [
        ("ReadOperationCount", ctypes.c_uint64),
        ("WriteOperationCount", ctypes.c_uint64),
        ("OtherOperationCount", ctypes.c_uint64),
        ("ReadTransferCount", ctypes.c_uint64),
        ("WriteTransferCount", ctypes.c_uint64),
        ("OtherTransferCount", ctypes.c_uint64),
      ]

    class _JobObjectExtendedLimitInformation(ctypes.Structure):
      _fields_ = [
        ("BasicLimitInformation", _JobObjectBasicLimitInformation),
        ("IoInfo", _IoCounters),
        ("ProcessMemoryLimit", ctypes.c_size_t),
        ("JobMemoryLimit", ctypes.c_size_t),
        ("PeakProcessMemoryUsed", ctypes.c_size_t),
        ("PeakJobMemoryUsed", ctypes.c_size_t),
      ]

    job_object_extended_limit_information = 9
    job_object_limit_active_process = 0x00000008
    job_object_limit_process_memory = 0x00000100
    job_object_limit_job_memory = 0x00000200
    job_object_limit_kill_on_job_close = 0x00002000

    kernel32.CreateJobObjectW.argtypes = [wintypes.LPVOID, wintypes.LPCWSTR]
    kernel32.CreateJobObjectW.restype = wintypes.HANDLE
    kernel32.SetInformationJobObject.argtypes = [wintypes.HANDLE, ctypes.c_int, wintypes.LPVOID, wintypes.DWORD]
    kernel32.SetInformationJobObject.restype = wintypes.BOOL
    kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
    kernel32.CloseHandle.restype = wintypes.BOOL

    job = kernel32.CreateJobObjectW(None, None)
    if not job:
      return None

    full_flags = (
      job_object_limit_kill_on_job_close
      | job_object_limit_active_process
      | job_object_limit_process_memory
      | job_object_limit_job_memory
    )
    info = _JobObjectExtendedLimitInformation()
    info.BasicLimitInformation.LimitFlags = full_flags
    info.BasicLimitInformation.ActiveProcessLimit = MAX_ACTIVE_PROCESSES
    info.ProcessMemoryLimit = MAX_PROCESS_MEMORY_BYTES
    info.JobMemoryLimit = MAX_JOB_MEMORY_BYTES

    if not kernel32.SetInformationJobObject(
      job,
      job_object_extended_limit_information,
      ctypes.byref(info),
      ctypes.sizeof(info),
    ):
      # Fallback if nested job restricts memory limits on older Windows hosts
      fallback_info = _JobObjectExtendedLimitInformation()
      fallback_info.BasicLimitInformation.LimitFlags = (
        job_object_limit_kill_on_job_close | job_object_limit_active_process
      )
      fallback_info.BasicLimitInformation.ActiveProcessLimit = MAX_ACTIVE_PROCESSES
      if not kernel32.SetInformationJobObject(
        job,
        job_object_extended_limit_information,
        ctypes.byref(fallback_info),
        ctypes.sizeof(fallback_info),
      ):
        kernel32.CloseHandle(job)
        return None

    return int(job)
  except (AttributeError, OSError):
    return None


def _make_posix_preexec(timeout_seconds: float):
  def _apply_limits() -> None:
    os.setsid()
    try:
      import resource

      cpu_limit = max(1, int(math.ceil(timeout_seconds)) + 1)
      limits = [
        (resource.RLIMIT_AS, MAX_PROCESS_MEMORY_BYTES),
        (resource.RLIMIT_FSIZE, MAX_FILE_SIZE_BYTES),
        (resource.RLIMIT_CPU, cpu_limit),
      ]
      if hasattr(resource, "RLIMIT_NPROC"):
        limits.append((resource.RLIMIT_NPROC, MAX_ACTIVE_PROCESSES))

      for kind, value in limits:
        try:
          soft, hard = resource.getrlimit(kind)
          target = value if hard == resource.RLIM_INFINITY else min(value, hard)
          resource.setrlimit(kind, (target, target))
        except (OSError, ValueError):
          continue
    except ImportError:
      pass

  return _apply_limits


def _assign_process_to_windows_job(job_handle: int | None, process: subprocess.Popen[bytes]) -> bool:
  if os.name != "nt" or job_handle is None:
    return False
  try:
    import ctypes
    from ctypes import wintypes

    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel32.AssignProcessToJobObject.argtypes = [wintypes.HANDLE, wintypes.HANDLE]
    kernel32.AssignProcessToJobObject.restype = wintypes.BOOL
    return bool(kernel32.AssignProcessToJobObject(wintypes.HANDLE(job_handle), wintypes.HANDLE(int(process._handle))))
  except (AttributeError, OSError, ValueError):
    return False


def _close_windows_job_object(job_handle: int | None) -> None:
  if os.name != "nt" or job_handle is None:
    return
  try:
    import ctypes
    from ctypes import wintypes

    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
    kernel32.CloseHandle.restype = wintypes.BOOL
    kernel32.CloseHandle(wintypes.HANDLE(job_handle))
  except (AttributeError, OSError, ValueError):
    pass


def _terminate_process_tree(process: subprocess.Popen[bytes], job_handle: int | None = None) -> None:
  if os.name == "nt":
    terminated_by_job = False
    if job_handle is not None:
      try:
        import ctypes
        from ctypes import wintypes

        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel32.TerminateJobObject.argtypes = [wintypes.HANDLE, wintypes.UINT]
        kernel32.TerminateJobObject.restype = wintypes.BOOL
        terminated_by_job = bool(kernel32.TerminateJobObject(wintypes.HANDLE(job_handle), 1))
      except (AttributeError, OSError, ValueError):
        terminated_by_job = False

    if not terminated_by_job and process.poll() is None:
      try:
        subprocess.run(
          ["taskkill", "/F", "/T", "/PID", str(process.pid)],
          stdin=subprocess.DEVNULL,
          stdout=subprocess.DEVNULL,
          stderr=subprocess.DEVNULL,
          timeout=5,
          check=False,
        )
      except (OSError, subprocess.SubprocessError):
        pass
    if process.poll() is None:
      try:
        process.kill()
      except OSError:
        pass
  else:
    try:
      os.killpg(process.pid, signal.SIGKILL)
    except OSError:
      try:
        process.kill()
      except OSError:
        pass


def _stage_mounted_files(directory: Path, files: Any, *, allow_sensitive_files: bool = False) -> list[dict[str, Any]]:
  if files is None:
    return []
  if not isinstance(files, list):
    raise ValueError("files must be a list.")
  if len(files) > MAX_MOUNTED_FILES:
    raise ValueError(f"At most {MAX_MOUNTED_FILES} files can be mounted per execution.")

  if __package__:
    from .files import storage as file_storage
  else:
    from files import storage as file_storage

  inputs_dir = directory / "inputs"
  mounted: list[dict[str, Any]] = []
  used_names: set[str] = set()
  total_bytes = 0

  for item in files:
    if isinstance(item, str):
      file_ref = item
      raw_name = ""
    elif isinstance(item, dict) and isinstance(item.get("file_id"), str):
      file_ref = item["file_id"]
      raw_name = str(item.get("original_name") or "")
    else:
      raise ValueError("Each entry in files must be a file_id string or object with file_id.")

    if not allow_sensitive_files and (is_sensitive_filename(raw_name) or is_sensitive_filename(file_ref)):
      raise ValueError(f"Mounting sensitive file '{raw_name or file_ref}' is blocked by default.")

    source_path = file_storage.resolve_staged_file_path(file_ref)
    size_bytes = source_path.stat().st_size
    total_bytes += size_bytes
    if total_bytes > MAX_MOUNTED_TOTAL_BYTES:
      raise ValueError("Mounted files exceed the 150 MB per-execution safety limit.")

    inputs_dir.mkdir(parents=True, exist_ok=True)
    fallback_ext = file_storage.get_file_extension(source_path.name)
    safe_orig = file_storage.sanitize_original_name(raw_name or source_path.name, fallback_ext)
    safe_orig = re.sub(r"[^A-Za-z0-9._ -]+", "_", safe_orig).strip() or source_path.name
    if not allow_sensitive_files and is_sensitive_filename(safe_orig):
      raise ValueError(f"Mounting sensitive file '{safe_orig}' is blocked by default.")

    candidate = safe_orig
    if candidate.lower() in used_names:
      stem, dot, ext = safe_orig.rpartition(".")
      if not dot:
        stem, ext = safe_orig, ""
      idx = 2
      while True:
        alt = f"{stem}_{idx}.{ext}" if ext else f"{stem}_{idx}"
        if alt.lower() not in used_names:
          candidate = alt
          break
        idx += 1
    used_names.add(candidate.lower())

    dest_path = (inputs_dir / candidate).resolve()
    if dest_path.parent != inputs_dir.resolve():
      raise ValueError("Invalid mounted filename.")
    shutil.copy2(source_path, dest_path)
    try:
      os.chmod(dest_path, 0o444)
    except OSError:
      pass
    mounted.append({
      "fileName": source_path.name,
      "originalName": safe_orig,
      "path": f"inputs/{candidate}",
      "sizeBytes": size_bytes,
    })

  return mounted


def _make_mounted_files_writable(directory: Path) -> None:
  inputs_dir = directory / "inputs"
  if not inputs_dir.is_dir():
    return
  for item in inputs_dir.iterdir():
    try:
      os.chmod(item, stat.S_IWRITE | stat.S_IREAD)
    except OSError:
      pass


def _build_container_command(
  runtime: str,
  language: str,
  source_path: Path,
  directory: Path,
  has_inputs: bool,
) -> list[str]:
  binary = shutil.which(runtime) or runtime
  image = DEFAULT_PYTHON_SANDBOX_IMAGE if language == "python" else DEFAULT_NODE_SANDBOX_IMAGE
  runner_cmd = (
    ["python", "-I", "-X", "utf8", "-u", f"/workspace/{source_path.name}"]
    if language == "python"
    else ["node", f"/workspace/{source_path.name}"]
  )
  cmd = [
    binary,
    "run",
    "--rm",
    "--network=none",
    "--read-only",
    "--cap-drop=ALL",
    "--security-opt=no-new-privileges:true",
    "--cpus=1",
    "--memory=256m",
    "--memory-swap=256m",
    "--pids-limit=64",
    "--tmpfs",
    "/tmp:rw,noexec,nosuid,size=64m",
    "-e",
    "HOME=/tmp",
    "-e",
    "TMPDIR=/tmp",
    "-e",
    "NO_COLOR=1",
    "-e",
    "PYTHONUTF8=1",
    "-e",
    "PYTHONIOENCODING=utf-8",
    "-e",
    "NODE_DISABLE_COLORS=1",
    "-v",
    f"{source_path.resolve()}:/workspace/{source_path.name}:ro",
    "-w",
    "/workspace",
  ]
  if has_inputs:
    cmd.extend(["-v", f"{(directory / 'inputs').resolve()}:/workspace/inputs:ro"])
  cmd.append(image)
  cmd.extend(runner_cmd)
  return cmd


def stream_code_execution(
  language: Any,
  code: Any,
  timeout_seconds: Any = None,
  files: Any = None,
  sandbox_mode: Any = "auto",
  allow_sensitive_files: bool = False,
):
  language, code, timeout = normalize_code_execution_request(language, code, timeout_seconds)
  normalized_sandbox = normalize_sandbox_mode(sandbox_mode)
  runner = RUNNERS[language]
  started_at = time.perf_counter()
  yield {"type": "started", "language": language, "timeout_seconds": timeout}

  with tempfile.TemporaryDirectory(prefix="localmind-code-", ignore_cleanup_errors=True) as directory:
    dir_path = Path(directory)
    try:
      mounted_files = _stage_mounted_files(dir_path, files, allow_sensitive_files=allow_sensitive_files)
      source_path = dir_path / runner.filename
      source_path.write_text(code, encoding="utf-8")

      active_sandbox = "local"
      exec_command: list[str]
      if normalized_sandbox in {"auto", "container"}:
        runtime = detect_container_runtime()
        image = DEFAULT_PYTHON_SANDBOX_IMAGE if language == "python" else DEFAULT_NODE_SANDBOX_IMAGE
        if runtime and _container_image_available(runtime, image):
          active_sandbox = runtime
          exec_command = _build_container_command(runtime, language, source_path, dir_path, bool(mounted_files))
        elif normalized_sandbox == "container":
          if not runtime:
            raise RuntimeError(
              "Container sandbox mode is enabled, but neither Docker nor Podman is installed and running."
            )
          raise RuntimeError(
            f"Container sandbox mode requires local image '{image}'. Pull it with `{runtime} pull {image}`."
          )
        else:
          exec_command = runner.command(source_path)
      else:
        exec_command = runner.command(source_path)

      process = None
      job_handle = _create_windows_job_object() if active_sandbox == "local" else None
      reader_pairs: list[tuple[threading.Thread, Any]] = []
      stop_readers = threading.Event()
      result: dict[str, Any]
      popen_kwargs: dict[str, Any] = {}
      if os.name == "nt":
        popen_kwargs["creationflags"] = subprocess.CREATE_NEW_PROCESS_GROUP
      elif active_sandbox == "local":
        popen_kwargs["preexec_fn"] = _make_posix_preexec(timeout)
      else:
        popen_kwargs["start_new_session"] = True

      proc_env = (
        os.environ.copy()
        if active_sandbox != "local"
        else _execution_env(language, work_dir=dir_path, for_install=False)
      )

      try:
        process = subprocess.Popen(
          exec_command,
          cwd=directory,
          env=proc_env,
          stdin=subprocess.DEVNULL,
          stdout=subprocess.PIPE,
          stderr=subprocess.PIPE,
          bufsize=0,
          shell=False,
          **popen_kwargs,
        )
        if job_handle is not None and not _assign_process_to_windows_job(job_handle, process):
          _close_windows_job_object(job_handle)
          job_handle = None
      except (OSError, RuntimeError) as exception:
        _close_windows_job_object(job_handle)
        job_handle = None
        result = {
          "language": language,
          "stdout": "",
          "stderr": "",
          "exit_code": None,
          "success": False,
          "error": f"Could not start the {language} runner: {exception}",
          "duration_ms": round((time.perf_counter() - started_at) * 1000),
          "sandbox": active_sandbox,
        }
      else:
        output_queue: queue.Queue[tuple[str, bytes | None]] = queue.Queue(maxsize=32)
        output = {"stdout": "", "stderr": ""}
        output_bytes = {"stdout": 0, "stderr": 0}
        truncated_events = {"stdout": threading.Event(), "stderr": threading.Event()}
        decoders = {
          "stdout": codecs.getincrementaldecoder("utf-8")("replace"),
          "stderr": codecs.getincrementaldecoder("utf-8")("replace"),
        }

        def enqueue(item: tuple[str, bytes | None]) -> None:
          while not stop_readers.is_set():
            try:
              output_queue.put(item, timeout=0.1)
              return
            except queue.Full:
              continue

        def read_pipe(name: str, pipe: Any) -> None:
          try:
            while not stop_readers.is_set():
              chunk = pipe.read(4096)
              if not chunk:
                break
              if not truncated_events[name].is_set():
                enqueue((name, chunk))
          except (OSError, ValueError):
            pass
          finally:
            enqueue((name, None))

        for name, pipe in (("stdout", process.stdout), ("stderr", process.stderr)):
          thread = threading.Thread(target=read_pipe, args=(name, pipe), daemon=True)
          reader_pairs.append((thread, pipe))
          thread.start()

        timed_out = False
        deadline = time.monotonic() + timeout
        drain_deadline: float | None = None
        finished_streams: set[str] = set()
        wait_completed = False
        try:
          while len(finished_streams) < 2:
            now = time.monotonic()
            if not timed_out and now >= deadline:
              timed_out = True
              _terminate_process_tree(process, job_handle)
              drain_deadline = now + TIMEOUT_DRAIN_GRACE_SECONDS
            elif timed_out and drain_deadline is not None and now >= drain_deadline:
              break

            try:
              name, chunk = output_queue.get(timeout=0.05)
            except queue.Empty:
              continue

            if chunk is None:
              finished_streams.add(name)
            text = decoders[name].decode(chunk or b"", final=chunk is None)
            if text and not truncated_events[name].is_set():
              encoded = text.encode("utf-8")
              remaining = MAX_OUTPUT_BYTES_PER_STREAM - output_bytes[name]
              if remaining <= 0:
                truncated_events[name].set()
                output[name] += TRUNCATION_NOTICE
                yield {"type": "output", "stream": name, "text": TRUNCATION_NOTICE}
              elif len(encoded) > remaining:
                kept = encoded[:remaining].decode("utf-8", errors="ignore")
                output_bytes[name] += len(kept.encode("utf-8"))
                truncated_events[name].set()
                emitted = kept + TRUNCATION_NOTICE
                output[name] += emitted
                yield {"type": "output", "stream": name, "text": emitted}
              else:
                output_bytes[name] += len(encoded)
                output[name] += text
                yield {"type": "output", "stream": name, "text": text}

          if timed_out:
            try:
              exit_code = process.wait(timeout=TIMEOUT_DRAIN_GRACE_SECONDS)
              wait_completed = True
            except subprocess.TimeoutExpired:
              exit_code = None
          else:
            exit_code = process.wait()
            wait_completed = True

          error = f"Execution timed out after {timeout:g} seconds." if timed_out else None
          result = {
            "language": language,
            "stdout": output["stdout"],
            "stderr": output["stderr"],
            "exit_code": None if timed_out else exit_code,
            "success": not timed_out and exit_code == 0,
            "error": error,
            "duration_ms": round((time.perf_counter() - started_at) * 1000),
            "sandbox": active_sandbox,
            **({"mounted_files": mounted_files} if mounted_files else {}),
          }
        finally:
          if not wait_completed or job_handle is not None:
            _terminate_process_tree(process, job_handle)
          if not wait_completed:
            try:
              process.wait(timeout=TIMEOUT_DRAIN_GRACE_SECONDS)
            except subprocess.TimeoutExpired:
              pass
          _close_windows_job_object(job_handle)
          stop_readers.set()
          for thread, pipe in reader_pairs:
            thread.join(timeout=0.5)
            if pipe and not thread.is_alive():
              try:
                pipe.close()
              except (OSError, ValueError):
                pass
    finally:
      _make_mounted_files_writable(dir_path)

  yield {"type": "complete", "result": result}


def execute_code(
  language: Any,
  code: Any,
  timeout_seconds: Any = None,
  files: Any = None,
  sandbox_mode: Any = "auto",
  allow_sensitive_files: bool = False,
) -> dict[str, Any]:
  for event in stream_code_execution(
    language,
    code,
    timeout_seconds,
    files=files,
    sandbox_mode=sandbox_mode,
    allow_sensitive_files=allow_sensitive_files,
  ):
    if event["type"] == "complete":
      return event["result"]
  raise RuntimeError("Code execution ended without a result.")
