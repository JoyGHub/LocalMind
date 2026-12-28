import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import backend.core.routes as core_routes
import backend.llm_api as llm_api
import backend.ollama.routes as ollama_routes


class OpenExplorerSecurityTests(unittest.TestCase):
    def setUp(self):
        self.client = llm_api.app.test_client()
        self.temp_dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp_dir.cleanup)
        self.allowed_root = Path(self.temp_dir.name).resolve()
        self.valid_file = self.allowed_root / "sample.gguf"
        self.valid_file.write_bytes(b"model-data")

    def test_rejects_cross_origin_requests(self):
        resp = self.client.post(
            "/api/open-explorer",
            json={"path": str(self.valid_file)},
            headers={"Origin": "https://evil.example"},
        )
        self.assertEqual(resp.status_code, 403)

    def test_rejects_unc_and_device_paths(self):
        bad_paths = [
            r"\\attacker.example\share\payload.exe",
            "//attacker.example/share/payload.exe",
            r"\\?\C:\Windows\System32\cmd.exe",
            r"\\.\pipe\something",
        ]
        with patch.object(core_routes, "_get_allowed_explorer_roots", return_value=[self.allowed_root]), patch.object(
            core_routes.subprocess, "Popen"
        ) as popen:
            for path in bad_paths:
                with self.subTest(path=path):
                    resp = self.client.post("/api/open-explorer", json={"path": path})
                    self.assertEqual(resp.status_code, 400)
                    self.assertEqual(resp.get_json()["error"], core_routes._EXPLORER_GENERIC_ERROR)
            popen.assert_not_called()

    def test_rejects_paths_outside_allowlisted_roots_with_uniform_error(self):
        outside_dir = tempfile.TemporaryDirectory()
        self.addCleanup(outside_dir.cleanup)
        outside_file = Path(outside_dir.name) / "secret.txt"
        outside_file.write_text("secret", encoding="utf-8")

        with patch.object(core_routes, "_get_allowed_explorer_roots", return_value=[self.allowed_root]), patch.object(
            core_routes.subprocess, "Popen"
        ) as popen:
            existing_outside = self.client.post("/api/open-explorer", json={"path": str(outside_file)})
            missing_inside = self.client.post(
                "/api/open-explorer", json={"path": str(self.allowed_root / "does-not-exist.bin")}
            )

            self.assertEqual(existing_outside.status_code, 400)
            self.assertEqual(missing_inside.status_code, 400)
            # Uniform error prevents file-existence oracle
            self.assertEqual(existing_outside.get_json()["error"], missing_inside.get_json()["error"])
            popen.assert_not_called()

    def test_rejects_injection_characters_and_malformed_bodies(self):
        bad_paths = [
            f'{self.valid_file}" & calc.exe',
            f"{self.valid_file}\ncalc.exe",
            f"{self.valid_file}\x00.txt",
            f"{self.valid_file};id",
            f"{self.valid_file}|whoami",
        ]
        with patch.object(core_routes, "_get_allowed_explorer_roots", return_value=[self.allowed_root]), patch.object(
            core_routes.subprocess, "Popen"
        ) as popen:
            for path in bad_paths:
                resp = self.client.post("/api/open-explorer", json={"path": path})
                self.assertEqual(resp.status_code, 400)

            bad_json = self.client.post("/api/open-explorer", data="not-json", content_type="application/json")
            self.assertEqual(bad_json.status_code, 400)

            list_json = self.client.post("/api/open-explorer", json=["not", "a", "dict"])
            self.assertEqual(list_json.status_code, 400)
            popen.assert_not_called()

    def test_allows_valid_allowlisted_file_using_argv_list_without_shell(self):
        with patch.object(core_routes, "_get_allowed_explorer_roots", return_value=[self.allowed_root]), patch.object(
            core_routes.subprocess, "Popen"
        ) as popen:
            resp = self.client.post("/api/open-explorer", json={"path": str(self.valid_file)})
            self.assertEqual(resp.status_code, 200)
            self.assertEqual(resp.get_json(), {"status": "success"})
            popen.assert_called_once()
            argv = popen.call_args.args[0]
            self.assertIsInstance(argv, list)
            self.assertEqual(popen.call_args.kwargs.get("shell"), False)

    def test_models_reveal_resolves_server_side_and_blocks_outside_ollama_root(self):
        ollama_root = self.allowed_root / "ollama_models"
        blobs_dir = ollama_root / "blobs"
        blobs_dir.mkdir(parents=True)
        blob_file = blobs_dir / "sha256-abcdef"
        blob_file.write_bytes(b"weights")

        outside_dir = tempfile.TemporaryDirectory()
        self.addCleanup(outside_dir.cleanup)
        evil_target = Path(outside_dir.name) / "calc.exe"
        evil_target.write_bytes(b"mz")

        with patch.object(ollama_routes, "_get_ollama_models_roots", return_value=[ollama_root]), patch.object(
            core_routes.subprocess, "Popen"
        ) as popen:
            with patch.object(
                ollama_routes.ollama,
                "show",
                return_value=SimpleNamespace(model_dump=lambda: {"modelfile": f"FROM {evil_target}\n"}),
            ):
                blocked = self.client.post("/api/models/reveal", json={"model": "evil:latest"})
                self.assertEqual(blocked.status_code, 400)
                popen.assert_not_called()

            with patch.object(
                ollama_routes.ollama,
                "show",
                return_value=SimpleNamespace(model_dump=lambda: {"modelfile": f"FROM {blob_file}\n"}),
            ):
                allowed = self.client.post("/api/models/reveal", json={"model": "llama3:latest"})
                self.assertEqual(allowed.status_code, 200)
                popen.assert_called_once()
                self.assertIsInstance(popen.call_args.args[0], list)
                self.assertEqual(popen.call_args.kwargs.get("shell"), False)


if __name__ == "__main__":
    unittest.main()
