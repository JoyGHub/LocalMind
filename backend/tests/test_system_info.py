import ctypes
import subprocess
import unittest
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

from backend.tools import system_info


class SystemInfoTests(unittest.TestCase):
  def test_run_cmd_uses_utf8_replace_encoding(self):
    fake_proc = SimpleNamespace(stdout="ok\n", stderr="")
    with patch("backend.tools.system_info.subprocess.run", return_value=fake_proc) as mock_run:
      result = system_info._run_cmd(["echo", "ok"])

    self.assertEqual(result, "ok")
    _, kwargs = mock_run.call_args
    self.assertTrue(kwargs.get("text"))
    self.assertEqual(kwargs.get("encoding"), "utf-8")
    self.assertEqual(kwargs.get("errors"), "replace")

  def test_get_uptime_seconds_sets_ulonglong_restype_on_windows(self):
    # > 24.8 days in milliseconds (exceeds signed 32-bit int max 2_147_483_647)
    large_ms = 3_000_000_000
    fake_get_tick = MagicMock(return_value=large_ms)
    fake_kernel32 = SimpleNamespace(GetTickCount64=fake_get_tick)
    fake_windll = SimpleNamespace(kernel32=fake_kernel32)

    with (
      patch.object(system_info.sys, "platform", "win32"),
      patch.object(ctypes, "windll", fake_windll, create=True),
    ):
      uptime = system_info._get_uptime_seconds()

    self.assertEqual(fake_get_tick.restype, ctypes.c_ulonglong)
    self.assertEqual(uptime, large_ms // 1000)


if __name__ == "__main__":
  unittest.main()
