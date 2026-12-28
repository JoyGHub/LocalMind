from __future__ import annotations

import base64
import io
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from PIL import Image
from pypdf import PdfReader

from backend.files import storage as files_storage
from backend.llm_api import app as flask_app
from backend.pdf_gen.browser import detect_chromium_browser
from backend.pdf_gen.renderer import (
    PdfGenerationError,
    build_html_document,
    generate_pdf,
    parse_length_to_inches,
    resolve_and_embed_images,
    resolve_margins,
    resolve_page_dimensions,
    sanitize_css,
    sanitize_display_filename,
    sanitize_html_fragment,
)


def _make_tiny_png_bytes() -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (8, 8), color=(30, 120, 220)).save(buf, format="PNG")
    return buf.getvalue()


class PdfGenUnitTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self._orig_files_dir = files_storage.FILES_DIR
        files_storage.FILES_DIR = Path(self._tmp.name)

    def tearDown(self) -> None:
        files_storage.FILES_DIR = self._orig_files_dir
        self._tmp.cleanup()

    def test_length_and_page_size_parsing(self) -> None:
        self.assertAlmostEqual(parse_length_to_inches("25.4mm"), 1.0, places=3)
        self.assertAlmostEqual(parse_length_to_inches("2.54cm"), 1.0, places=3)
        self.assertAlmostEqual(parse_length_to_inches("1in"), 1.0, places=3)
        self.assertAlmostEqual(parse_length_to_inches("72pt"), 1.0, places=3)
        self.assertAlmostEqual(parse_length_to_inches("96px"), 1.0, places=3)
        self.assertEqual(resolve_page_dimensions("A4"), (8.27, 11.69))
        self.assertEqual(resolve_page_dimensions("letter"), (8.5, 11.0))
        self.assertEqual(resolve_page_dimensions({"width": "100mm", "height": "200mm"}), (3.937, 7.874))
        with self.assertRaises(PdfGenerationError):
            resolve_page_dimensions("UnknownSize")

    def test_margins_parsing(self) -> None:
        self.assertEqual(resolve_margins("0mm"), (0.0, 0.0, 0.0, 0.0))
        self.assertEqual(resolve_margins(0), (0.0, 0.0, 0.0, 0.0))
        m = resolve_margins({"top": "10mm", "right": "20mm", "bottom": "10mm", "left": "20mm"})
        self.assertAlmostEqual(m[0], 10 / 25.4, places=3)
        self.assertAlmostEqual(m[1], 20 / 25.4, places=3)

    def test_sanitization_strips_scripts_and_external_css(self) -> None:
        dirty = '<p onclick="alert(1)">Hello</p><script>evil()</script><a href="javascript:alert(1)">bad</a><iframe src="https://x"></iframe>'
        clean = sanitize_html_fragment(dirty)
        self.assertNotIn("<script", clean.lower())
        self.assertNotIn("<iframe", clean.lower())
        self.assertNotIn("onclick", clean.lower())
        self.assertNotIn("javascript:", clean.lower())
        self.assertIn("Hello", clean)

        dirty_css = '@import url("https://evil.test/a.css"); body { background: url(https://evil.test/bg.png); color: red; }'
        clean_css = sanitize_css(dirty_css)
        self.assertNotIn("@import", clean_css.lower())
        self.assertNotIn("https://evil.test", clean_css)
        self.assertIn("color: red", clean_css)

    def test_sanitize_display_filename(self) -> None:
        self.assertEqual(sanitize_display_filename(""), "document.pdf")
        self.assertEqual(sanitize_display_filename("My Report"), "My_Report.pdf")
        self.assertEqual(sanitize_display_filename("../../secret/test.pdf"), "test.pdf")

    def test_image_embedding_local_and_ssrf_block(self) -> None:
        png_bytes = _make_tiny_png_bytes()
        (files_storage.FILES_DIR / "sample_pic.png").write_bytes(png_bytes)

        html = '<img src="img_1" /><img src="http://127.0.0.1:5000/api/secrets" />'
        rewritten, warnings = resolve_and_embed_images(
            html,
            image_map={"img_1": "/api/files/sample_pic.png"},
        )
        self.assertIn("data:image/png;base64,", rewritten)
        self.assertTrue(any("127.0.0.1" in w or "not found" in w.lower() for w in warnings))

    def test_custom_browser_path_missing_reports_error(self) -> None:
        info = detect_chromium_browser(custom_path="/nonexistent/path/to/chrome.exe")
        self.assertFalse(info.available)
        self.assertEqual(info.source, "custom")
        self.assertIn("not found", (info.error or "").lower())

    def test_build_blank_html_document(self) -> None:
        doc = build_html_document(mode="blank", blank_pages=3)
        self.assertEqual(doc.count('<div class="lm-blank-page"></div>'), 3)
        self.assertIn("Content-Security-Policy", doc)

    def test_flask_status_route(self) -> None:
        client = flask_app.test_client()
        resp = client.get("/api/pdf/status", headers={"Host": "127.0.0.1:5000"})
        self.assertEqual(resp.status_code, 200)
        data = resp.get_json()
        self.assertIn("available", data)
        self.assertIn("source", data)

    def test_real_chromium_vector_pdf_generation(self) -> None:
        browser = detect_chromium_browser()
        if not browser.available:
            self.skipTest("No Chromium browser installed in test environment.")

        # 1. Empty 2-page PDF
        blank_res = generate_pdf(mode="blank", pages=2, filename="empty.pdf")
        self.assertEqual(blank_res["pageCount"], 2)
        self.assertEqual(blank_res["fileName"], "empty.pdf")
        blank_file = files_storage.FILES_DIR / blank_res["storedFileName"]
        self.assertTrue(blank_file.is_file())

        # 2. Single-word selectable text PDF
        word_res = generate_pdf(mode="html", html="<p>Hello</p>", filename="word.pdf")
        self.assertEqual(word_res["pageCount"], 1)
        word_reader = PdfReader(str(files_storage.FILES_DIR / word_res["storedFileName"]))
        extracted = (word_reader.pages[0].extract_text() or "").strip()
        self.assertIn("Hello", extracted)

        # 3. Multi-page PDF with links, table, and embedded image
        png_b64 = base64.b64encode(_make_tiny_png_bytes()).decode("ascii")
        rich_html = f"""
        <h1>Vector PDF Test</h1>
        <p>Visit <a href="https://example.com">Example Link</a> for details.</p>
        <table><tr><th>Item</th><th>Qty</th></tr><tr><td>Apples</td><td>42</td></tr></table>
        <img src="data:image/png;base64,{png_b64}" alt="swatch" />
        <div class="lm-page-break"></div>
        <p>Second page content here.</p>
        """
        rich_res = generate_pdf(
            mode="html",
            html=rich_html,
            css="body { font-family: sans-serif; } table { border-collapse: collapse; }",
            filename="rich_doc.pdf",
            page_size="Letter",
            orientation="portrait",
            margins="15mm",
        )
        self.assertEqual(rich_res["pageCount"], 2)
        reader = PdfReader(str(files_storage.FILES_DIR / rich_res["storedFileName"]))
        p1_text = reader.pages[0].extract_text() or ""
        p2_text = reader.pages[1].extract_text() or ""
        self.assertIn("Vector PDF Test", p1_text)
        self.assertIn("Apples", p1_text)
        self.assertIn("Second page content here.", p2_text)

        # Verify clickable hyperlink annotation exists on page 1
        annots = reader.pages[0].get("/Annots") or []
        uris = []
        for annot in annots:
            obj = annot.get_object()
            action = obj.get("/A")
            if action and "/URI" in action:
                uris.append(str(action["/URI"]))
        self.assertIn("https://example.com/", [u if u.endswith("/") else f"{u}/" for u in uris])


if __name__ == "__main__":
    unittest.main()
