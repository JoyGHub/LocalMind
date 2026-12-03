import codecs
import math
import os
import queue
import re
import shutil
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


def _execution_env() -> dict[str, str]:
  env = os.environ.copy()
  for key in ("FORCE_COLOR", "CLICOLOR_FORCE", "PY_COLORS", "ANSICON"):
    env.pop(key, None)
  env["NO_COLOR"] = "1"
  env["PYTHON_COLORS"] = "0"
  env["PYTHONUTF8"] = "1"
  env["PYTHONIOENCODING"] = "utf-8"
  env["NODE_DISABLE_COLORS"] = "1"
  return env


def stream_code_execution(language: Any, code: Any, timeout_seconds: Any = None):
  language, code, timeout = normalize_code_execution_request(language, code, timeout_seconds)
  runner = RUNNERS[language]
  started_at = time.perf_counter()
  yield {"type": "started", "language": language, "timeout_seconds": timeout}

  execution_root = CODE_PACKAGES_DIR / language
  execution_root.mkdir(parents=True, exist_ok=True)
  with tempfile.TemporaryDirectory(prefix="localmind-code-", dir=execution_root) as directory:
    source_path = Path(directory) / runner.filename
    source_path.write_text(code, encoding="utf-8")
    process = None
    reader_threads: list[threading.Thread] = []
    stop_readers = threading.Event()
    result: dict[str, Any]
    try:
      process = subprocess.Popen(
        runner.command(source_path),
        cwd=directory,
        env=_execution_env(),
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        bufsize=0,
        shell=False,
      )
    except (OSError, RuntimeError) as exception:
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
            enqueue((name, chunk))
        finally:
          enqueue((name, None))

      for name, pipe in (("stdout", process.stdout), ("stderr", process.stderr)):
        thread = threading.Thread(target=read_pipe, args=(name, pipe), daemon=True)
        reader_threads.append(thread)
        thread.start()

      timed_out = False
      deadline = time.monotonic() + timeout
      finished_streams: set[str] = set()
      try:
        while len(finished_streams) < 2:
          if not timed_out and process.poll() is None and time.monotonic() >= deadline:
            timed_out = True
            try:
              process.kill()
            except OSError:
              pass

          try:
            name, chunk = output_queue.get(timeout=0.05)
          except queue.Empty:
            continue

          if chunk is None:
            finished_streams.add(name)
          text = decoders[name].decode(chunk or b"", final=chunk is None)
          if text:
            output[name] += text
            yield {"type": "output", "stream": name, "text": text}

        exit_code = process.wait()
        error = f"Execution timed out after {timeout:g} seconds." if timed_out else None
        result = {
          "language": language,
          "stdout": output["stdout"],
          "stderr": output["stderr"],
          "exit_code": None if timed_out else exit_code,
          "success": not timed_out and exit_code == 0,
          "error": error,
          "duration_ms": round((time.perf_counter() - started_at) * 1000),
        }
      finally:
        if process.poll() is None:
          try:
            process.kill()
          except OSError:
            pass
          process.wait()
        stop_readers.set()
        for pipe in (process.stdout, process.stderr):
          if pipe:
            pipe.close()
        for thread in reader_threads:
          thread.join(timeout=1)

  yield {"type": "complete", "result": result}


def execute_code(language: Any, code: Any, timeout_seconds: Any = None) -> dict[str, Any]:
  for event in stream_code_execution(language, code, timeout_seconds):
    if event["type"] == "complete":
      return event["result"]
  raise RuntimeError("Code execution ended without a result.")
