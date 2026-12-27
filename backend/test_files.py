import io
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from backend import llm_api
from backend.files import storage


class FilesBlueprintTests(unittest.TestCase):
    def setUp(self):
        self.tmp_dir = tempfile.TemporaryDirectory()
        self.files_dir = Path(self.tmp_dir.name) / "files"
        self.dir_patcher = mock.patch.object(storage, "FILES_DIR", self.files_dir)
        self.dir_patcher.start()
        self.client = llm_api.app.test_client()

    def tearDown(self):
        self.dir_patcher.stop()
        self.tmp_dir.cleanup()

    def test_upload_serve_and_delete_text_file(self):
        upload_resp = self.client.post(
            "/api/files/upload",
            data={"file": (io.BytesIO(b"a,b\n1,2\n3,4\n"), "sales.csv")},
            content_type="multipart/form-data",
            headers={"Origin": "http://localhost:3333"},
        )
        self.assertEqual(upload_resp.status_code, 200)
        payload = upload_resp.get_json()
        self.assertEqual(payload["originalName"], "sales.csv")
        self.assertEqual(payload["extension"], "csv")
        self.assertEqual(payload["category"], "text")
        self.assertEqual(payload["lineCount"], 3)
        self.assertEqual(payload["sizeBytes"], len(b"a,b\n1,2\n3,4\n"))
        self.assertTrue(payload["fileUrl"].startswith("/api/files/"))
        self.assertTrue((self.files_dir / payload["fileName"]).is_file())
        self.assertTrue((self.files_dir / ".gitignore").is_file())

        get_resp = self.client.get(payload["fileUrl"], headers={"Origin": "http://localhost:3333"})
        self.assertEqual(get_resp.status_code, 200)
        self.assertEqual(get_resp.headers.get("X-Content-Type-Options"), "nosniff")
        self.assertIn("attachment", get_resp.headers.get("Content-Disposition", ""))
        self.assertEqual(get_resp.data, b"a,b\n1,2\n3,4\n")
        get_resp.close()

        del_resp = self.client.delete(payload["fileUrl"], headers={"Origin": "http://localhost:3333"})
        self.assertEqual(del_resp.status_code, 200)
        self.assertTrue(del_resp.get_json()["deleted"])
        self.assertFalse((self.files_dir / payload["fileName"]).exists())

    def test_rejects_unsupported_empty_oversized_and_remote_origin(self):
        unsupported = self.client.post(
            "/api/files/upload",
            data={"file": (io.BytesIO(b"\xd0\xcf\x11\xe0"), "legacy.doc")},
            content_type="multipart/form-data",
        )
        self.assertEqual(unsupported.status_code, 400)
        self.assertIn(".doc", unsupported.get_json()["error"])

        unsupported_zip = self.client.post(
            "/api/files/upload",
            data={"file": (io.BytesIO(b"PK\x03\x04"), "archive.zip")},
            content_type="multipart/form-data",
        )
        self.assertEqual(unsupported_zip.status_code, 400)
        self.assertIn(".zip", unsupported_zip.get_json()["error"])

        empty = self.client.post(
            "/api/files/upload",
            data={"file": (io.BytesIO(b""), "empty.txt")},
            content_type="multipart/form-data",
        )
        self.assertEqual(empty.status_code, 400)

        with mock.patch.object(storage, "MAX_DOCUMENT_BYTES", 8):
            oversized = self.client.post(
                "/api/files/upload",
                data={"file": (io.BytesIO(b"123456789"), "big.txt")},
                content_type="multipart/form-data",
            )
        self.assertEqual(oversized.status_code, 400)
        self.assertIn("size limit", oversized.get_json()["error"])

        remote = self.client.post(
            "/api/files/upload",
            data={"file": (io.BytesIO(b"hi"), "notes.txt")},
            content_type="multipart/form-data",
            headers={"Origin": "https://evil.example.com"},
        )
        self.assertEqual(remote.status_code, 403)

    def test_blocks_path_traversal_and_batch_deletes_safely(self):
        first = storage.save_staged_file_bytes(b"hello", "notes.txt")
        second = storage.save_staged_file_bytes(b"%PDF-1.4", "doc.pdf")

        traversal_get = self.client.get("/api/files/..%2Fllm_api.py")
        self.assertIn(traversal_get.status_code, (400, 404))

        traversal_del = self.client.delete("/api/files/..%2Fsecret.txt")
        self.assertIn(traversal_del.status_code, (400, 404))

        batch_resp = self.client.post(
            "/api/files/delete",
            json={
                "files": [
                    f"http://localhost:5000{first['fileUrl']}",
                    second["fileName"],
                    "../evil.txt",
                    "https://evil.example.com/api/files/abc.txt",
                    "missing.txt",
                ]
            },
            headers={"Origin": "http://localhost:3333"},
        )
        self.assertEqual(batch_resp.status_code, 200)
        body = batch_resp.get_json()
        self.assertEqual(body["deletedCount"], 2)
        self.assertCountEqual(body["deleted"], [first["fileName"], second["fileName"]])
        self.assertEqual(body["notFound"], ["missing.txt"])
        self.assertFalse((self.files_dir / first["fileName"]).exists())
        self.assertFalse((self.files_dir / second["fileName"]).exists())

    def test_html_upload_served_as_attachment_with_nosniff(self):
        saved = storage.save_staged_file_bytes(b"<script>alert(1)</script>", "page.html", "text/html")
        resp = self.client.get(saved["fileUrl"])
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.headers.get("X-Content-Type-Options"), "nosniff")
        self.assertIn("attachment", resp.headers.get("Content-Disposition", ""))
        resp.close()


if __name__ == "__main__":
    unittest.main()
