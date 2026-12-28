from __future__ import annotations

import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import zipfile

from PIL import Image
import trimesh

from backend.files import storage
from backend.printing import image_to_stl, mesh_utils, search
from backend.upscaler import catalog as upscaler_catalog


def _make_box_3mf_bytes(
    unit: str = "millimeter",
    build_transform: str | None = None,
    extra_entries: dict[str, bytes] | None = None,
    use_doctype: bool = False,
) -> bytes:
    box = trimesh.creation.box(extents=[10.0, 20.0, 30.0])
    verts_xml = "\n".join(
        f'<vertex x="{v[0]:.6f}" y="{v[1]:.6f}" z="{v[2]:.6f}" />'
        for v in box.vertices
    )
    tris_xml = "\n".join(
        f'<triangle v1="{int(f[0])}" v2="{int(f[1])}" v3="{int(f[2])}" />'
        for f in box.faces
    )
    doctype = '<!DOCTYPE model [<!ENTITY xxe "boom">]>\n' if use_doctype else ""
    tf_attr = f' transform="{build_transform}"' if build_transform else ""
    model_xml = (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        f"{doctype}"
        f'<model unit="{unit}" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">'
        "<resources>"
        '<object id="1" type="model"><mesh>'
        f"<vertices>{verts_xml}</vertices>"
        f"<triangles>{tris_xml}</triangles>"
        "</mesh></object>"
        "</resources>"
        f'<build><item objectid="1"{tf_attr} /></build>'
        "</model>"
    ).encode("utf-8")

    rels_xml = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Target="/3D/3dmodel.model" Id="rel0" '
        'Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel" />'
        "</Relationships>"
    ).encode("utf-8")

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("_rels/.rels", rels_xml)
        zf.writestr("3D/3dmodel.model", model_xml)
        for name, data in (extra_entries or {}).items():
            zf.writestr(name, data)
    return buf.getvalue()


class PrintingBackendTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp_dir = Path(self._tmp.name)
        self.files_dir = self.tmp_dir / "files"
        self.uploads_dir = self.tmp_dir / "uploads"
        self.files_dir.mkdir(parents=True, exist_ok=True)
        self.uploads_dir.mkdir(parents=True, exist_ok=True)

        self._orig_files_dir = storage.FILES_DIR
        storage.FILES_DIR = self.files_dir

    def tearDown(self) -> None:
        storage.FILES_DIR = self._orig_files_dir
        self._tmp.cleanup()

    def test_inspect_watertight_stl_and_build_volume(self) -> None:
        box = trimesh.creation.box(extents=[50.0, 200.0, 40.0])
        stl_bytes = box.export(file_type="stl")
        staged = storage.save_staged_file_bytes(stl_bytes, "bracket.stl", "model/stl")

        res = mesh_utils.inspect_3d_model({
            "file_ref": staged["fileName"],
            "original_name": "bracket.stl",
            "build_volume_mm": {"x": 180, "y": 180, "z": 180},
            "filament_density": 1.24,
            "filament_name": "PLA",
        })
        self.assertEqual(res["status"], "success")
        self.assertEqual(res["dimensionsMm"], {"x": 50.0, "y": 200.0, "z": 40.0})
        self.assertFalse(res["fitsBuildVolume"])
        self.assertFalse(res["fitsRotatedZ90"])
        self.assertEqual(res["exceededAxes"], ["y"])
        self.assertTrue(res["isWatertight"])
        self.assertEqual(res["openEdgeCount"], 0)
        self.assertEqual(res["nonManifoldEdgeCount"], 0)
        self.assertAlmostEqual(res["volumeCm3"], 400.0, places=1)
        self.assertAlmostEqual(res["estimatedWeightGrams"]["solid"], 496.0, places=1)

        # Fits if rotated Z90 on rectangular bed
        res_rot = mesh_utils.inspect_3d_model({
            "file_ref": staged["fileName"],
            "build_volume_mm": [150, 220, 100],
        })
        self.assertTrue(res_rot["fitsBuildVolume"])

        res_rot2 = mesh_utils.inspect_3d_model({
            "file_ref": staged["fileName"],
            "build_volume_mm": [220, 150, 100],
        })
        self.assertFalse(res_rot2["fitsBuildVolume"])
        self.assertTrue(res_rot2["fitsRotatedZ90"])

    def test_inspect_non_watertight_stl(self) -> None:
        box = trimesh.creation.box(extents=[20.0, 20.0, 20.0])
        # Remove one face to create an open boundary
        open_box = trimesh.Trimesh(vertices=box.vertices, faces=box.faces[:-1], process=False)
        staged = storage.save_staged_file_bytes(open_box.export(file_type="stl"), "open.stl", "model/stl")

        res = mesh_utils.inspect_3d_model({"file_ref": staged["fileName"]})
        self.assertFalse(res["isWatertight"])
        self.assertGreater(res["openEdgeCount"], 0)
        self.assertTrue(res["volumeEstimated"])

    def test_inspect_path_traversal_rejected(self) -> None:
        with self.assertRaises(ValueError):
            mesh_utils.inspect_3d_model({"file_ref": "../secrets.json"})

    def test_inspect_3mf_units_and_transform(self) -> None:
        # Box 10x20x30 in centimeters -> 100x200x300 mm, scaled by 0.5 on Z via transform
        data = _make_box_3mf_bytes(
            unit="centimeter",
            build_transform="1 0 0 0 1 0 0 0 0.5 10 20 30",
        )
        staged = storage.save_staged_file_bytes(data, "part.3mf", "model/3mf")
        res = mesh_utils.inspect_3d_model({"file_ref": staged["fileName"]})
        self.assertTrue(res["isWatertight"])
        self.assertAlmostEqual(res["dimensionsMm"]["x"], 100.0, places=1)
        self.assertAlmostEqual(res["dimensionsMm"]["y"], 200.0, places=1)
        self.assertAlmostEqual(res["dimensionsMm"]["z"], 150.0, places=1)

    def test_inspect_3mf_rejects_zip_slip(self) -> None:
        data = _make_box_3mf_bytes(extra_entries={"../evil.txt": b"nope"})
        staged = storage.save_staged_file_bytes(data, "slip.3mf", "model/3mf")
        with self.assertRaises(ValueError):
            mesh_utils.inspect_3d_model({"file_ref": staged["fileName"]})

    def test_inspect_3mf_rejects_doctype_entity(self) -> None:
        data = _make_box_3mf_bytes(use_doctype=True)
        staged = storage.save_staged_file_bytes(data, "xxe.3mf", "model/3mf")
        with self.assertRaises(ValueError):
            mesh_utils.inspect_3d_model({"file_ref": staged["fileName"]})

    def test_inspect_obj_mesh(self) -> None:
        box = trimesh.creation.box(extents=[12.0, 15.0, 18.0])
        obj_bytes = box.export(file_type="obj").encode("utf-8")
        staged = storage.save_staged_file_bytes(obj_bytes, "cube.obj", "model/obj")
        res = mesh_utils.inspect_3d_model({"file_ref": staged["fileName"]})
        self.assertTrue(res["isWatertight"])
        self.assertEqual(res["dimensionsMm"], {"x": 12.0, "y": 15.0, "z": 18.0})

    def test_image_to_stl_all_modes_watertight(self) -> None:
        # Build a clean high-contrast gradient + circle image
        img = Image.new("L", (64, 64), color=60)
        for y in range(16, 48):
            for x in range(16, 48):
                img.putpixel((x, y), 240)
        img_path = self.uploads_dir / "sample_source.png"
        img.save(img_path, format="PNG")

        with patch.object(upscaler_catalog, "_active_uploads_dir", return_value=self.uploads_dir), \
             patch.object(upscaler_catalog, "get_all_generated_images_dirs", return_value=[]):
            for mode, shape, expected_hole in (
                ("relief", "rect", 0.0),
                ("lithophane", "rect", 0.0),
                ("coaster", "circle", 0.0),
                ("keychain", "rounded_rect", 4.0),
            ):
                res = image_to_stl.convert_image_to_stl({
                    "source_image_id": "sample_source.png",
                    "mode": mode,
                    "shape": shape,
                    "resolution": 40,
                    "width_mm": 60.0 if mode != "keychain" else 48.0,
                    "filename": f"test_{mode}",
                })
                self.assertEqual(res["status"], "success")
                self.assertEqual(res["mode"], mode)
                self.assertTrue(res["fileUrl"].startswith("/api/files/"))
                self.assertTrue(res["originalName"].endswith(".stl"))
                if expected_hole > 0:
                    self.assertAlmostEqual(res["holeDiameterMm"], expected_hole, places=1)

                stl_path = storage.resolve_staged_file_path(res["fileName"])
                mesh = trimesh.load(str(stl_path), file_type="stl", force="mesh")
                self.assertTrue(mesh.is_watertight, f"{mode} STL was not watertight!")
                self.assertTrue(mesh.is_winding_consistent, f"{mode} STL winding was inconsistent!")
                self.assertGreater(mesh.volume, 0.0, f"{mode} STL volume was non-positive (inverted normals)!")

    def test_search_printables_normalization_and_https_filter(self) -> None:
        mock_payload = {
            "data": {
                "searchPrints2": {
                    "items": [
                        {
                            "id": "12345",
                            "name": "Desk Cable Organizer",
                            "slug": "desk-cable-organizer",
                            "downloadCount": 420,
                            "likesCount": 88,
                            "license": {"name": "CC BY 4.0"},
                            "user": {"publicUsername": "MakerJoe"},
                            "images": [{"filePath": "media/prints/12345/thumbs/cover.jpg"}],
                            "tags": [{"name": "organizer"}, {"name": "desk"}],
                        },
                        {
                            "id": "999",
                            "name": "Bad Thumb Model",
                            "slug": "bad-thumb",
                            "images": [{"filePath": "javascript:alert(1)"}],
                            "user": {"publicUsername": "Anon"},
                        },
                    ]
                }
            }
        }
        with patch.object(search, "_read_limited_json", return_value=mock_payload):
            res = search.search_3d_models({"query": "cable organizer", "sources": ["printables"], "limit": 5})

        self.assertEqual(res["status"], "success")
        self.assertEqual(res["sourcesUsed"], ["printables"])
        self.assertEqual(len(res["results"]), 2)
        first = res["results"][0]
        self.assertEqual(first["title"], "Desk Cable Organizer")
        self.assertEqual(first["author"], "MakerJoe")
        self.assertEqual(first["pageUrl"], "https://www.printables.com/model/12345-desk-cable-organizer")
        self.assertTrue(first["thumbnailUrl"].startswith("https://media.printables.com/"))
        self.assertEqual(first["license"], "CC BY 4.0")
        self.assertEqual(first["tags"], ["organizer", "desk"])
        self.assertNotIn("thumbnailUrl", res["results"][1])

    def test_search_fallback_to_web_when_printables_fails(self) -> None:
        mock_web = {
            "query": "headphone stand 3d model",
            "source": "DuckDuckGo",
            "results": [
                {
                    "title": "Minimal Headphone Stand - MakerWorld",
                    "url": "https://makerworld.com/en/models/123-headphone-stand",
                    "snippet": "Clean stand",
                    "score": 0.9,
                },
                {
                    "title": "Insecure HTTP",
                    "url": "http://printables.com/model/1",
                    "snippet": "Should be skipped",
                    "score": 0.8,
                },
            ],
        }
        with patch.object(search, "_read_limited_json", side_effect=search.AdapterError("HTTP 403")), \
             patch.object(search.web_search_module, "search_web", return_value=mock_web) as mock_search_web:
            res = search.search_3d_models({"query": "headphone stand", "sources": ["printables"], "limit": 5})

        self.assertEqual(res["sourcesUsed"], ["web"])
        self.assertEqual(len(res["results"]), 1)
        self.assertEqual(res["results"][0]["sourceDomain"], "makerworld.com")
        self.assertTrue(res.get("warnings"))
        called_cfg = mock_search_web.call_args.args[0]
        self.assertIn("makerworld.com", called_cfg["include_domains"])

    def test_search_thingiverse_adapter_with_token(self) -> None:
        mock_hits = {
            "hits": [
                {
                    "name": "Spiral Vase",
                    "public_url": "https://www.thingiverse.com/thing:777",
                    "thumbnail": "https://cdn.thingiverse.com/thumb.jpg",
                    "creator": {"name": "Alice"},
                    "license": "Creative Commons - Attribution",
                    "tags": ["vase", "spiral"],
                    "download_count": 900,
                    "like_count": 210,
                }
            ]
        }
        with patch.object(search, "get_secret", return_value="fake-token"), \
             patch.object(search, "_read_limited_json", return_value=mock_hits):
            res = search.search_3d_models({"query": "vase", "sources": ["thingiverse"], "limit": 5})

        self.assertEqual(res["sourcesUsed"], ["thingiverse"])
        self.assertEqual(len(res["results"]), 1)
        self.assertEqual(res["results"][0]["author"], "Alice")
        self.assertEqual(res["results"][0]["downloads"], 900)

    def test_thingiverse_token_verification(self) -> None:
        class _MockResp:
            def __init__(self, status_code: int) -> None:
                self.status_code = status_code

        class _MockClient:
            def __init__(self, status_code: int) -> None:
                self._status = status_code

            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

            def get(self, *args, **kwargs):
                return _MockResp(self._status)

        with patch.object(search.httpx, "Client", return_value=_MockClient(200)):
            ok_res = search.test_thingiverse_token("good-token")
        self.assertTrue(ok_res["ok"])

        with patch.object(search.httpx, "Client", return_value=_MockClient(401)):
            with self.assertRaises(search.AdapterError):
                search.test_thingiverse_token("bad-token")


if __name__ == "__main__":
    unittest.main()
