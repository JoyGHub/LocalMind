import json
import os
from pathlib import Path
import tempfile
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import backend.code_execution as code_execution
from backend.code_execution import (
  MAX_TIMEOUT_SECONDS,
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
    result = execute_code("python", "print('done')")

    self.assertTrue(result["success"])
    self.assertEqual(os.listdir(Path(self.package_root.name) / "python"), [])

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
    with patch("backend.code_execution.subprocess.run") as run:
      run.return_value = SimpleNamespace(stdout="installed", stderr="", returncode=0)

      result = install_code_module("python", "pytest")

    self.assertTrue(result["success"])
    args = run.call_args.args[0]
    self.assertIn("--only-binary=:all:", args)
    self.assertEqual(args[args.index("--target") + 1], str(Path(self.package_root.name) / "python"))
    self.assertEqual(args[-1], "pytest")

  def test_javascript_module_install_disables_lifecycle_scripts(self):
    with patch("backend.code_execution.shutil.which", return_value="npm"), patch(
      "backend.code_execution.subprocess.run"
    ) as run:
      run.return_value = SimpleNamespace(stdout="installed", stderr="", returncode=0)

      result = install_code_module("javascript", "lodash")

    self.assertTrue(result["success"])
    command = run.call_args.args[0]
    self.assertIn("--ignore-scripts", " ".join(command))
    self.assertIn("lodash", " ".join(command))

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

  def test_install_endpoint_rejects_invalid_package_spec(self):
    response = self.client.post(
      "/api/tools/install_code_module",
      json={"language": "python", "package": "--index-url=https://example.com"},
    )

    self.assertEqual(response.status_code, 400)
    self.assertIn("Invalid python package", response.get_json()["error"])

  def test_install_endpoint_returns_package_manager_result(self):
    with patch(
      "backend.llm_api.install_code_module",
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
        json={"language": "python", "package": "pytest"},
      )

    self.assertEqual(response.status_code, 200)
    self.assertTrue(response.get_json()["success"])
    install.assert_called_once_with("python", "pytest")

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
