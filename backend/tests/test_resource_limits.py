import io
import sqlite3
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from backend import llm_api, tts_api
from backend.files import readers, storage, tabular
from backend.image_gen import generator
from backend.speech.stt import routes as stt_routes
from backend.upscaler import runner as upscaler_runner


class ResourceLimitsTests(unittest.TestCase):
  def test_transcribe_rejects_oversized_upload_and_disallowed_suffix(self):
    client = TestClient(tts_api.app, base_url="http://localhost:8000")

    bad_ext = client.post(
      "/api/transcribe",
      files={"file": ("payload.exe", b"MZ\x90\x00", "application/octet-stream")},
    )
    self.assertEqual(bad_ext.status_code, 400)
    self.assertIn("Unsupported audio file extension", bad_ext.json()["detail"])

    with patch.object(stt_routes, "MAX_AUDIO_UPLOAD_BYTES", 1024):
      too_large = client.post(
        "/api/transcribe",
        files={"file": ("clip.wav", b"0" * 2048, "audio/wav")},
      )
    self.assertEqual(too_large.status_code, 413)

  def test_upscaler_upload_caps_multipart_and_dimension_limits(self):
    client = llm_api.app.test_client()
    with patch.object(upscaler_runner, "MAX_INPUT_IMAGE_BYTES", 512):
      resp = client.post(
        "/api/upscale/upload",
        data={"file": (io.BytesIO(b"A" * 1024), "big.png")},
        content_type="multipart/form-data",
      )
    self.assertEqual(resp.status_code, 413)

    # Input dimension cap (> 25 MP)
    with self.assertRaises(ValueError):
      upscaler_runner.validate_input_image_dimensions(6000, 6000)

    # Output dimension cap (> 144 MP or > 16384 per side)
    with self.assertRaises(ValueError):
      upscaler_runner.validate_output_image_dimensions(16385, 1000)
    with self.assertRaises(ValueError):
      upscaler_runner.validate_output_image_dimensions(13000, 13000)

  def test_image_gen_parameter_bounds_and_type_validation(self):
    fake_model = {
      "id": "sd-turbo",
      "name": "SD Turbo",
      "supportsImg2Img": True,
      "supportsRefEdit": False,
      "defaultSteps": 4,
      "defaultCfg": 1.0,
      "defaultResolution": "512x512",
      "files": [],
    }
    with tempfile.TemporaryDirectory() as tmp:
      for bad_payload in [
        {"prompt": "test", "width": 100000},
        {"prompt": "test", "height": 32},
        {"prompt": "test", "width": 4096, "height": 4096},  # 16,777,216 is exact max -> try 4097
        {"prompt": "test", "width": True},
        {"prompt": "test", "steps": 9999},
        {"prompt": "test", "steps": "abc"},
        {"prompt": "test", "steps": True},
        {"prompt": "test", "cfg_scale": float("nan")},
        {"prompt": "test", "cfg_scale": float("inf")},
        {"prompt": "test", "cfg_scale": 99.0},
        {"prompt": "test", "seed": False},
      ]:
        if bad_payload.get("width") == 4096 and bad_payload.get("height") == 4096:
          bad_payload = {"prompt": "test", "width": 4097, "height": 512}
        with self.subTest(bad_payload=bad_payload):
          with patch("backend.image_gen.generator._installed_catalog_model", return_value=fake_model), \
               patch("backend.image_gen.generator._find_binary", return_value=Path(tmp) / "sd-cli"):
            with self.assertRaises(ValueError):
              generator.generate_image(bad_payload)

  def test_tabular_sql_timeouts_interrupt_runaway_duckdb_and_sqlite_queries(self):
    with tempfile.TemporaryDirectory() as tmp:
      staged_dir = Path(tmp) / "files"
      with patch.object(storage, "FILES_DIR", staged_dir), \
           patch.object(tabular, "SQL_QUERY_TIMEOUT_SECONDS", 0.2):
        # 1. DuckDB runaway recursive CTE
        csv_saved = storage.save_staged_file_bytes(b"id\n1\n2\n", "nums.csv")
        runaway_duckdb_sql = (
          "WITH RECURSIVE t(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM t WHERE n < 100000000) "
          "SELECT COUNT(*) FROM t"
        )
        with self.assertRaisesRegex(ValueError, "timed out"):
          tabular.query_tabular_data({
            "file_id": csv_saved["fileName"],
            "mode": "sql",
            "sql": runaway_duckdb_sql,
          })

        # 2. SQLite runaway recursive CTE
        db_buf_path = Path(tmp) / "sample.sqlite"
        con = sqlite3.connect(str(db_buf_path))
        con.execute("CREATE TABLE items (id INTEGER)")
        con.execute("INSERT INTO items VALUES (1)")
        con.commit()
        con.close()
        db_saved = storage.save_staged_file_bytes(db_buf_path.read_bytes(), "sample.sqlite")
        runaway_sqlite_sql = (
          "WITH RECURSIVE t(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM t WHERE n < 100000000) "
          "SELECT SUM(n) FROM t"
        )
        with self.assertRaisesRegex(ValueError, "timed out"):
          tabular.query_tabular_data({
            "file_id": db_saved["fileName"],
            "mode": "sql",
            "sql": runaway_sqlite_sql,
          })

  def test_office_zip_xml_prevalidation_rejects_doctype_entity_and_zip_bomb(self):
    with tempfile.TemporaryDirectory() as tmp:
      # 1. XML with DOCTYPE/ENTITY
      xxe_docx = Path(tmp) / "evil.docx"
      with zipfile.ZipFile(xxe_docx, "w") as zf:
        zf.writestr(
          "word/document.xml",
          '<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY lol "lol">]><root>&lol;</root>',
        )
      with self.assertRaisesRegex(ValueError, "DOCTYPE/ENTITY"):
        readers.validate_office_zip_xml(xxe_docx)

      # 2. Highly compressible zip bomb ratio
      bomb_xlsx = Path(tmp) / "bomb.xlsx"
      with zipfile.ZipFile(bomb_xlsx, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("xl/sheet1.xml", ("A" * (5 * 1024 * 1024)).encode("utf-8"))
      with self.assertRaisesRegex(ValueError, "compression ratio"):
        readers.validate_office_zip_xml(bomb_xlsx)


if __name__ == "__main__":
  unittest.main()
