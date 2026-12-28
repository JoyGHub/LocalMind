import base64
import io
import unittest
from types import SimpleNamespace
from unittest.mock import patch

from PIL import Image, ImageDraw

from backend import llm_api
from backend.tools import ocr, routes as tools_routes


def _make_image_data_uri(bg_color=(255, 165, 0), text_color=(255, 255, 255), text="") -> str:
    img = Image.new("RGB", (320, 100), bg_color)
    if text:
        draw = ImageDraw.Draw(img)
        draw.text((20, 35), text, fill=text_color)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode("ascii")


class OcrModuleTests(unittest.TestCase):
    def test_normalize_ocr_language(self):
        self.assertEqual(ocr.normalize_ocr_language(None), "multi")
        self.assertEqual(ocr.normalize_ocr_language(""), "multi")
        self.assertEqual(ocr.normalize_ocr_language("eng"), "multi")
        self.assertEqual(ocr.normalize_ocr_language("ENG+fra"), "multi")
        self.assertEqual(ocr.normalize_ocr_language("spa"), "multi")
        self.assertEqual(ocr.normalize_ocr_language("rus"), "cyrillic")
        self.assertEqual(ocr.normalize_ocr_language("kor"), "korean")
        self.assertEqual(ocr.normalize_ocr_language("ara"), "arabic")
        self.assertEqual(ocr.normalize_ocr_language("hin"), "devanagari")

        with self.assertRaises(ValueError):
            ocr.normalize_ocr_language("bad;lang")
        with self.assertRaises(ValueError):
            ocr.normalize_ocr_language("zzz")

    def test_extract_image_text_with_mock_engine(self):
        data_uri = _make_image_data_uri()
        fake_engine = lambda _arr: SimpleNamespace(
            txts=("saw a reel", "are we good"),
            scores=(0.984, 0.974),
        )
        with patch.object(ocr, "_get_engine", return_value=fake_engine):
            result = ocr.extract_image_text({"image_base64": data_uri, "language": "eng"})

        self.assertEqual(result["status"], "success")
        self.assertEqual(result["engine"], "rapidocr")
        self.assertEqual(result["language"], "multi")
        self.assertEqual(result["text"], "saw a reel\nare we good")
        self.assertEqual(result["wordCount"], 6)
        self.assertEqual(result["confidence"], 98)
        self.assertEqual(
            result["lines"],
            [
                {"text": "saw a reel", "confidence": 98},
                {"text": "are we good", "confidence": 97},
            ],
        )

    def test_extract_image_text_rejects_missing_or_bad_input(self):
        with self.assertRaises(ValueError):
            ocr.extract_image_text({})
        with self.assertRaises(ValueError):
            ocr.extract_image_text({"image_base64": "data:image/png;base64,bm90LWFuLWltYWdl"})

    def test_extract_image_text_route_origin_and_validation(self):
        client = llm_api.app.test_client()

        forbidden = client.post(
            "/api/tools/extract_image_text",
            json={"image_base64": _make_image_data_uri()},
            headers={"Origin": "https://evil.example"},
        )
        self.assertEqual(forbidden.status_code, 403)

        bad_body = client.post("/api/tools/extract_image_text", data="not json", content_type="text/plain")
        self.assertEqual(bad_body.status_code, 400)

        with patch.object(tools_routes, "extract_image_text", return_value={"status": "success", "text": "ok"}):
            ok_resp = client.post(
                "/api/tools/extract_image_text",
                json={"image_base64": _make_image_data_uri()},
                headers={"Origin": "http://localhost:3333"},
            )
        self.assertEqual(ok_resp.status_code, 200)
        self.assertEqual(ok_resp.get_json(), {"status": "success", "text": "ok"})


if __name__ == "__main__":
    unittest.main()
