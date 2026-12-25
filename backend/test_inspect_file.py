import io
import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from PIL import Image
from pypdf import PdfWriter

from backend import llm_api
from backend.files import inspector, storage
from backend.upscaler import runner as upscaler_runner


def _make_blank_pdf_bytes(page_count: int = 2, metadata: dict | None = None, title_bookmark: str | None = None) -> bytes:
    writer = PdfWriter()
    for _ in range(page_count):
        writer.add_blank_page(width=612, height=792)
    if metadata:
        writer.add_metadata(metadata)
    if title_bookmark:
        writer.add_outline_item(title=title_bookmark, page_number=0)
    buf = io.BytesIO()
    writer.write(buf)
    return buf.getvalue()


def _make_encrypted_pdf_bytes(password: str = "secret") -> bytes:
    writer = PdfWriter()
    writer.add_blank_page(width=400, height=600)
    writer.encrypt(password)
    buf = io.BytesIO()
    writer.write(buf)
    return buf.getvalue()


def _make_png_bytes(size=(64, 48)) -> bytes:
    buf = io.BytesIO()
    Image.new("RGBA", size, (255, 0, 0, 128)).save(buf, format="PNG")
    return buf.getvalue()


def _make_jpeg_with_gps_bytes() -> bytes:
    img = Image.new("RGB", (32, 24), (10, 20, 30))
    exif = Image.Exif()
    exif[0x010F] = "TestCam"
    exif[0x0110] = "Model X"
    exif[0x8825] = {
        1: "N",
        2: (37.0, 46.0, 30.0),
        3: "W",
        4: (122.0, 25.0, 10.0),
    }
    buf = io.BytesIO()
    img.save(buf, format="JPEG", exif=exif.tobytes())
    return buf.getvalue()


class InspectFileTests(unittest.TestCase):
    def setUp(self):
        self.tmp_dir = tempfile.TemporaryDirectory()
        self.files_dir = Path(self.tmp_dir.name) / "files"
        self.dir_patcher = mock.patch.object(storage, "FILES_DIR", self.files_dir)
        self.dir_patcher.start()
        self.client = llm_api.app.test_client()

    def tearDown(self):
        self.dir_patcher.stop()
        self.tmp_dir.cleanup()

    def test_inspect_pdf_metadata_outline_scanned_and_encrypted(self):
        saved = storage.save_staged_file_bytes(
            _make_blank_pdf_bytes(
                page_count=2,
                metadata={"/Title": "Annual Report", "/Author": "Ada"},
                title_bookmark="Chapter 1",
            ),
            "annual.pdf",
        )
        res = inspector.inspect_file({"file_id": saved["fileName"], "original_name": "annual.pdf"})
        self.assertEqual(res["status"], "success")
        self.assertEqual(res["kind"], "pdf")
        self.assertEqual(res["details"]["pageCount"], 2)
        self.assertEqual(res["details"]["metadata"]["title"], "Annual Report")
        self.assertEqual(res["details"]["metadata"]["author"], "Ada")
        self.assertEqual(res["details"]["tableOfContents"][0]["title"], "Chapter 1")
        self.assertEqual(res["details"]["tableOfContents"][0]["page"], 1)
        self.assertTrue(res["details"]["likelyScanned"])

        encrypted = storage.save_staged_file_bytes(_make_encrypted_pdf_bytes("pw123"), "locked.pdf")
        enc_res = inspector.inspect_file({"file_id": encrypted["fileName"], "original_name": "locked.pdf"})
        self.assertEqual(enc_res["status"], "success")
        self.assertTrue(enc_res["details"]["encrypted"])
        self.assertTrue(enc_res["details"]["needsPassword"])

    def test_inspect_csv_and_tsv(self):
        csv_bytes = b"name,age,active\nAlice,30,true\nBob,25,false\nCara,,true\n"
        saved = storage.save_staged_file_bytes(csv_bytes, "users.csv")
        res = inspector.inspect_file({"file_id": saved["fileName"], "original_name": "users.csv"})
        self.assertEqual(res["kind"], "tabular_text")
        self.assertEqual(res["details"]["delimiter"], ",")
        self.assertEqual(res["details"]["rowCount"], 3)
        self.assertEqual(res["details"]["columnCount"], 3)
        age_col = res["details"]["columns"][1]
        self.assertEqual(age_col["name"], "age")
        self.assertEqual(age_col["inferredType"], "integer")
        self.assertEqual(age_col["nullCount"], 1)
        self.assertEqual(age_col["min"], 25)
        self.assertEqual(age_col["max"], 30)

        tsv_saved = storage.save_staged_file_bytes(b"k\tv\nx\t1.5\ny\t2.5\n", "pairs.tsv")
        tsv_res = inspector.inspect_file({"file_id": tsv_saved["fileName"]})
        self.assertEqual(tsv_res["details"]["delimiter"], "\t")
        self.assertEqual(tsv_res["details"]["columns"][1]["inferredType"], "float")

    def test_inspect_json_and_yaml_and_invalid_json(self):
        arr_saved = storage.save_staged_file_bytes(
            json.dumps([{"id": 1, "name": "a"}, {"id": 2, "name": "b", "extra": True}]).encode("utf-8"),
            "items.json",
        )
        res = inspector.inspect_file({"file_id": arr_saved["fileName"]})
        self.assertEqual(res["kind"], "json")
        self.assertEqual(res["details"]["itemCount"], 2)
        schema_keys = [entry["key"] for entry in res["details"]["objectSchema"]]
        self.assertEqual(schema_keys, ["id", "name", "extra"])

        bad_saved = storage.save_staged_file_bytes(b'{"a": }', "broken.json")
        bad_res = inspector.inspect_file({"file_id": bad_saved["fileName"]})
        self.assertFalse(bad_res["details"]["valid"])
        self.assertIsNotNone(bad_res["details"]["errorLine"])

        yaml_saved = storage.save_staged_file_bytes(b"app:\n  name: localmind\n  port: 5000\n", "config.yaml")
        yaml_res = inspector.inspect_file({"file_id": yaml_saved["fileName"]})
        self.assertEqual(yaml_res["kind"], "yaml")
        self.assertEqual(yaml_res["details"]["keys"][0]["key"], "app")

    def test_inspect_xml_svg_entity_guard_and_html(self):
        svg_saved = storage.save_staged_file_bytes(
            b'<svg xmlns="http://www.w3.org/2000/svg" width="100" height="50" viewBox="0 0 100 50"><rect/></svg>',
            "icon.svg",
        )
        svg_res = inspector.inspect_file({"file_id": svg_saved["fileName"]})
        self.assertEqual(svg_res["kind"], "xml")
        self.assertEqual(svg_res["details"]["rootTag"], "svg")
        self.assertEqual(svg_res["details"]["viewBox"], "0 0 100 50")

        xxe_saved = storage.save_staged_file_bytes(
            b'<!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><foo>&xxe;</foo>',
            "evil.xml",
        )
        xxe_res = inspector.inspect_file({"file_id": xxe_saved["fileName"]})
        self.assertTrue(xxe_res["details"]["parseSkipped"])

        html_saved = storage.save_staged_file_bytes(
            b"<html><head><title>Doc</title></head><body><h1>Intro</h1><table><tr><td>1</td></tr></table><a href='https://example.com'>x</a></body></html>",
            "page.html",
        )
        html_res = inspector.inspect_file({"file_id": html_saved["fileName"]})
        self.assertEqual(html_res["kind"], "html")
        self.assertEqual(html_res["details"]["title"], "Doc")
        self.assertEqual(html_res["details"]["tableCount"], 1)
        self.assertEqual(html_res["details"]["linkCount"], 1)

    def test_inspect_markdown_env_ini_log_and_code(self):
        md_saved = storage.save_staged_file_bytes(
            b"# Title\n```python\n# not a heading\nx = 1\n```\n## Details\n",
            "notes.md",
        )
        md_res = inspector.inspect_file({"file_id": md_saved["fileName"]})
        self.assertEqual([h["title"] for h in md_res["details"]["headings"]], ["Title", "Details"])
        self.assertEqual(md_res["details"]["codeBlocks"], {"python": 1})

        env_saved = storage.save_staged_file_bytes(
            b"API_KEY=super-secret-value\nexport PORT=8080\n",
            "app.env",
        )
        env_res = inspector.inspect_file({"file_id": env_saved["fileName"]})
        self.assertEqual(env_res["kind"], "env")
        self.assertEqual(env_res["details"]["variableNames"], ["API_KEY", "PORT"])
        self.assertNotIn("super-secret-value", json.dumps(env_res))

        ini_saved = storage.save_staged_file_bytes(
            b"[auth]\ntoken=top-secret-token\n[server]\nport=5000\n",
            "settings.ini",
        )
        ini_res = inspector.inspect_file({"file_id": ini_saved["fileName"]})
        self.assertEqual(ini_res["kind"], "ini")
        self.assertEqual(ini_res["details"]["sections"], [{"name": "auth", "keyCount": 1}, {"name": "server", "keyCount": 1}])
        self.assertNotIn("top-secret-token", json.dumps(ini_res))

        log_saved = storage.save_staged_file_bytes(
            b"2026-12-25 10:00:00 INFO boot\n2026-12-25 10:05:12 ERROR boom\n2026-12-25 10:06:00 WARN slow\n",
            "server.log",
        )
        log_res = inspector.inspect_file({"file_id": log_saved["fileName"]})
        self.assertEqual(log_res["kind"], "log")
        self.assertEqual(log_res["details"]["severityCounts"]["ERROR"], 1)
        self.assertEqual(log_res["details"]["severityCounts"]["WARNING"], 1)
        self.assertEqual(log_res["details"]["firstTimestamp"], "2026-12-25 10:00:00")
        self.assertEqual(log_res["details"]["lastTimestamp"], "2026-12-25 10:06:00")

        py_saved = storage.save_staged_file_bytes(
            b"class Worker:\n    pass\n\nasync def run_job():\n    return 1\n",
            "worker.py",
        )
        py_res = inspector.inspect_file({"file_id": py_saved["fileName"]})
        self.assertEqual(py_res["kind"], "code")
        self.assertEqual(
            py_res["details"]["symbols"],
            [{"kind": "class", "name": "Worker", "line": 1}, {"kind": "function", "name": "run_job", "line": 4}],
        )

    def test_inspect_image_and_exif_gps_and_route_guards(self):
        img_path = Path(self.tmp_dir.name) / "photo.png"
        img_path.write_bytes(_make_png_bytes())

        with mock.patch.object(upscaler_runner, "_resolve_source_image_path", return_value=img_path):
            png_res = inspector.inspect_file({"source_image_id": "photo.png", "original_name": "shot.png"})
        self.assertEqual(png_res["kind"], "image")
        self.assertEqual(png_res["details"]["width"], 64)
        self.assertEqual(png_res["details"]["height"], 48)
        self.assertTrue(png_res["details"]["hasAlpha"])

        import base64
        jpeg_b64 = base64.b64encode(_make_jpeg_with_gps_bytes()).decode("ascii")
        jpeg_res = inspector.inspect_file({"image_base64": f"data:image/jpeg;base64,{jpeg_b64}", "original_name": "gps.jpg"})
        self.assertEqual(jpeg_res["details"]["exif"]["Make"], "TestCam")
        self.assertAlmostEqual(jpeg_res["details"]["gps"]["latitude"], 37.775, places=3)
        self.assertAlmostEqual(jpeg_res["details"]["gps"]["longitude"], -122.4194, places=3)

        saved = storage.save_staged_file_bytes(b"hello world\n", "hello.txt")
        ok = self.client.post(
            "/api/tools/inspect_file",
            json={"file_id": saved["fileName"], "original_name": "hello.txt"},
            headers={"Origin": "http://localhost:3333"},
        )
        self.assertEqual(ok.status_code, 200)
        self.assertEqual(ok.get_json()["kind"], "text")

        remote = self.client.post(
            "/api/tools/inspect_file",
            json={"file_id": saved["fileName"]},
            headers={"Origin": "https://evil.example.com"},
        )
        self.assertEqual(remote.status_code, 403)

        missing = self.client.post(
            "/api/tools/inspect_file",
            json={"file_id": "00000000000000000000000000000000.txt"},
        )
        self.assertEqual(missing.status_code, 404)

        traversal = self.client.post(
            "/api/tools/inspect_file",
            json={"file_id": "../llm_api.py"},
        )
        self.assertEqual(traversal.status_code, 400)


if __name__ == "__main__":
    unittest.main()
