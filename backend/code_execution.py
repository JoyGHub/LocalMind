import codecs
import math
import os
import queue
import re
import shutil
import signal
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
TIMEOUT_DRAIN_GRACE_SECONDS = 0.5
TRUNCATION_NOTICE = "\n... [output truncated: exceeded 1 MB limit]\n"
CODE_PACKAGES_DIR = Path(__file__).resolve().parent / "data" / "code_packages"

PYTHON_PACKAGE_PATTERN = re.compile(
  r"[A-Za-z0-9][A-Za-z0-9._-]*(?:\[[A-Za-z0-9][A-Za-z0-9._,-]*\])?(?:(?:===|==|~=|!=|<=|>=|<|>)[A-Za-z0-9.*+!-]+)?"
)
JAVASCRIPT_PACKAGE_PATTERN = re.compile(
  r"(?:@[A-Za-z0-9._-]+/)?[A-Za-z0-9][A-Za-z0-9._-]*(?:@[A-Za-z0-9][A-Za-z0-9._+-]*)?"
)


class CodeRunner(ABC):
  language: str
  filename: str

  @abstractmethod
  def command(self, source_path: Path) -> list[str]:
    raise NotImplementedError


class PythonRunner(CodeRunner):
  language = "python"
  filename = "main.py"

  def command(self, source_path: Path) -> list[str]:
    bootstrap = (
      "import runpy, sys\n"
      f"sys.path.insert(0, {str(CODE_PACKAGES_DIR / 'python')!r})\n"
      f"sys.argv = [{str(source_path)!r}]\n"
      f"runpy.run_path({str(source_path)!r}, run_name='__main__')\n"
    )
    return [sys.executable, "-I", "-X", "utf8", "-u", "-c", bootstrap]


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


def install_code_module(language: Any, package: Any) -> dict[str, Any]:
  language, package = normalize_module_install_request(language, package)
  package_directory = CODE_PACKAGES_DIR / language
  package_directory.mkdir(parents=True, exist_ok=True)

  if language == "python":
    command = [
      sys.executable,
      "-I",
      "-m",
      "pip",
      "install",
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
    npm_args = ["install", "--prefix", str(package_directory), "--ignore-scripts", package]
    node = shutil.which("node")
    npm_cli = Path(npm).parent / "node_modules" / "npm" / "bin" / "npm-cli.js"
    if node and npm_cli.is_file():
      command = [node, str(npm_cli), *npm_args]
    elif os.name == "nt":
      command = [
        os.environ.get("COMSPEC", "cmd.exe"),
        "/d",
        "/s",
        "/c",
        subprocess.list2cmdline([npm, *npm_args]),
      ]
    else:
      command = [npm, *npm_args]

  try:
    completed = subprocess.run(
      command,
      cwd=package_directory,
      env=_execution_env(),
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


def _execution_env(language: str | None = None) -> dict[str, str]:
  env = os.environ.copy()
  for key in ("FORCE_COLOR", "CLICOLOR_FORCE", "PY_COLORS", "ANSICON"):
    env.pop(key, None)
  env["NO_COLOR"] = "1"
  env["PYTHON_COLORS"] = "0"
  env["PYTHONUTF8"] = "1"
  env["PYTHONIOENCODING"] = "utf-8"
  env["NODE_DISABLE_COLORS"] = "1"
  if language == "javascript":
    node_modules = str(CODE_PACKAGES_DIR / "javascript" / "node_modules")
    existing_node_path = env.get("NODE_PATH")
    env["NODE_PATH"] = f"{node_modules}{os.pathsep}{existing_node_path}" if existing_node_path else node_modules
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

    info = _JobObjectExtendedLimitInformation()
    info.BasicLimitInformation.LimitFlags = job_object_limit_kill_on_job_close
    if not kernel32.SetInformationJobObject(
      job,
      job_object_extended_limit_information,
      ctypes.byref(info),
      ctypes.sizeof(info),
    ):
      kernel32.CloseHandle(job)
      return None

    return int(job)
  except (AttributeError, OSError):
    return None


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


def _stage_mounted_files(directory: Path, files: Any) -> list[dict[str, Any]]:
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

    source_path = file_storage.resolve_staged_file_path(file_ref)
    size_bytes = source_path.stat().st_size
    total_bytes += size_bytes
    if total_bytes > MAX_MOUNTED_TOTAL_BYTES:
      raise ValueError("Mounted files exceed the 150 MB per-execution safety limit.")

    inputs_dir.mkdir(parents=True, exist_ok=True)
    fallback_ext = file_storage.get_file_extension(source_path.name)
    safe_orig = file_storage.sanitize_original_name(raw_name or source_path.name, fallback_ext)
    # Strip path separators and keep filesystem-safe characters for mounted copy name
    safe_orig = re.sub(r"[^A-Za-z0-9._ -]+", "_", safe_orig).strip() or source_path.name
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
    mounted.append({
      "fileName": source_path.name,
      "originalName": safe_orig,
      "path": f"inputs/{candidate}",
      "sizeBytes": size_bytes,
    })

  return mounted


def stream_code_execution(language: Any, code: Any, timeout_seconds: Any = None, files: Any = None):
  language, code, timeout = normalize_code_execution_request(language, code, timeout_seconds)
  runner = RUNNERS[language]
  started_at = time.perf_counter()
  yield {"type": "started", "language": language, "timeout_seconds": timeout}

  with tempfile.TemporaryDirectory(prefix="localmind-code-", ignore_cleanup_errors=True) as directory:
    mounted_files = _stage_mounted_files(Path(directory), files)
    source_path = Path(directory) / runner.filename
    source_path.write_text(code, encoding="utf-8")
    process = None
    job_handle = _create_windows_job_object()
    reader_pairs: list[tuple[threading.Thread, Any]] = []
    stop_readers = threading.Event()
    result: dict[str, Any]
    popen_kwargs: dict[str, Any] = {}
    if os.name == "nt":
      popen_kwargs["creationflags"] = subprocess.CREATE_NEW_PROCESS_GROUP
    else:
      popen_kwargs["start_new_session"] = True
    try:
      process = subprocess.Popen(
        runner.command(source_path),
        cwd=directory,
        env=_execution_env(language),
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

  yield {"type": "complete", "result": result}


def execute_code(language: Any, code: Any, timeout_seconds: Any = None, files: Any = None) -> dict[str, Any]:
  for event in stream_code_execution(language, code, timeout_seconds, files=files):
    if event["type"] == "complete":
      return event["result"]
  raise RuntimeError("Code execution ended without a result.")
