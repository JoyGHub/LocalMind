import json
import stat
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from backend.searxng import installer, process_manager


class SearxngInstallerTests(unittest.TestCase):
    def test_windows_uninstall_removes_readonly_git_files(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            install_dir = Path(temp_dir) / "searxng"
            pack_file = install_dir / "repo" / ".git" / "objects" / "pack" / "pack-test.idx"
            pack_file.parent.mkdir(parents=True)
            pack_file.write_bytes(b"pack index")
            pack_file.chmod(stat.S_IREAD)

            with (
                patch.object(installer, "INSTALL_DIR", install_dir),
                patch.object(installer.process_manager, "stop"),
                patch.object(installer.sys, "platform", "win32"),
            ):
                installer.uninstall_searxng()

            self.assertFalse(install_dir.exists())

    def test_windows_webapp_command_shims_pwd_import(self):
        python_executable = Path("python.exe")
        with patch.object(process_manager.sys, "platform", "win32"):
            command = process_manager._webapp_command(python_executable)

        self.assertEqual(command[:2], ["python.exe", "-c"])
        self.assertIn("sys.modules['pwd']", command[2])
        self.assertIn("runpy.run_path('searx/webapp.py'", command[2])

    def test_config_preserves_existing_secret_and_writes_install_metadata(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            settings_path = root / "settings.yml"
            repo_dir = root / "repo"
            venv_dir = root / ".venv"
            meta_path = root / "install_meta.json"
            settings_path.write_text('server:\n  secret_key: "keep-this-key"\n', encoding="utf-8")
            with (
                patch.object(installer, "INSTALL_DIR", root),
                patch.object(installer, "REPO_DIR", repo_dir),
                patch.object(installer, "VENV_DIR", venv_dir),
                patch.object(installer, "SETTINGS_PATH", settings_path),
                patch.object(installer, "META_PATH", meta_path),
                patch(
                    "backend.searxng.installer.subprocess.run",
                    return_value=subprocess.CompletedProcess([], 0, stdout="abc1234\n", stderr=""),
                ),
            ):
                installer._write_config_and_metadata()

            settings = settings_path.read_text(encoding="utf-8")
            self.assertIn('secret_key: "keep-this-key"', settings)
            self.assertIn("limiter: false", settings)
            self.assertIn("    - json", settings)
            metadata = json.loads(meta_path.read_text(encoding="utf-8"))
            self.assertEqual(metadata["commit"], "abc1234")
            self.assertEqual(metadata["port"], 8888)
            self.assertEqual(metadata["repoPath"], str(repo_dir))

    def test_install_runs_stages_and_starts_server_after_setup(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            repo_dir = root / "repo"
            venv_dir = root / ".venv"
            settings_path = root / "settings.yml"
            meta_path = root / "install_meta.json"
            venv_python = venv_dir / "Scripts" / "python.exe"
            commands = []

            def fake_run(command, message, timeout=1800):
                commands.append(command)
                if command[:2] == ["git", "clone"]:
                    repo_dir.mkdir(parents=True)
                elif command[1:3] == ["-m", "venv"]:
                    venv_python.parent.mkdir(parents=True)
                    venv_python.touch()
                elif "rev-parse" in command:
                    return subprocess.CompletedProcess(command, 0, stdout=f"{installer.PINNED_SEARXNG_COMMIT}\n", stderr="")
                return subprocess.CompletedProcess(command, 0, stdout="", stderr="")

            with (
                patch.object(installer, "INSTALL_DIR", root),
                patch.object(installer, "REPO_DIR", repo_dir),
                patch.object(installer, "VENV_DIR", venv_dir),
                patch.object(installer, "SETTINGS_PATH", settings_path),
                patch.object(installer, "META_PATH", meta_path),
                patch.object(installer, "_get_venv_python", return_value=venv_python),
                patch.object(installer.shutil, "which", return_value="git"),
                patch.object(installer.sys, "platform", "win32"),
                patch.object(installer, "_run", side_effect=fake_run),
                patch.object(installer.process_manager, "stop") as stop_server,
                patch.object(installer.process_manager, "start") as start_server,
                patch(
                    "backend.searxng.installer.subprocess.run",
                    return_value=subprocess.CompletedProcess([], 0, stdout="abc1234\n", stderr=""),
                ),
            ):
                events = list(installer.install_searxng())

            self.assertEqual(events[-1]["status"], "completed")
            self.assertEqual(events[-1]["percent"], 100)
            self.assertEqual(
                [event["stage"] for event in events if event["percent"] in {10, 30, 45, 85, 92, 100}],
                ["cloning", "cloning", "creating_venv", "creating_venv", "installing_deps", "installing_deps", "configuring", "configuring", "starting", "completed"],
            )
            self.assertIn("--no-checkout", commands[0])
            # core.protectNTFS=false must never be passed
            for cmd in commands:
                self.assertNotIn("core.protectNTFS=false", cmd)
            self.assertIn(
                [
                    "git",
                    "-C",
                    str(repo_dir),
                    "sparse-checkout",
                    "set",
                    "--no-cone",
                    "/*",
                    "/*/**",
                    "!**/*:*",
                ],
                commands,
            )
            self.assertIn(
                [
                    "git",
                    "-C",
                    str(repo_dir),
                    "checkout",
                    "--detach",
                    installer.PINNED_SEARXNG_COMMIT,
                ],
                commands,
            )
            self.assertIn(
                [
                    "git",
                    "-C",
                    str(repo_dir),
                    "rev-parse",
                    "HEAD",
                ],
                commands,
            )
            self.assertIn(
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
                commands,
            )
            stop_server.assert_called_once()
            start_server.assert_called_once()


if __name__ == "__main__":
    unittest.main()
