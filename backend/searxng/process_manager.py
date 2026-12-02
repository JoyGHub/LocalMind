import atexit
import os
import subprocess
import sys
import threading
import time
from pathlib import Path
from urllib.error import URLError
from urllib.request import Request, urlopen


PROJECT_ROOT = Path(__file__).resolve().parents[2]
INSTALL_DIR = PROJECT_ROOT / "modules" / "searxng"
REPO_DIR = INSTALL_DIR / "repo"
VENV_DIR = INSTALL_DIR / ".venv"
SETTINGS_PATH = INSTALL_DIR / "settings.yml"
INSTANCE_URL = "http://127.0.0.1:8888"
HEALTH_URL = f"{INSTANCE_URL}/search?q=test&format=json"

_process = None
_process_lock = threading.RLock()


def _webapp_command(python_executable: Path) -> list[str]:
    if sys.platform == "win32":
        # SearXNG imports the Unix-only pwd module even when Valkey is disabled.
        bootstrap = (
            "import runpy, sys, types; "
            "sys.modules['pwd'] = types.ModuleType('pwd'); "
            "sys.argv = ['searx/webapp.py']; "
            "runpy.run_path('searx/webapp.py', run_name='__main__')"
        )
        return [str(python_executable), "-c", bootstrap]
    return [str(python_executable), "searx/webapp.py"]


def _venv_python() -> Path:
    if sys.platform == "win32":
        return VENV_DIR / "Scripts" / "python.exe"
    return VENV_DIR / "bin" / "python"


def is_running() -> bool:
    with _process_lock:
        return _process is not None and _process.poll() is None


def health_check(timeout: float = 1.0) -> bool:
    try:
        request = Request(HEALTH_URL, headers={"Accept": "application/json"})
        with urlopen(request, timeout=timeout) as response:
            return response.status == 200
    except (OSError, URLError, ValueError):
        return False


def start(timeout: float = 15.0) -> None:
    global _process
    with _process_lock:
        if _process is not None and _process.poll() is not None:
            _process = None
        if _process is None:
            python_executable = _venv_python()
            app_script = REPO_DIR / "searx" / "webapp.py"
            if not python_executable.is_file():
                raise RuntimeError("The SearXNG virtual environment is not installed.")
            if not app_script.is_file():
                raise RuntimeError("The SearXNG repository is incomplete. Reinstall SearXNG and try again.")
            environment = os.environ.copy()
            environment["SEARXNG_SETTINGS_PATH"] = str(SETTINGS_PATH)
            _process = subprocess.Popen(
                _webapp_command(python_executable),
                cwd=str(REPO_DIR),
                env=environment,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )

        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            if _process.poll() is not None:
                returncode = _process.returncode
                _process = None
                raise RuntimeError(f"SearXNG exited during startup (exit code {returncode}).")
            if health_check():
                return
            time.sleep(0.25)
        stop()
        raise RuntimeError("SearXNG did not become ready within 15 seconds.")


def stop() -> None:
    global _process
    with _process_lock:
        process = _process
        if process is None:
            return
        if process.poll() is None:
            try:
                process.terminate()
                try:
                    process.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait(timeout=5)
            except ProcessLookupError:
                pass
        _process = None


def restart() -> None:
    stop()
    start()


atexit.register(stop)
