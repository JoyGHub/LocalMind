import hashlib
import io
import stat
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

import backend.core.archive_utils as archive_utils
import backend.image_gen.installer as image_gen_installer
import backend.upscaler.installer as upscaler_installer
import backend.upscaler.runner as upscaler_runner


class _FakeHttpResponse:
    def __init__(self, data: bytes, url: str = "https://github.com/test/asset.zip"):
        self._buf = io.BytesIO(data)
        self.headers = {"Content-Length": str(len(data))}
        self._url = url

    def read(self, size: int = -1) -> bytes:
        return self._buf.read(size)

    def geturl(self) -> str:
        return self._url

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, tb):
        return False


class ArchiveUtilsSecurityTests(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp_dir.cleanup)
        self.root = Path(self.temp_dir.name)

    def test_safe_extract_zip_allows_clean_archive(self):
        zip_path = self.root / "clean.zip"
        dest = self.root / "out"
        with zipfile.ZipFile(zip_path, "w") as zf:
            zf.writestr("bin/tool.txt", "hello world")

        archive_utils.safe_extract_zip(zip_path, dest)
        self.assertEqual((dest / "bin" / "tool.txt").read_text(encoding="utf-8"), "hello world")

    def test_safe_extract_zip_rejects_zip_slip_and_drive_prefix(self):
        for bad_name in ("../escape.txt", "/etc/passwd", "C:/Windows/evil.dll", "a/../../escape.txt"):
            with self.subTest(bad_name=bad_name):
                zip_path = self.root / "bad.zip"
                dest = self.root / "out_slip"
                with zipfile.ZipFile(zip_path, "w") as zf:
                    zf.writestr(bad_name, "evil")
                with self.assertRaises(RuntimeError):
                    archive_utils.safe_extract_zip(zip_path, dest)

    def test_safe_extract_zip_rejects_symlinks(self):
        zip_path = self.root / "symlink.zip"
        dest = self.root / "out_symlink"
        with zipfile.ZipFile(zip_path, "w") as zf:
            info = zipfile.ZipInfo("link_out")
            info.create_system = 3  # Unix
            info.external_attr = (stat.S_IFLNK | 0o777) << 16
            zf.writestr(info, "/etc/passwd")

        with self.assertRaisesRegex(RuntimeError, "symbolic link"):
            archive_utils.safe_extract_zip(zip_path, dest)

    def test_safe_extract_zip_rejects_entry_count_and_zip_bomb(self):
        # Excessive entries
        many_zip = self.root / "many.zip"
        with zipfile.ZipFile(many_zip, "w") as zf:
            for idx in range(6):
                zf.writestr(f"f{idx}.txt", "a")
        with self.assertRaisesRegex(RuntimeError, "too many entries"):
            archive_utils.safe_extract_zip(many_zip, self.root / "out_many", max_entries=5)

        # Uncompressed size limit
        big_zip = self.root / "big.zip"
        with zipfile.ZipFile(big_zip, "w", compression=zipfile.ZIP_DEFLATED) as zf:
            zf.writestr("big.bin", b"A" * 4096)
        with self.assertRaisesRegex(RuntimeError, "uncompressed"):
            archive_utils.safe_extract_zip(big_zip, self.root / "out_big", max_uncompressed_bytes=1024)

        # High compression ratio bomb (>1MB zeros compresses ~1000:1)
        bomb_zip = self.root / "bomb.zip"
        with zipfile.ZipFile(bomb_zip, "w", compression=zipfile.ZIP_DEFLATED) as zf:
            zf.writestr("zeros.bin", b"\x00" * (2 * 1024 * 1024))
        with self.assertRaisesRegex(RuntimeError, "ratio"):
            archive_utils.safe_extract_zip(bomb_zip, self.root / "out_bomb", max_compression_ratio=50.0)

    def test_download_url_and_asset_filename_validation(self):
        self.assertEqual(
            archive_utils.validate_download_url("https://github.com/org/repo/releases/download/v1/a.zip"),
            "https://github.com/org/repo/releases/download/v1/a.zip",
        )
        for bad_url in (
            "http://github.com/org/repo/a.zip",
            "file:///etc/passwd",
            "https://evil.example/a.zip",
            "https://user:pass@github.com/a.zip",
        ):
            with self.subTest(bad_url=bad_url):
                with self.assertRaises(ValueError):
                    archive_utils.validate_download_url(bad_url)

        for bad_name in ("../evil.zip", "sub/evil.zip", r"sub\evil.zip", "a b.zip", ".."):
            with self.subTest(bad_name=bad_name):
                with self.assertRaises(ValueError):
                    archive_utils.validate_asset_filename(bad_name)

    def test_sha256_mismatch_aborts_deletes_part_and_preserves_install_dir(self):
        install_dir = self.root / "existing_install"
        install_dir.mkdir()
        sentinel = install_dir / "keep_me.txt"
        sentinel.write_text("existing-good-binary", encoding="utf-8")
        temp_dir = self.root / "tmp"

        asset_name = "upscayl-bin-20251207-174704-windows.zip"
        tampered_bytes = b"tampered-zip-payload"
        release = {
            "tag_name": "20251207-174704",
            "assets": [
                {
                    "name": asset_name,
                    "size": len(tampered_bytes),
                    "browser_download_url": f"https://github.com/upscayl/upscayl-ncnn/releases/download/20251207-174704/{asset_name}",
                }
            ],
        }

        with patch.object(upscaler_installer, "_active_install_dir", return_value=install_dir), patch.object(
            upscaler_installer, "_active_temp_dir", return_value=temp_dir
        ), patch.object(upscaler_installer, "detect_platform", return_value="windows"), patch.object(
            upscaler_installer, "fetch_latest_release", return_value=release
        ), patch.object(
            archive_utils, "open_safe_url", return_value=_FakeHttpResponse(tampered_bytes)
        ):
            with self.assertRaisesRegex(RuntimeError, "SHA-256 verification failed"):
                upscaler_installer.install()

        # Existing install_dir must remain completely untouched, and .part file must be deleted
        self.assertTrue(sentinel.is_file())
        self.assertEqual(sentinel.read_text(encoding="utf-8"), "existing-good-binary")
        self.assertFalse((temp_dir / f"{asset_name}.part").exists())

    def test_image_gen_download_asset_rejects_bad_url_and_bad_filename(self):
        release = {
            "assets": [
                {
                    "name": "sd-master-0a45f1e-bin-win-vulkan-x64.zip",
                    "size": 10,
                    "browser_download_url": "http://evil.example/payload.zip",
                }
            ]
        }
        with self.assertRaises(ValueError):
            image_gen_installer.download_asset(
                "sd-master-0a45f1e-bin-win-vulkan-x64.zip", release, lambda _s: None, 0, 50
            )
        with self.assertRaises(ValueError):
            image_gen_installer.download_asset("../escape.zip", release, lambda _s: None, 0, 50)

    def test_download_verified_file_succeeds_with_matching_sha256(self):
        payload = b"verified-binary-content"
        digest = hashlib.sha256(payload).hexdigest()
        target = self.root / "ok.bin"
        with patch.object(archive_utils, "open_safe_url", return_value=_FakeHttpResponse(payload)):
            out = archive_utils.download_verified_file(
                "https://github.com/org/repo/releases/download/v1/ok.bin",
                target,
                expected_sha256=digest,
                require_sha256=True,
            )
        self.assertEqual(out, target)
        self.assertEqual(target.read_bytes(), payload)

    def test_upscaler_runner_disables_silent_auto_install_by_default(self):
        with patch.object(upscaler_runner.installer, "find_binary", return_value=None), patch.object(
            upscaler_runner.installer, "ensure_installed"
        ) as ensure_installed:
            with self.assertRaisesRegex(RuntimeError, "not installed"):
                upscaler_runner.run_upscale({"image_base64": "AAAA"})
            ensure_installed.assert_not_called()


if __name__ == "__main__":
    unittest.main()
