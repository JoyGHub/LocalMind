import json
import os
import re
import secrets
import shutil
import stat
import subprocess
import sys
from datetime import datetime, timezone

if __package__ and "." in __package__:
    from ..archive_utils import load_checksums_manifest
    from . import process_manager
elif __package__:
    from archive_utils import load_checksums_manifest
    from . import process_manager
else:
    from archive_utils import load_checksums_manifest
    import process_manager


INSTALL_DIR = process_manager.INSTALL_DIR
REPO_DIR = process_manager.REPO_DIR
VENV_DIR = process_manager.VENV_DIR
SETTINGS_PATH = process_manager.SETTINGS_PATH
META_PATH = INSTALL_DIR / "install_meta.json"
REPO_URL = "https://github.com/searxng/searxng.git"
PINNED_SEARXNG_COMMIT = str(load_checksums_manifest()["searxng"]["commit"])
PORT = 8888


def _configure_windows_checkout(initialize=False):
    if sys.platform == "win32":
        _run(
            [
                "git",
                "-C",
                str(REPO_DIR),
                "sparse-checkout",
                "set",
                "--no-cone",
                "/*",
                "/*/**",
                "!**/*:*",
            ],
            "Could not configure the SearXNG repository for Windows",
        )
        if initialize:
            _run(
                [
                    "git",
                    "-C",
                    str(REPO_DIR),
                    "checkout",
                    "--detach",
                    PINNED_SEARXNG_COMMIT,
                ],
                "Could not check out the pinned SearXNG commit",
            )


def _verify_pinned_commit():
    result = _run(
        ["git", "-C", str(REPO_DIR), "rev-parse", "HEAD"],
        "Could not verify the SearXNG repository commit",
        timeout=30,
    )
    actual_commit = result.stdout.strip().lower()
    if actual_commit != PINNED_SEARXNG_COMMIT.lower():
        raise RuntimeError(
            f"SearXNG commit verification failed: expected {PINNED_SEARXNG_COMMIT}, got {actual_commit}."
        )


def _progress(status, stage, percent, message, error=None):
    event = {
        "status": status,
        "stage": stage,
        "percent": percent,
        "message": message,
    }
    if error:
        event["error"] = error
    return event


def _run(command, message, timeout=1800):
    try:
        result = subprocess.run(
            command,
            cwd=str(INSTALL_DIR if command[0] == "git" else REPO_DIR),
            check=False,
            capture_output=True,
            text=True,
            timeout=timeout,
        )
    except FileNotFoundError as error:
        if command[0] == "git":
            raise RuntimeError("Git was not found. Install Git and ensure it is available on PATH.") from error
        raise RuntimeError(f"{message} Could not start {command[0]}: {error}") from error
    except subprocess.TimeoutExpired as error:
        raise RuntimeError(f"{message} timed out.") from error
    if result.returncode:
        detail = (result.stderr or result.stdout or "").strip()
        if len(detail) > 1200:
            detail = detail[-1200:]
        raise RuntimeError(f"{message}{': ' + detail if detail else ''}")
    return result


def _get_venv_python():
    if sys.platform == "win32":
        return VENV_DIR / "Scripts" / "python.exe"
    return VENV_DIR / "bin" / "python"


def _retry_readonly_removal(function, path, error_info):
    error = error_info[1]
    if not isinstance(error, PermissionError):
        raise error.with_traceback(error_info[2])
    os.chmod(path, stat.S_IWRITE)
    function(path)


def _existing_secret_key():
    if not SETTINGS_PATH.is_file():
        return None
    try:
        settings = SETTINGS_PATH.read_text(encoding="utf-8")
    except OSError:
        return None
    match = re.search(r'^\s*secret_key:\s*["\']?([^"\'\s#]+)', settings, re.MULTILINE)
    return match.group(1) if match else None


def _write_config_and_metadata():
    secret_key = _existing_secret_key() or secrets.token_hex(32)
    settings_content = (
        "use_default_settings: true\n\n"
        "server:\n"
        f'  secret_key: "{secret_key}"\n'
        "  limiter: false\n"
        '  bind_address: "127.0.0.1"\n'
        f"  port: {PORT}\n\n"
        "search:\n"
        "  formats:\n"
        "    - html\n"
        "    - json\n"
    ).encode("utf-8")
    SETTINGS_PATH.parent.mkdir(parents=True, exist_ok=True)
    fd = os.open(str(SETTINGS_PATH), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    try:
        os.write(fd, settings_content)
    finally:
        os.close(fd)
    if os.name != "nt":
        try:
            os.chmod(SETTINGS_PATH, 0o600)
        except OSError:
            pass
    commit = None
    try:
        commit_result = subprocess.run(
            ["git", "-C", str(REPO_DIR), "rev-parse", "--short", "HEAD"],
            check=False,
            capture_output=True,
            text=True,
            timeout=10,
        )
        if commit_result.returncode == 0:
            commit = commit_result.stdout.strip() or None
    except (FileNotFoundError, subprocess.TimeoutExpired):
        pass

    metadata = {
        "installedAt": datetime.now(timezone.utc).isoformat(),
        "commit": commit,
        "port": PORT,
        "instanceUrl": process_manager.INSTANCE_URL,
        "repoPath": str(REPO_DIR),
        "venvPath": str(VENV_DIR),
        "settingsPath": str(SETTINGS_PATH),
    }
    META_PATH.write_text(json.dumps(metadata, indent=2), encoding="utf-8")


def install_searxng():
    try:
        yield _progress("installing", "cloning", 10, "Preparing the SearXNG repository...")
        if shutil.which("git") is None:
            raise RuntimeError("Git was not found. Install Git and ensure it is available on PATH.")
        INSTALL_DIR.mkdir(parents=True, exist_ok=True)
        process_manager.stop()
        existing_repo = REPO_DIR.exists()
        if existing_repo:
            _run(
                ["git", "-C", str(REPO_DIR), "fetch", "--depth", "1", "origin", PINNED_SEARXNG_COMMIT],
                "Could not fetch the pinned SearXNG commit",
            )
            _configure_windows_checkout(initialize=False)
            _run(
                ["git", "-C", str(REPO_DIR), "checkout", "--detach", PINNED_SEARXNG_COMMIT],
                "Could not check out the pinned SearXNG commit",
            )
        else:
            clone_command = ["git", "clone", "--no-checkout", "--filter=blob:none"]
            _run(clone_command + [REPO_URL, str(REPO_DIR)], "Could not clone SearXNG")
            _run(
                ["git", "-C", str(REPO_DIR), "fetch", "--depth", "1", "origin", PINNED_SEARXNG_COMMIT],
                "Could not fetch the pinned SearXNG commit",
            )
            if sys.platform == "win32":
                _configure_windows_checkout(initialize=True)
            else:
                _run(
                    ["git", "-C", str(REPO_DIR), "checkout", "--detach", PINNED_SEARXNG_COMMIT],
                    "Could not check out the pinned SearXNG commit",
                )
        _verify_pinned_commit()
        yield _progress("installing", "cloning", 30, "SearXNG repository verified at pinned commit.")

        yield _progress("installing", "creating_venv", 30, "Creating an isolated Python environment...")
        _run([sys.executable, "-m", "venv", str(VENV_DIR)], "Could not create the SearXNG virtual environment")
        venv_python = _get_venv_python()
        if not venv_python.is_file():
            raise RuntimeError(f"The virtual environment Python executable was not created: {venv_python}")
        yield _progress("installing", "creating_venv", 45, "Virtual environment is ready.")

        yield _progress("installing", "installing_deps", 45, "Installing SearXNG dependencies into the virtual environment...")
        _run(
            [str(venv_python), "-m", "pip", "install", "--upgrade", "pip", "setuptools", "wheel"],
            "Could not upgrade the virtual environment packaging tools",
        )
        _run(
            [
                str(venv_python),
                "-m",
                "pip",
                "install",
                "--upgrade",
                "pyyaml",
                "msgspec",
                "typing-extensions",
                "pybind11",
            ],
            "Could not install the SearXNG build dependencies",
        )
        _run(
            [
                str(venv_python),
                "-m",
                "pip",
                "install",
                "--use-pep517",
                "--no-build-isolation",
                "-e",
                str(REPO_DIR),
            ],
            "Could not install SearXNG dependencies",
            timeout=3600,
        )
        yield _progress("installing", "installing_deps", 85, "SearXNG dependencies are installed.")

        yield _progress("installing", "configuring", 85, "Writing local SearXNG configuration...")
        _write_config_and_metadata()
        yield _progress("installing", "configuring", 92, "Local SearXNG configuration is ready.")

        yield _progress("installing", "starting", 92, "Starting the local SearXNG server...")
        process_manager.start()
        yield _progress("completed", "completed", 100, "SearXNG is installed and running.")
    except Exception as error:
        message = str(error) or "SearXNG installation failed."
        yield _progress("error", "error", 100, message, message)


def uninstall_searxng():
    process_manager.stop()
    if INSTALL_DIR.exists():
        if sys.platform == "win32":
            shutil.rmtree(INSTALL_DIR, onerror=_retry_readonly_removal)
        else:
            shutil.rmtree(INSTALL_DIR)
