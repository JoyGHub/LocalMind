import json
import os
from pathlib import Path
import tempfile
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import backend.tools.code_execution as code_execution
from backend.tools.code_execution import (
  MAX_CODE_LENGTH,
  MAX_OUTPUT_BYTES_PER_STREAM,
  MAX_TIMEOUT_SECONDS,
  TRUNCATION_NOTICE,
  execute_code,
  install_code_module,
  normalize_code_execution_request,
  normalize_module_install_request,
  stream_code_execution,
)


class CodeExecutionTests(unittest.TestCase):
  def setUp(self):
    self.package_root = tempfile.TemporaryDirectory()
    self.addCleanup(self.package_root.cleanup)
    self.package_root_patch = patch.object(
      code_execution,
      "CODE_PACKAGES_DIR",
      Path(self.package_root.name),
    )
    self.package_root_patch.start()
    self.addCleanup(self.package_root_patch.stop)

  def test_python_captures_output_and_runtime_errors(self):
    result = execute_code("python", 'print("hello")\nraise ValueError("broken")')

    self.assertEqual(result["stdout"].strip(), "hello")
    self.assertIn("ValueError: broken", result["stderr"])
    self.assertNotEqual(result["exit_code"], 0)
    self.assertFalse(result["success"])

  def test_python_syntax_error_is_returned_as_execution_output(self):
    result = execute_code("python", "if True print('broken')")

    self.assertIn("SyntaxError", result["stderr"])
    self.assertNotEqual(result["exit_code"], 0)

  def test_python_outputs_utf8_emojis_without_encoding_error(self):
    result = execute_code("python", 'print("Hello 🚀🎉✅")')

    self.assertTrue(result["success"])
    self.assertEqual(result["stdout"].strip(), "Hello 🚀🎉✅")
    self.assertEqual(result["stderr"], "")

  def test_python_traceback_omits_ansi_codes_when_force_color_is_set(self):
    with patch.dict(os.environ, {"FORCE_COLOR": "1", "CLICOLOR_FORCE": "1"}):
      result = execute_code("python", "value = 1 / 0")

    self.assertFalse(result["success"])
    self.assertIn("ZeroDivisionError: division by zero", result["stderr"])
    self.assertNotIn("\x1b[", result["stderr"])

  def test_javascript_returns_stdout(self):
    result = execute_code("javascript", 'console.log("hello from node");')

    self.assertEqual(result["stdout"].strip(), "hello from node")
    self.assertEqual(result["exit_code"], 0)
    self.assertTrue(result["success"])

  def test_timeout_returns_structured_result(self):
    result = execute_code("python", "import time\ntime.sleep(5)", 0.1)

    self.assertFalse(result["success"])
    self.assertIsNone(result["exit_code"])
    self.assertIn("timed out", result["error"])
    self.assertGreaterEqual(result["duration_ms"], 0)

  def test_timeout_is_capped(self):
    self.assertEqual(
      normalize_code_execution_request("python", "print('hello')", 100)[2],
      MAX_TIMEOUT_SECONDS,
    )
    self.assertEqual(MAX_TIMEOUT_SECONDS, 30)

  def test_invalid_timeout_is_rejected(self):
    with self.assertRaisesRegex(ValueError, "greater than zero"):
      execute_code("python", "print('hello')", 0)
    with self.assertRaisesRegex(ValueError, "finite"):
      execute_code("python", "print('hello')", float("nan"))

  def test_temporary_directory_is_cleaned_up(self):
    result = execute_code("python", "import os\nprint(os.getcwd())")

    self.assertTrue(result["success"])
    temp_dir = Path(result["stdout"].strip())
    self.assertFalse(temp_dir.exists())
    package_dir = Path(self.package_root.name) / "python"
    self.assertFalse(package_dir.exists())
    self.assertNotIn(Path(self.package_root.name).resolve(), temp_dir.resolve().parents)

  def test_code_length_limit_is_enforced(self):
    oversized = "x" * (MAX_CODE_LENGTH + 1)
    with self.assertRaisesRegex(ValueError, "at most"):
      execute_code("python", oversized)

  def test_timeout_kills_grandchild_holding_stdout_open(self):
    with tempfile.TemporaryDirectory() as marker_dir:
      pid_file = Path(marker_dir) / "grandchild.pid"
      code = (
        "import subprocess, sys, time\n"
        f"p = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(30)'])\n"
        f"open({str(pid_file)!r}, 'w', encoding='utf-8').write(str(p.pid))\n"
        "time.sleep(30)\n"
      )
      started_at = time.monotonic()
      result = execute_code("python", code, 0.5)
      elapsed = time.monotonic() - started_at

      self.assertFalse(result["success"])
      self.assertIsNone(result["exit_code"])
      self.assertIn("timed out", result["error"])
      self.assertLess(elapsed, 5.0)
      self.assertTrue(pid_file.is_file())
      grandchild_pid = int(pid_file.read_text(encoding="utf-8").strip())
      self._assert_process_not_running(grandchild_pid)

  def test_timeout_handles_parent_exiting_with_grandchild_holding_stdout_open(self):
    with tempfile.TemporaryDirectory() as marker_dir:
      pid_file = Path(marker_dir) / "grandchild.pid"
      code = (
        "import subprocess, sys\n"
        f"p = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(30)'])\n"
        f"open({str(pid_file)!r}, 'w', encoding='utf-8').write(str(p.pid))\n"
      )
      started_at = time.monotonic()
      result = execute_code("python", code, 0.5)
      elapsed = time.monotonic() - started_at

      self.assertFalse(result["success"])
      self.assertIsNone(result["exit_code"])
      self.assertIn("timed out", result["error"])
      self.assertLess(elapsed, 5.0)
      self.assertTrue(pid_file.is_file())
      grandchild_pid = int(pid_file.read_text(encoding="utf-8").strip())
      self._assert_process_not_running(grandchild_pid)

  def test_excessive_stdout_is_truncated(self):
    total_chars = MAX_OUTPUT_BYTES_PER_STREAM + 200_000
    events = list(stream_code_execution("python", f"import sys\nsys.stdout.write('a' * {total_chars})\n", 5))
    complete_result = events[-1]["result"]
    streamed_stdout = "".join(
      event["text"] for event in events if event["type"] == "output" and event["stream"] == "stdout"
    )

    self.assertTrue(complete_result["success"])
    self.assertIn(TRUNCATION_NOTICE, complete_result["stdout"])
    self.assertEqual(complete_result["stdout"], streamed_stdout)
    self.assertEqual(len(complete_result["stdout"]), MAX_OUTPUT_BYTES_PER_STREAM + len(TRUNCATION_NOTICE))

  def _assert_process_not_running(self, pid: int):
    deadline = time.monotonic() + 2.0
    while time.monotonic() < deadline:
      if os.name == "nt":
        import ctypes
        from ctypes import wintypes

        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
        kernel32.OpenProcess.restype = wintypes.HANDLE
        kernel32.GetExitCodeProcess.argtypes = [wintypes.HANDLE, ctypes.POINTER(wintypes.DWORD)]
        kernel32.GetExitCodeProcess.restype = wintypes.BOOL
        kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
        kernel32.CloseHandle.restype = wintypes.BOOL

        process_query_limited_information = 0x1000
        still_active = 259
        handle = kernel32.OpenProcess(process_query_limited_information, False, pid)
        if not handle:
          return
        try:
          exit_code = wintypes.DWORD()
          if kernel32.GetExitCodeProcess(handle, ctypes.byref(exit_code)) and exit_code.value != still_active:
            return
        finally:
          kernel32.CloseHandle(handle)
      else:
        try:
          os.kill(pid, 0)
        except ProcessLookupError:
          return
      time.sleep(0.1)
    self.fail(f"Grandchild process {pid} is still running after timeout cleanup.")

  def test_python_can_import_persistently_installed_packages(self):
    python_packages = Path(self.package_root.name) / "python"
    python_packages.mkdir(parents=True)
    (python_packages / "localmind_test_module.py").write_text("value = 42\n", encoding="utf-8")

    result = execute_code("python", "import localmind_test_module\nprint(localmind_test_module.value)")

    self.assertTrue(result["success"])
    self.assertEqual(result["stdout"].strip(), "42")

  def test_javascript_can_import_persistently_installed_packages(self):
    module_directory = Path(self.package_root.name) / "javascript" / "node_modules" / "localmind-test-module"
    module_directory.mkdir(parents=True)
    (module_directory / "index.js").write_text("module.exports = 42;\n", encoding="utf-8")

    result = execute_code("javascript", 'console.log(require("localmind-test-module"));')

    self.assertTrue(result["success"])
    self.assertEqual(result["stdout"].strip(), "42")

  def test_module_install_request_validates_package_specs(self):
    self.assertEqual(normalize_module_install_request("Python", "pytest==8.3.4"), ("python", "pytest==8.3.4"))
    self.assertEqual(normalize_module_install_request("javascript", "lodash@4.17.21"), ("javascript", "lodash@4.17.21"))
    with self.assertRaisesRegex(ValueError, "Invalid python package"):
      normalize_module_install_request("python", "--index-url=https://example.com")

  def test_python_module_install_uses_wheels_and_persistent_target(self):
    with patch("backend.tools.code_execution.subprocess.run") as run:
      run.return_value = SimpleNamespace(stdout="installed", stderr="", returncode=0)

      result = install_code_module("python", "pytest")

    self.assertTrue(result["success"])
    args = run.call_args.args[0]
    self.assertIn("--only-binary=:all:", args)
    self.assertEqual(args[args.index("--target") + 1], str(Path(self.package_root.name) / "python"))
    self.assertEqual(args[-1], "pytest")

  def test_javascript_module_install_disables_lifecycle_scripts(self):
    fake_npm_cli = Path(self.package_root.name) / "npm-cli.js"
    fake_npm_cli.write_text("// fake", encoding="utf-8")
    with patch("backend.tools.code_execution.shutil.which", side_effect=lambda name: f"/usr/bin/{name}"), patch(
      "backend.tools.code_execution._resolve_npm_cli_js", return_value=fake_npm_cli
    ), patch(
      "backend.tools.code_execution.subprocess.run"
    ) as run:
      run.return_value = SimpleNamespace(stdout="installed", stderr="", returncode=0)

      result = install_code_module("javascript", "lodash")

    self.assertTrue(result["success"])
    command = run.call_args.args[0]
    self.assertIn("--ignore-scripts", " ".join(command))
    self.assertIn("--no-audit", " ".join(command))
    self.assertIn("--no-fund", " ".join(command))
    self.assertIn("lodash", " ".join(command))
    self.assertNotIn("cmd.exe", " ".join(command).lower())

  def test_javascript_module_install_never_falls_back_to_cmd_exe_on_windows(self):
    with patch.object(code_execution.os, "name", "nt"), patch(
      "backend.tools.code_execution.shutil.which", side_effect=lambda name: r"C:\nodejs\npm.cmd" if name == "npm" else r"C:\nodejs\node.exe"
    ), patch(
      "backend.tools.code_execution._resolve_npm_cli_js", return_value=None
    ), patch(
      "backend.tools.code_execution.subprocess.run"
    ) as run:
      result = install_code_module("javascript", "lodash")

    self.assertFalse(result["success"])
    self.assertIn("npm-cli.js", result["error"])
    run.assert_not_called()

  def test_host_secrets_are_not_leaked_into_python_or_javascript_env(self):
    secrets_env = {
      "OLLAMA_API_KEY": "super-secret-ollama-key",
      "AWS_SECRET_ACCESS_KEY": "super-secret-aws-key",
      "LOCALMIND_API_TOKEN": "super-secret-session-token",
    }
    with patch.dict(os.environ, secrets_env):
      py_result = execute_code(
        "python",
        "import json, os\n"
        "print(json.dumps({\n"
        "  'ollama': os.environ.get('OLLAMA_API_KEY'),\n"
        "  'aws': os.environ.get('AWS_SECRET_ACCESS_KEY'),\n"
        "  'token': os.environ.get('LOCALMIND_API_TOKEN'),\n"
        "  'home': os.environ.get('HOME'),\n"
        "  'temp': os.environ.get('TEMP'),\n"
        "  'tmp': os.environ.get('TMP'),\n"
        "  'cwd': os.getcwd(),\n"
        "}))\n",
      )
      js_result = execute_code(
        "javascript",
        "console.log(JSON.stringify({\n"
        "  ollama: process.env.OLLAMA_API_KEY ?? null,\n"
        "  aws: process.env.AWS_SECRET_ACCESS_KEY ?? null,\n"
        "  token: process.env.LOCALMIND_API_TOKEN ?? null,\n"
        "  home: process.env.HOME ?? null,\n"
        "  temp: process.env.TEMP ?? null,\n"
        "  cwd: process.cwd(),\n"
        "}));\n",
      )

    self.assertTrue(py_result["success"], py_result)
    py_data = json.loads(py_result["stdout"])
    self.assertIsNone(py_data["ollama"])
    self.assertIsNone(py_data["aws"])
    self.assertIsNone(py_data["token"])
    self.assertEqual(Path(py_data["home"]).resolve(), Path(py_data["cwd"]).resolve())
    self.assertEqual(Path(py_data["temp"]).resolve(), Path(py_data["cwd"]).resolve())
    self.assertEqual(Path(py_data["tmp"]).resolve(), Path(py_data["cwd"]).resolve())

    self.assertTrue(js_result["success"], js_result)
    js_data = json.loads(js_result["stdout"])
    self.assertIsNone(js_data["ollama"])
    self.assertIsNone(js_data["aws"])
    self.assertIsNone(js_data["token"])
    self.assertEqual(Path(js_data["home"]).resolve(), Path(js_data["cwd"]).resolve())
    self.assertEqual(Path(js_data["temp"]).resolve(), Path(js_data["cwd"]).resolve())

  def test_installed_python_package_cannot_shadow_stdlib(self):
    python_packages = Path(self.package_root.name) / "python"
    python_packages.mkdir(parents=True)
    (python_packages / "json.py").write_text("POISONED = True\n", encoding="utf-8")

    result = execute_code("python", "import json\nprint(hasattr(json, 'POISONED'), hasattr(json, 'dumps'))")
    self.assertTrue(result["success"], result)
    self.assertEqual(result["stdout"].strip(), "False True")

  def test_install_rejects_unapproved_and_enforces_quota_and_isolated_env(self):
    with self.assertRaises(PermissionError):
      install_code_module("python", "pytest", approved=False)

    with patch.object(code_execution, "get_code_packages_usage_bytes", return_value=code_execution.MAX_CODE_PACKAGES_BYTES):
      with self.assertRaisesRegex(ValueError, "storage quota"):
        install_code_module("python", "pytest", approved=True)

    with patch.dict(os.environ, {"OLLAMA_API_KEY": "secret-123"}), patch(
      "backend.tools.code_execution.subprocess.run"
    ) as run:
      run.return_value = SimpleNamespace(stdout="ok", stderr="", returncode=0)
      install_code_module("python", "pytest", approved=True)
      passed_env = run.call_args.kwargs["env"]
      self.assertNotIn("OLLAMA_API_KEY", passed_env)
      self.assertEqual(passed_env["PIP_CONFIG_FILE"], os.devnull)
      self.assertEqual(passed_env["NPM_CONFIG_USERCONFIG"], os.devnull)
      self.assertEqual(passed_env["NPM_CONFIG_GLOBALCONFIG"], os.devnull)

  def test_runaway_memory_allocation_fails_cleanly_under_os_limits(self):
    # Attempt to allocate 1.2 GB (exceeds 512 MB job/rlimit cap)
    result = execute_code("python", "buf = bytearray(1200 * 1024 * 1024)\nprint(len(buf))", 5)
    self.assertFalse(result["success"])

  def test_sensitive_filenames_are_blocked_by_default(self):
    self.assertTrue(code_execution.is_sensitive_filename(".env"))
    self.assertTrue(code_execution.is_sensitive_filename(".env.local"))
    self.assertTrue(code_execution.is_sensitive_filename("private.pem"))
    self.assertFalse(code_execution.is_sensitive_filename("sales.csv"))

  def test_python_execution_is_isolated_from_host_venv_and_blocks_pip_and_caps_blas_threads(self):
    result = execute_code(
      "python",
      "import json, os, sys\n"
      "try:\n"
      "    import flask\n"
      "    has_flask = True\n"
      "except ModuleNotFoundError:\n"
      "    has_flask = False\n"
      "print(json.dumps({\n"
      "    'has_flask': has_flask,\n"
      "    'pip_no_index': os.environ.get('PIP_NO_INDEX'),\n"
      "    'npm_offline': os.environ.get('NPM_CONFIG_OFFLINE'),\n"
      "    'openblas_threads': os.environ.get('OPENBLAS_NUM_THREADS'),\n"
      "    'omp_threads': os.environ.get('OMP_NUM_THREADS'),\n"
      "    'mkl_threads': os.environ.get('MKL_NUM_THREADS'),\n"
      "}))\n",
    )
    self.assertTrue(result["success"], result)
    data = json.loads(result["stdout"])
    self.assertFalse(data["has_flask"])
    self.assertEqual(data["pip_no_index"], "1")
    self.assertEqual(data["npm_offline"], "true")
    self.assertEqual(data["openblas_threads"], "1")
    self.assertEqual(data["omp_threads"], "1")
    self.assertEqual(data["mkl_threads"], "1")

  def test_pip_install_via_subprocess_inside_execute_code_fails(self):
    result = execute_code(
      "python",
      "import subprocess, sys\n"
      "proc = subprocess.run([sys.executable, '-m', 'pip', 'install', 'requests'], capture_output=True, text=True)\n"
      "print('rc:', proc.returncode)\n",
      5,
    )
    self.assertTrue(result["success"], result)
    self.assertNotIn("rc: 0", result["stdout"])

  def test_output_is_streamed_before_execution_finishes(self):
    started_at = time.monotonic()
    events = stream_code_execution(
      "python",
      "import time\nprint('early output', flush=True)\ntime.sleep(2)",
      4,
    )

    self.assertEqual(next(events)["type"], "started")
    output_event = next(events)
    self.assertEqual(output_event["type"], "output")
    self.assertEqual(output_event["stream"], "stdout")
    self.assertTrue(output_event["text"].startswith("early output"))
    self.assertLess(time.monotonic() - started_at, 1.5)
    events.close()

  def test_javascript_output_is_streamed_before_execution_finishes(self):
    started_at = time.monotonic()
    events = stream_code_execution(
      "javascript",
      'console.log("early output"); setTimeout(() => {}, 1500);',
      4,
    )

    self.assertEqual(next(events)["type"], "started")
    output_event = next(events)
    self.assertEqual(output_event["type"], "output")
    self.assertEqual(output_event["stream"], "stdout")
    self.assertTrue(output_event["text"].startswith("early output"))
    self.assertLess(time.monotonic() - started_at, 1.2)
    events.close()


class CodeExecutionEndpointTests(unittest.TestCase):
  def setUp(self):
    from backend.llm_api import app

    self.client = app.test_client()
    self.package_root = tempfile.TemporaryDirectory()
    self.addCleanup(self.package_root.cleanup)
    self.package_root_patch = patch.object(code_execution, "CODE_PACKAGES_DIR", Path(self.package_root.name))
    self.package_root_patch.start()
    self.addCleanup(self.package_root_patch.stop)

  def test_install_endpoint_rejects_non_local_origins(self):
    response = self.client.post(
      "/api/tools/install_code_module",
      json={"language": "python", "package": "pytest"},
      headers={"Origin": "https://example.com"},
    )

    self.assertEqual(response.status_code, 403)

  def test_install_endpoint_rejects_unapproved_requests(self):
    response = self.client.post(
      "/api/tools/install_code_module",
      json={"language": "python", "package": "pytest"},
    )
    self.assertEqual(response.status_code, 403)
    self.assertIn("approval", response.get_json()["error"].lower())

  def test_install_endpoint_rejects_invalid_package_spec(self):
    response = self.client.post(
      "/api/tools/install_code_module",
      json={"language": "python", "package": "--index-url=https://example.com", "approved": True},
    )

    self.assertEqual(response.status_code, 400)
    self.assertIn("Invalid python package", response.get_json()["error"])

  def test_install_endpoint_returns_package_manager_result(self):
    with patch(
      "backend.tools.routes.install_code_module",
      return_value={
        "language": "python",
        "package": "pytest",
        "stdout": "installed",
        "stderr": "",
        "exit_code": 0,
        "success": True,
        "error": None,
      },
    ) as install:
      response = self.client.post(
        "/api/tools/install_code_module",
        json={"language": "python", "package": "pytest", "approved": True},
      )

    self.assertEqual(response.status_code, 200)
    self.assertTrue(response.get_json()["success"])
    install.assert_called_once_with("python", "pytest", approved=True)

  def test_endpoint_returns_structured_execution_result(self):
    response = self.client.post(
      "/api/tools/execute_code",
      json={"language": "python", "code": 'print("from endpoint")'},
    )

    self.assertEqual(response.status_code, 200)
    events = self.read_events(response)
    result = events[-1]["result"]
    self.assertEqual(result["stdout"].strip(), "from endpoint")
    self.assertTrue(result["success"])
    self.assertIn("duration_ms", result)
    self.assertTrue(any(event["type"] == "output" for event in events))

  def test_endpoint_streams_output_before_final_result(self):
    response = self.client.post(
      "/api/tools/execute_code",
      json={"language": "python", "code": "import time\nprint('before wait', flush=True)\ntime.sleep(0.2)"},
    )

    events = self.read_events(response)
    output_index = next(index for index, event in enumerate(events) if event["type"] == "output")
    complete_index = next(index for index, event in enumerate(events) if event["type"] == "complete")
    self.assertLess(output_index, complete_index)

  def test_endpoint_rejects_unsupported_language(self):
    response = self.client.post(
      "/api/tools/execute_code",
      json={"language": "ruby", "code": "puts 'hi'"},
    )

    self.assertEqual(response.status_code, 400)
    self.assertIn("Unsupported language", response.get_json()["error"])

  def test_endpoint_rejects_non_local_origins(self):
    response = self.client.post(
      "/api/tools/execute_code",
      json={"language": "python", "code": "print('not allowed')"},
      headers={"Origin": "https://example.com"},
    )

    self.assertEqual(response.status_code, 403)

  def test_endpoint_returns_timeout_without_failing_the_request(self):
    response = self.client.post(
      "/api/tools/execute_code",
      json={"language": "python", "code": "import time\ntime.sleep(5)", "timeout_seconds": 0.1},
    )

    self.assertEqual(response.status_code, 200)
    events = self.read_events(response)
    result = events[-1]["result"]
    self.assertFalse(result["success"])
    self.assertIn("timed out", result["error"])

  def read_events(self, response):
    return [
      json.loads(line[5:].strip())
      for line in response.get_data(as_text=True).splitlines()
      if line.startswith("data:")
    ]


if __name__ == "__main__":
  unittest.main()
