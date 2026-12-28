import base64
import io
import random
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from PIL import Image

from backend import llm_api
from backend.tools import image_compression
from backend.upscaler import catalog as upscaler_catalog


def _make_noisy_image(width: int = 320, height: int = 240, mode: str = "RGB", seed: int = 42) -> Image.Image:
    rng = random.Random(seed)
    img = Image.new(mode, (width, height))
    pixels = []
    if mode == "RGBA":
        for y in range(height):
            for x in range(width):
                pixels.append((rng.randrange(256), (x * 3) % 256, (y * 5) % 256, 180 if (x + y) % 4 else 255))
    else:
        for y in range(height):
            for x in range(width):
                pixels.append((rng.randrange(256), (x * 3) % 256, (y * 5) % 256))
    img.putdata(pixels)
    return img


def _encode_data_uri(img: Image.Image, fmt: str = "PNG", exif_bytes: bytes | None = None) -> str:
    buf = io.BytesIO()
    kwargs = {"exif": exif_bytes} if exif_bytes else {}
    img.save(buf, format=fmt, **kwargs)
    mime = "image/jpeg" if fmt.upper() == "JPEG" else f"image/{fmt.lower()}"
    return f"data:{mime};base64," + base64.b64encode(buf.getvalue()).decode("ascii")


class ImageCompressionTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp_dir = Path(self._tmp.name)
        self.uploads_dir = self.tmp_dir / "uploads"
        self.gen_dir = self.tmp_dir / "generated_images"
        self.uploads_dir.mkdir(parents=True, exist_ok=True)
        self.gen_dir.mkdir(parents=True, exist_ok=True)

        self._patches = [
            patch.object(upscaler_catalog, "UPLOADS_DIR", self.uploads_dir),
            patch.object(upscaler_catalog, "GENERATED_IMAGES_DIR", self.gen_dir),
        ]
        for p in self._patches:
            p.start()

    def tearDown(self):
        for p in reversed(self._patches):
            p.stop()
        self._tmp.cleanup()

    def test_compresses_png_to_webp_with_significant_savings(self):
        data_uri = _encode_data_uri(_make_noisy_image(300, 200), "PNG")
        result = image_compression.compress_image({"image_base64": data_uri, "format": "webp", "quality": 75})

        self.assertEqual(result["status"], "success")
        self.assertEqual(result["format"], "webp")
        self.assertEqual(result["originalFormat"], "png")
        self.assertEqual(result["width"], 300)
        self.assertEqual(result["height"], 200)
        self.assertLess(result["compressedBytes"], result["originalBytes"])
        self.assertGreater(result["savedBytes"], 0)
        self.assertTrue(result["imageUrl"].startswith("/api/upscale/images/compressed_"))
        saved_file = self.gen_dir / result["fileName"]
        self.assertTrue(saved_file.is_file())
        self.assertEqual(saved_file.stat().st_size, result["compressedBytes"])

    def test_jpeg_flattens_rgba_alpha_and_respects_max_dimensions_without_upscaling(self):
        data_uri = _encode_data_uri(_make_noisy_image(400, 200, mode="RGBA"), "PNG")
        result = image_compression.compress_image(
            {
                "image_base64": data_uri,
                "format": "jpg",
                "quality": 80,
                "max_width": 200,
                "max_height": 200,
            }
        )
        self.assertEqual(result["format"], "jpeg")
        self.assertEqual(result["width"], 200)
        self.assertEqual(result["height"], 100)
        with Image.open(self.gen_dir / result["fileName"]) as out_img:
            self.assertEqual(out_img.format, "JPEG")
            self.assertEqual(out_img.mode, "RGB")

        # Must never upscale smaller images
        small_uri = _encode_data_uri(_make_noisy_image(80, 60), "PNG")
        no_upscale = image_compression.compress_image({"image_base64": small_uri, "format": "png", "max_width": 500})
        self.assertEqual(no_upscale["width"], 80)
        self.assertEqual(no_upscale["height"], 60)

    def test_target_size_kb_fits_within_budget(self):
        data_uri = _encode_data_uri(_make_noisy_image(480, 360), "PNG")
        result = image_compression.compress_image(
            {
                "image_base64": data_uri,
                "format": "webp",
                "target_size_kb": 20,
            }
        )
        self.assertTrue(result["targetMet"])
        self.assertLessEqual(result["compressedBytes"], 20 * 1024)

    def test_exif_stripping_preserves_orientation_and_optional_retention(self):
        img = _make_noisy_image(120, 80, mode="RGB")
        exif = Image.Exif()
        exif[274] = 6  # Rotate 90 CW (so transposed image becomes 80x120)
        exif[271] = "LocalMindCam"
        data_uri = _encode_data_uri(img, "JPEG", exif_bytes=exif.tobytes())

        stripped = image_compression.compress_image(
            {"image_base64": data_uri, "format": "jpeg", "strip_metadata": True}
        )
        self.assertEqual((stripped["width"], stripped["height"]), (80, 120))
        with Image.open(self.gen_dir / stripped["fileName"]) as out_img:
            self.assertEqual(len(out_img.getexif()), 0)

        kept = image_compression.compress_image(
            {"image_base64": data_uri, "format": "jpeg", "strip_metadata": False}
        )
        self.assertEqual((kept["width"], kept["height"]), (80, 120))
        with Image.open(self.gen_dir / kept["fileName"]) as out_img:
            parsed_exif = out_img.getexif()
            self.assertEqual(parsed_exif.get(271), "LocalMindCam")
            self.assertIn(parsed_exif.get(274), (None, 1))

    def test_source_image_id_and_validation_errors(self):
        src_path = self.uploads_dir / "sample.png"
        _make_noisy_image(100, 100).save(src_path, format="PNG")

        result = image_compression.compress_image({"source_image_id": "sample.png", "format": "png", "quality": 60})
        self.assertEqual(result["format"], "png")
        self.assertTrue((self.gen_dir / result["fileName"]).is_file())

        with self.assertRaises(ValueError):
            image_compression.compress_image({"source_image_id": "../secret.png"})
        with self.assertRaises(ValueError):
            image_compression.compress_image({"image_base64": _encode_data_uri(_make_noisy_image(32, 32)), "format": "gif"})
        with self.assertRaises(ValueError):
            image_compression.compress_image({"image_base64": _encode_data_uri(_make_noisy_image(32, 32)), "quality": 101})
        with self.assertRaises(ValueError):
            image_compression.compress_image({"image_base64": _encode_data_uri(_make_noisy_image(32, 32)), "target_size_kb": 1})

    def test_flask_route_origin_check_and_serving_mime(self):
        client = llm_api.app.test_client()

        forbidden = client.post(
            "/api/tools/compress_image",
            json={"image_base64": _encode_data_uri(_make_noisy_image(64, 64))},
            headers={"Origin": "https://evil.example"},
        )
        self.assertEqual(forbidden.status_code, 403)

        ok_resp = client.post(
            "/api/tools/compress_image",
            json={"image_base64": _encode_data_uri(_make_noisy_image(64, 64)), "format": "webp"},
            headers={"Origin": "http://localhost:3333"},
        )
        self.assertEqual(ok_resp.status_code, 200)
        payload = ok_resp.get_json()
        self.assertEqual(payload["format"], "webp")

        served = client.get(payload["imageUrl"], headers={"Origin": "http://localhost:3333"})
        self.assertEqual(served.status_code, 200)
        self.assertEqual(served.mimetype, "image/webp")
        served.close()


if __name__ == "__main__":
    unittest.main()
