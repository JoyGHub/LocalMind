from __future__ import annotations

import io
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import MagicMock, patch
import zipfile

from flask import Flask
import trimesh

from backend.files import storage
from backend.printing import routes as printing_routes
from backend.printing import slicers
from backend.printing.slicers import estimator, launcher, orca_family, profiles, prusa, registry, threemf
from backend.printing.slicers.base import HeadlessDisplayUnavailableError, SlicerInfo


def _make_3mf_bytes(
    extents: tuple[float, float, float] = (10.0, 20.0, 30.0),
    extra_entries: dict[str, bytes] | None = None,
) -> bytes:
    box = trimesh.creation.box(extents=list(extents))
    verts_xml = "\n".join(
        f'<vertex x="{v[0]:.6f}" y="{v[1]:.6f}" z="{v[2]:.6f}" />'
        for v in box.vertices
    )
    tris_xml = "\n".join(
        f'<triangle v1="{int(f[0])}" v2="{int(f[1])}" v3="{int(f[2])}" />'
        for f in box.faces
    )
    model_xml = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">'
        '<resources><object id="1" type="model"><mesh>'
        f"<vertices>{verts_xml}</vertices><triangles>{tris_xml}</triangles>"
        '</mesh></object></resources>'
        '<build><item objectid="1" /></build>'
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


class PrintingSlicersTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp_dir = Path(self._tmp.name)
        self.files_dir = self.tmp_dir / "files"
        self.files_dir.mkdir(parents=True, exist_ok=True)
        self._orig_files_dir = storage.FILES_DIR
        storage.FILES_DIR = self.files_dir

    def tearDown(self) -> None:
        storage.FILES_DIR = self._orig_files_dir
        self._tmp.cleanup()

    def test_custom_slicer_path_allowlist_and_security(self) -> None:
        # Allowed filenames with version/arch suffixes
        for name in (
            "orca-slicer",
            "OrcaSlicer.exe",
            "OrcaSlicer_Linux_V2.5.5.AppImage",
            "bambu-studio.exe",
            "Bambu_Studio_win-v01.10.exe",
            "prusa-slicer-console.exe",
            "PrusaSlicer-2.9.0+linux-x64.AppImage",
            "CrealityPrint_v5.1.exe",
            "UltiMaker-Cura-5.8.0-linux-X64.AppImage",
        ):
            self.assertTrue(registry.is_allowed_slicer_filename(name), f"Expected allowed: {name}")
            fake_exe = self.tmp_dir / name
            fake_exe.write_bytes(b"mock")
            resolved, bundle = registry.validate_custom_slicer_path(str(fake_exe))
            self.assertEqual(Path(resolved).name, name)
            self.assertIsNone(bundle)

        # macOS .app bundle resolution
        app_bundle = self.tmp_dir / "OrcaSlicer.app"
        macos_bin = app_bundle / "Contents" / "MacOS" / "OrcaSlicer"
        macos_bin.parent.mkdir(parents=True, exist_ok=True)
        macos_bin.write_bytes(b"mock")
        resolved, bundle = registry.validate_custom_slicer_path(str(app_bundle))
        self.assertEqual(Path(resolved), macos_bin.resolve())
        self.assertEqual(Path(bundle), app_bundle.resolve())

        # Disallowed names and dangerous inputs
        for bad_name in (
            "cmd.exe",
            "powershell.exe",
            "pwsh.exe",
            "bash",
            "sh",
            "python3",
            "orca-slicer.sh",
            "orca-slicer.bat",
            "orca-slicer.py",
            "evil.exe",
        ):
            self.assertFalse(registry.is_allowed_slicer_filename(bad_name), f"Expected rejected: {bad_name}")
            bad_file = self.tmp_dir / bad_name
            bad_file.write_bytes(b"nope")
            with self.assertRaises(ValueError):
                registry.validate_custom_slicer_path(str(bad_file))

        # UNC / device / metacharacters / control chars
        for raw in (
            r"\\server\share\OrcaSlicer.exe",
            "//server/share/orca-slicer",
            r"C:\Program Files\OrcaSlicer\orca-slicer.exe;whoami",
            "orca-slicer.exe\nwhoami",
            str(self.tmp_dir / "missing-orca-slicer.exe"),
        ):
            with self.assertRaises(ValueError):
                registry.validate_custom_slicer_path(raw)

        # Flatpak app ID allowlist
        self.assertEqual(registry.validate_flatpak_app_id("com.orcaslicer.OrcaSlicer"), "com.orcaslicer.OrcaSlicer")
        with self.assertRaises(ValueError):
            registry.validate_flatpak_app_id("org.evil.Shell")

    def test_custom_slicer_path_symlink_spoof_rejected(self) -> None:
        real_shell = self.tmp_dir / "bash"
        real_shell.write_bytes(b"#!/bin/sh\n")
        spoof_link = self.tmp_dir / "orca-slicer"
        try:
            spoof_link.symlink_to(real_shell)
        except OSError:
            self.skipTest("Symlink creation requires elevated privileges on this Windows host.")
        with self.assertRaises(ValueError):
            registry.validate_custom_slicer_path(str(spoof_link))

    def test_orca_json_profile_indexer_inherits_cycles_and_cache(self) -> None:
        sys_root = self.tmp_dir / "system"
        user_root = self.tmp_dir / "user"
        cache_path = self.tmp_dir / "slicer_profiles_cache.json"

        # Vendor index + base template (instantiation: false) + child + cycle + OrcaFilamentLibrary
        (sys_root / "BBL" / "machine_model").mkdir(parents=True)
        (sys_root / "BBL" / "machine").mkdir(parents=True)
        (sys_root / "BBL" / "process").mkdir(parents=True)
        (sys_root / "OrcaFilamentLibrary" / "filament").mkdir(parents=True)
        (user_root / "default" / "process").mkdir(parents=True)

        (sys_root / "BBL.json").write_text(json.dumps({"name": "Bambu Lab"}), encoding="utf-8")
        (sys_root / "BBL" / "machine_model" / "Bambu Lab A1.json").write_text(json.dumps({
            "type": "machine_model",
            "name": "Bambu Lab A1",
            "nozzle_diameter": "0.2;0.4",
            "printable_area": ["0x0", "256x0", "256x256", "0x256"],
            "printable_height": "256",
        }), encoding="utf-8")
        (sys_root / "BBL" / "machine" / "fdm_base.json").write_text(json.dumps({
            "type": "machine",
            "name": "fdm_base",
            "instantiation": "false",
            "printable_area": ["0x0", "256x0", "256x256", "0x256"],
            "printable_height": "256",
        }), encoding="utf-8")
        (sys_root / "BBL" / "machine" / "A1_0.4.json").write_text(json.dumps({
            "type": "machine",
            "name": "Bambu Lab A1 0.4 nozzle",
            "inherits": "fdm_base",
            "instantiation": "true",
            "printer_model": "Bambu Lab A1",
            "nozzle_diameter": ["0.4"],
        }), encoding="utf-8")
        (sys_root / "BBL" / "process" / "cyc_a.json").write_text(json.dumps({
            "type": "process",
            "name": "cyc_a",
            "inherits": "cyc_b",
            "instantiation": "false",
        }), encoding="utf-8")
        (sys_root / "BBL" / "process" / "cyc_b.json").write_text(json.dumps({
            "type": "process",
            "name": "cyc_b",
            "inherits": "cyc_a",
            "instantiation": "true",
            "layer_height": "0.16",
        }), encoding="utf-8")
        (sys_root / "OrcaFilamentLibrary" / "filament" / "pla_base.json").write_text(json.dumps({
            "type": "filament",
            "name": "pla_base",
            "instantiation": "false",
            "filament_type": ["PLA"],
            "filament_density": ["1.24"],
        }), encoding="utf-8")
        (sys_root / "OrcaFilamentLibrary" / "filament" / "generic_pla.json").write_text(json.dumps({
            "type": "filament",
            "name": "Generic PLA @System",
            "inherits": "pla_base",
            "instantiation": "true",
        }), encoding="utf-8")
        (user_root / "default" / "process" / "my_fast.json").write_text(json.dumps({
            "type": "process",
            "name": "My Fast 0.24mm",
            "layer_height": "0.24",
            "instantiation": "true",
        }), encoding="utf-8")

        info = SlicerInfo(
            id="orcaslicer",
            display_name="OrcaSlicer",
            available=True,
            executable_path="/fake/orca-slicer",
            version="2.5.5",
            source="custom",
            dialect="orca_bambu",
            supports_cli_slice=True,
            supports_profile_index=True,
            profile_roots=[str(sys_root), str(user_root)],
            system_profile_roots=[str(sys_root)],
            user_profile_roots=[str(user_root)],
        )
        provider = orca_family.create_orca_provider()

        first = profiles.load_or_refresh_profiles(provider, info, cache_path=cache_path)
        self.assertEqual(first["cacheSource"], "indexed")
        self.assertTrue(cache_path.is_file())
        self.assertIn("Bambu Lab", first["brands"])
        a1 = first["brands"]["Bambu Lab"]["models"]["Bambu Lab A1"]
        self.assertEqual(a1["buildVolumeMm"], {"x": 256.0, "y": 256.0, "z": 256.0})
        self.assertEqual(len(a1["machines"]), 1)  # fdm_base filtered out
        self.assertEqual(len(first["filaments"]), 1)  # pla_base filtered out
        self.assertEqual(first["filaments"][0]["density"], 1.24)
        self.assertEqual(first["processes"][0]["source"], "user")  # user presets prioritized

        second = profiles.load_or_refresh_profiles(provider, info, cache_path=cache_path)
        self.assertEqual(second["cacheSource"], "cache")

        flattened, matched_name = profiles.resolve_flattened_orca_profile(info, "machine", "Bambu Lab A1 0.4 nozzle")
        self.assertEqual(matched_name, "Bambu Lab A1 0.4 nozzle")
        self.assertIsNotNone(flattened)
        self.assertNotIn("inherits", flattened)
        self.assertEqual(flattened["printable_height"], "256")
        self.assertEqual(flattened["type"], "machine")

    def test_prusa_ini_profile_indexer_and_gcode_parser(self) -> None:
        vendor_dir = self.tmp_dir / "vendor"
        vendor_dir.mkdir(parents=True)
        (vendor_dir / "PrusaResearch.ini").write_text(
            "[printer:*common*]\n"
            "bed_shape = 0x0,250x0,250x210,0x210\n"
            "max_print_height = 220\n\n"
            "[printer:MK4 0.4]\n"
            "inherits = *common*\n"
            "printer_model = MK4\n"
            "nozzle_diameter = 0.4\n\n"
            "[filament:Prusament PLA]\n"
            "filament_type = PLA\n"
            "filament_density = 1.24\n\n"
            "[print:0.20mm SPEED]\n"
            "layer_height = 0.2\n",
            encoding="utf-8",
        )
        info = SlicerInfo(
            id="prusaslicer",
            display_name="PrusaSlicer",
            available=True,
            executable_path="/fake/prusa-slicer",
            version="2.9.8",
            source="custom",
            dialect="prusa",
            supports_cli_slice=True,
            supports_profile_index=True,
            profile_roots=[str(vendor_dir)],
            system_profile_roots=[str(vendor_dir)],
            user_profile_roots=[],
        )
        idx = profiles.index_prusa_profiles(info)
        self.assertEqual(idx["counts"]["machines"], 1)
        self.assertEqual(idx["counts"]["filaments"], 1)
        self.assertEqual(idx["counts"]["processes"], 1)

        ini_text, used = profiles.resolve_merged_prusa_ini(info, "MK4 0.4", "Prusament PLA", "0.20mm SPEED")
        self.assertIn("max_print_height = 220", ini_text)
        self.assertIn("layer_height = 0.2", ini_text)
        self.assertEqual(used["machine"], "MK4 0.4")

        gcode = (
            ";LAYER_CHANGE\nG1 Z0.2\n"
            ";LAYER_CHANGE\nG1 Z0.4\n"
            "; filament used [mm] = 1500.5, 499.5\n"
            "; filament used [g] = 4.5, 1.5\n"
            "; estimated printing time (normal mode) = 1h 2m 30s\n"
            "; total layers count = 110\n"
        )
        parsed = prusa.parse_gcode_metrics(gcode)
        self.assertEqual(parsed["print_time_seconds"], 3750.0)
        self.assertAlmostEqual(parsed["filament_meters"], 2.0, places=3)
        self.assertAlmostEqual(parsed["filament_grams"], 6.0, places=2)
        self.assertEqual(parsed["layer_count"], 110)

    def test_orca_stats_parsers_and_headless_linux_rules(self) -> None:
        stat_bytes = json.dumps({
            "total_time_s": 1800,
            "total_layers": 100,
            "filament_used_g": 12.5,
            "filament_used_mm": 4200,
        }).encode("utf-8")
        stat = orca_family.parse_statistics_json(stat_bytes)
        self.assertEqual(stat["print_time_seconds"], 1800.0)
        self.assertEqual(stat["layer_count"], 100)
        self.assertEqual(stat["filament_grams"], 12.5)
        self.assertAlmostEqual(stat["filament_meters"], 4.2, places=3)

        xml_bytes = (
            b'<?xml version="1.0" encoding="UTF-8"?>'
            b'<config><plate>'
            b'<metadata key="index" value="1"/>'
            b'<metadata key="prediction" value="2400"/>'
            b'<metadata key="weight" value="18.2"/>'
            b'<metadata key="total_layer_number" value="150"/>'
            b'<filament id="1" used_m="6.1" used_g="18.2"/>'
            b'</plate></config>'
        )
        si = orca_family.parse_slice_info_config(xml_bytes)
        self.assertEqual(si["print_time_seconds"], 2400.0)
        self.assertEqual(si["layer_count"], 150)
        self.assertAlmostEqual(si["filament_grams"], 18.2, places=2)
        self.assertAlmostEqual(si["filament_meters"], 6.1, places=2)

        # XXE rejected via defusedxml
        with self.assertRaises(Exception):
            orca_family.parse_slice_info_config(b'<!DOCTYPE a [<!ENTITY x "y">]><a>&x;</a>')

        # Linux without DISPLAY wraps with xvfb-run -a, or raises HeadlessDisplayUnavailableError
        info = SlicerInfo(
            id="orcaslicer", display_name="OrcaSlicer", available=True,
            executable_path="/usr/bin/orca-slicer", version="2.5.5",
            source="auto", dialect="orca_bambu", supports_cli_slice=True, supports_profile_index=True,
        )
        provider = orca_family.create_orca_provider()
        with patch.object(orca_family.platform, "system", return_value="Linux"), \
             patch.dict(os.environ, {}, clear=True), \
             patch.object(orca_family.shutil, "which", return_value="/usr/bin/xvfb-run"):
            self.assertEqual(provider._build_prefix_argv(info), ["/usr/bin/xvfb-run", "-a", "/usr/bin/orca-slicer"])

        with patch.object(orca_family.platform, "system", return_value="Linux"), \
             patch.dict(os.environ, {}, clear=True), \
             patch.object(orca_family.shutil, "which", return_value=None):
            with self.assertRaises(HeadlessDisplayUnavailableError):
                provider._build_prefix_argv(info)

    def test_orca_slice_model_mocked_and_retry_without_export_stats(self) -> None:
        box = trimesh.creation.box(extents=[20.0, 20.0, 20.0])
        model_path = self.tmp_dir / "cube.stl"
        box.export(str(model_path), file_type="stl")
        work_dir = self.tmp_dir / "work"
        work_dir.mkdir()

        info = SlicerInfo(
            id="orcaslicer", display_name="OrcaSlicer", available=True,
            executable_path=str(self.tmp_dir / "orca-slicer.exe"), version=None,
            source="custom", dialect="orca_bambu", supports_cli_slice=True, supports_profile_index=True,
        )
        provider = orca_family.create_orca_provider()
        calls: list[list[str]] = []

        def fake_run(argv, timeout_s):
            calls.append(list(argv))
            if "--export-statistics" in argv:
                return 1, "", "Error: unknown option --export-statistics"
            out_dir = Path(argv[argv.index("--outputdir") + 1])
            exported = out_dir / "sliced.gcode.3mf"
            with zipfile.ZipFile(exported, "w") as zf:
                zf.writestr(
                    "Metadata/slice_info.config",
                    '<config><plate><metadata key="index" value="1"/>'
                    '<metadata key="prediction" value="900"/>'
                    '<metadata key="weight" value="7.5"/>'
                    '<metadata key="total_layer_number" value="100"/>'
                    '<filament id="1" used_m="2.5" used_g="7.5"/></plate></config>',
                )
            return 0, "", ""

        with patch.object(provider, "_run_cli", side_effect=fake_run):
            result = provider.slice_model(info, model_path, {}, work_dir, timeout_s=30)

        self.assertEqual(len(calls), 2)
        self.assertFalse(result.estimated)
        self.assertEqual(result.stats_source, "slice_info_config")
        self.assertEqual(result.print_time_seconds, 900.0)
        self.assertEqual(result.layer_count, 100)
        self.assertAlmostEqual(result.filament_grams, 7.5, places=1)

    def test_geometric_fallback_estimator(self) -> None:
        box = trimesh.creation.box(extents=[30.0, 30.0, 40.0])
        staged = storage.save_staged_file_bytes(box.export(file_type="stl"), "tall_box.stl", "model/stl")
        with patch.object(slicers, "resolve_active_slicer", return_value=(None, None)):
            res = slicers.slice_3d_model({
                "file_ref": staged["fileName"],
                "layer_height_mm": 0.2,
                "infill_percent": 15,
                "filament_density": 1.24,
                "filament_name": "PLA",
            })
        self.assertTrue(res["estimated"])
        self.assertEqual(res["statsSource"], "geometric_estimate")
        self.assertEqual(res["layerCount"], 200)
        self.assertGreater(res["printTimeSeconds"], 0)
        self.assertGreater(res["filamentGrams"], 0)
        self.assertIn("Approximate geometric estimate", res["summary"])

    def test_inspect_and_patch_3mf_orca_and_prusa(self) -> None:
        # Tall narrow box triggering missing brim + printer mismatch + nozzle mismatch + layer height warning
        orca_settings = {
            "printer_model": "Bambu Lab X1 Carbon",
            "nozzle_diameter": ["0.4"],
            "layer_height": "0.35",
            "wall_loops": "1",
            "brim_type": "no_brim",
            "brim_width": "0",
            "enable_support": "0",
            "machine_start_gcode": "G28 ; SECRET",
        }
        raw_orca = _make_3mf_bytes(
            extents=(10.0, 10.0, 60.0),
            extra_entries={
                "Metadata/project_settings.config": json.dumps(orca_settings).encode("utf-8"),
                "Metadata/model_settings.config": b'<config><plate><metadata key="name" value="Tower"/></plate></config>',
            },
        )
        staged = storage.save_staged_file_bytes(raw_orca, "tower.3mf", "model/3mf")

        inspected = threemf.inspect_3mf_metadata({
            "file_ref": staged["fileName"],
            "original_name": "tower.3mf",
            "printer_model": "Bambu Lab A1",
            "nozzle_diameter_mm": 0.6,
            "build_volume_mm": {"x": 256, "y": 256, "z": 256},
        })
        self.assertEqual(inspected["dialect"], "orca_bambu")
        self.assertNotIn("machine_start_gcode", inspected["settings"])
        codes = {issue["code"] for issue in inspected["diagnostics"]}
        self.assertIn("printer_model_mismatch", codes)
        self.assertIn("nozzle_mismatch", codes)
        self.assertIn("layer_height_too_tall", codes)
        self.assertIn("thin_wall_risk", codes)
        self.assertIn("missing_brim_tall_part", codes)

        # Reject G-code injection keys
        with self.assertRaises(ValueError):
            threemf.patch_3mf_settings({
                "file_ref": staged["fileName"],
                "updates": {"machine_start_gcode": "M104 S999"},
            })

        # Safe patch creates NEW _fixed.3mf without modifying original
        patched = threemf.patch_3mf_settings({
            "file_ref": staged["fileName"],
            "original_name": "tower.3mf",
            "updates": {"brim_type": "outer_only", "brim_width": 5, "wall_loops": 3, "nozzle_diameter": "0.6"},
        })
        self.assertNotEqual(patched["fileName"], staged["fileName"])
        self.assertEqual(patched["originalName"], "tower_fixed.3mf")
        orig_inspected = threemf.inspect_3mf_metadata({"file_ref": staged["fileName"]})
        self.assertEqual(orig_inspected["settings"]["brim_type"], "no_brim")
        fixed_inspected = threemf.inspect_3mf_metadata({"file_ref": patched["fileName"]})
        self.assertEqual(fixed_inspected["settings"]["brim_type"], "outer_only")
        self.assertEqual(fixed_inspected["settings"]["nozzle_diameter"], ["0.6"])

        # Prusa dialect inspect & patch
        raw_prusa = _make_3mf_bytes(
            extra_entries={
                "Metadata/Slic3r_PE.config": b"printer_model = MK4\nlayer_height = 0.2\nperimeters = 2\n",
            }
        )
        prusa_staged = storage.save_staged_file_bytes(raw_prusa, "part.3mf", "model/3mf")
        prusa_insp = threemf.inspect_3mf_metadata({"file_ref": prusa_staged["fileName"]})
        self.assertEqual(prusa_insp["dialect"], "prusa")
        prusa_patched = threemf.patch_3mf_settings({
            "file_ref": prusa_staged["fileName"],
            "original_name": "part.3mf",
            "updates": {"perimeters": 4, "brim_width": 4},
        })
        prusa_after = threemf.inspect_3mf_metadata({"file_ref": prusa_patched["fileName"]})
        self.assertEqual(prusa_after["settings"]["perimeters"], "4")

    def test_patch_3mf_rejects_zip_slip(self) -> None:
        raw_evil = _make_3mf_bytes(extra_entries={"../evil.txt": b"boom"})
        staged = storage.save_staged_file_bytes(raw_evil, "evil.3mf", "model/3mf")
        with self.assertRaises(ValueError):
            threemf.patch_3mf_settings({"file_ref": staged["fileName"], "updates": {"wall_loops": 3}})

    def test_open_in_slicer_uses_shell_false(self) -> None:
        box = trimesh.creation.box(extents=[10.0, 10.0, 10.0])
        staged = storage.save_staged_file_bytes(box.export(file_type="stl"), "openme.stl", "model/stl")
        fake_exe = self.tmp_dir / "orca-slicer.exe"
        fake_exe.write_bytes(b"mock")
        fake_info = SlicerInfo(
            id="orcaslicer", display_name="OrcaSlicer", available=True,
            executable_path=str(fake_exe.resolve()), version="2.5.5",
            source="custom", dialect="orca_bambu", supports_cli_slice=True, supports_profile_index=True,
        )
        with patch.object(launcher.registry, "resolve_active_slicer", return_value=(MagicMock(), fake_info)), \
             patch.object(launcher.subprocess, "Popen") as mock_popen:
            res = launcher.open_file_in_slicer(staged["fileName"], custom_path=str(fake_exe))

        self.assertTrue(res["launched"])
        mock_popen.assert_called_once()
        args, kwargs = mock_popen.call_args
        self.assertFalse(kwargs["shell"])
        self.assertEqual(Path(args[0][0]), fake_exe.resolve())
        self.assertEqual(Path(args[0][1]), storage.resolve_staged_file_path(staged["fileName"]))

    def test_flask_routes_smoke(self) -> None:
        app = Flask(__name__)
        printing_routes.register_printing_routes(app)
        client = app.test_client()
        box = trimesh.creation.box(extents=[20.0, 20.0, 20.0])
        staged = storage.save_staged_file_bytes(box.export(file_type="stl"), "route.stl", "model/stl")

        with patch.object(printing_routes, "enforce_flask_local_request", return_value=None):
            with patch.object(printing_routes.slicers, "detect_all_slicers", return_value={
                "slicers": [], "activeSlicerId": None, "hasAvailableSlicer": False, "hasCliSlicer": False,
            }):
                r1 = client.get("/api/printing/slicers")
                self.assertEqual(r1.status_code, 200)
                self.assertFalse(r1.get_json()["hasAvailableSlicer"])

            with patch.object(printing_routes.slicers, "resolve_active_slicer", return_value=(None, None)):
                r2 = client.get("/api/printing/profiles")
                self.assertEqual(r2.status_code, 200)
                self.assertFalse(r2.get_json()["available"])

                r3 = client.post("/api/printing/slice", json={"file_ref": staged["fileName"]})
                self.assertEqual(r3.status_code, 200)
                self.assertTrue(r3.get_json()["estimated"])


if __name__ == "__main__":
    unittest.main()
