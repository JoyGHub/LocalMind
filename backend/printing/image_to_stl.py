from __future__ import annotations

import math
from pathlib import Path
import re
import tempfile
from typing import Any, Dict, List, Optional, Tuple

import numpy as np
from PIL import Image, ImageFilter, ImageOps

from backend.files import storage
from backend.upscaler import runner as upscaler_runner


VALID_MODES = frozenset({"relief", "lithophane", "coaster", "keychain"})
VALID_SHAPES = frozenset({"rect", "rounded_rect", "circle"})

MIN_RESOLUTION = 32
MAX_RESOLUTION = 360
MIN_WIDTH_MM = 10.0
MAX_WIDTH_MM = 300.0

_SAFE_STEM_RE = re.compile(r"[^A-Za-z0-9._-]+")


def _parse_float(value: Any, fallback: float, min_val: float, max_val: float, label: str) -> float:
    if value is None:
        return fallback
    if isinstance(value, bool):
        raise ValueError(f"{label} must be a number.")
    try:
        parsed = float(value)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"{label} must be a number.") from exc
    if not math.isfinite(parsed) or parsed < min_val or parsed > max_val:
        raise ValueError(f"{label} must be between {min_val} and {max_val}.")
    return parsed


def _parse_int(value: Any, fallback: int, min_val: int, max_val: int, label: str) -> int:
    if value is None:
        return fallback
    if isinstance(value, bool):
        raise ValueError(f"{label} must be an integer.")
    try:
        parsed = int(value)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"{label} must be an integer.") from exc
    if parsed < min_val or parsed > max_val:
        raise ValueError(f"{label} must be between {min_val} and {max_val}.")
    return parsed


def _sanitize_stl_filename(raw_name: Optional[str], mode: str) -> str:
    if not raw_name or not str(raw_name).strip():
        return f"{mode}.stl"
    cleaned = Path(str(raw_name).replace("\\", "/")).name.strip()
    if cleaned.lower().endswith(".stl"):
        cleaned = cleaned[:-4]
    cleaned = _SAFE_STEM_RE.sub("_", cleaned).strip("._-")
    if not cleaned:
        cleaned = mode
    return f"{cleaned[:80]}.stl"


def _encode_binary_stl(triangles: np.ndarray, header_text: str = "LocalMind image_to_stl") -> bytes:
    """Serialize an (N, 3, 3) float32 triangle array to Binary STL bytes."""
    tris = np.asarray(triangles, dtype=np.float32)
    if tris.ndim != 3 or tris.shape[1:] != (3, 3) or tris.shape[0] == 0:
        raise ValueError("Cannot serialize empty triangle array to STL.")

    v0 = tris[:, 0, :]
    v1 = tris[:, 1, :]
    v2 = tris[:, 2, :]
    normals = np.cross(v1 - v0, v2 - v0)
    norms = np.linalg.norm(normals, axis=1, keepdims=True)
    safe_norms = np.where(norms > 1e-12, norms, 1.0)
    normals = np.where(norms > 1e-12, normals / safe_norms, 0.0).astype(np.float32)

    stl_dtype = np.dtype([
        ("normal", "<f4", (3,)),
        ("v0", "<f4", (3,)),
        ("v1", "<f4", (3,)),
        ("v2", "<f4", (3,)),
        ("attr", "<u2"),
    ])
    records = np.empty(tris.shape[0], dtype=stl_dtype)
    records["normal"] = normals
    records["v0"] = v0
    records["v1"] = v1
    records["v2"] = v2
    records["attr"] = 0

    header = header_text.encode("ascii", errors="ignore")[:80].ljust(80, b"\x00")
    count = np.uint32(tris.shape[0]).tobytes()
    return header + count + records.tobytes()


def _eliminate_diagonal_pinches(mask: np.ndarray) -> np.ndarray:
    """Fill checkerboard corners so a 4-connected cell mask has no non-manifold pinch vertices."""
    cleaned = mask.copy()
    if cleaned.shape[0] < 2 or cleaned.shape[1] < 2:
        return cleaned
    for _ in range(16):
        a = cleaned[:-1, :-1]
        b = cleaned[:-1, 1:]
        c = cleaned[1:, :-1]
        d = cleaned[1:, 1:]
        pinch1 = a & d & (~b) & (~c)
        pinch2 = (~a) & (~d) & b & c
        if not np.any(pinch1) and not np.any(pinch2):
            break
        if np.any(pinch1):
            cleaned[:-1, 1:] |= pinch1
        if np.any(pinch2):
            cleaned[:-1, :-1] |= pinch2
    return cleaned


def _build_watertight_masked_mesh(
    xs: np.ndarray,
    ys: np.ndarray,
    z_top: np.ndarray,
    active: np.ndarray,
) -> np.ndarray:
    """Construct a watertight closed triangle soup from a heightmap and 2D cell mask."""
    rows, cols = active.shape
    ii, jj = np.nonzero(active)
    if len(ii) == 0:
        raise ValueError("Generated 3D mask is empty; adjust shape, border, or hole size.")

    def v_top(r: np.ndarray, c: np.ndarray) -> np.ndarray:
        return np.stack([xs[c], ys[r], z_top[r, c]], axis=-1)

    def v_bot(r: np.ndarray, c: np.ndarray) -> np.ndarray:
        return np.stack([xs[c], ys[r], np.zeros_like(r, dtype=np.float32)], axis=-1)

    # Note: ys is descending (image row 0 at +Y, row H-1 at -Y).
    # For cell (i, j): TL=(i, j), TR=(i, j+1), BL=(i+1, j), BR=(i+1, j+1).
    # Looking from +Z down, CCW is BL -> BR -> TR and BL -> TR -> TL.
    tl_t, tr_t = v_top(ii, jj), v_top(ii, jj + 1)
    bl_t, br_t = v_top(ii + 1, jj), v_top(ii + 1, jj + 1)

    tl_b, tr_b = v_bot(ii, jj), v_bot(ii, jj + 1)
    bl_b, br_b = v_bot(ii + 1, jj), v_bot(ii + 1, jj + 1)

    parts: List[np.ndarray] = [
        # Top surface (+Z outward)
        np.stack([bl_t, br_t, tr_t], axis=1),
        np.stack([bl_t, tr_t, tl_t], axis=1),
        # Bottom surface (-Z outward, reversed winding)
        np.stack([bl_b, tr_b, br_b], axis=1),
        np.stack([bl_b, tl_b, tr_b], axis=1),
    ]

    # North wall (+Y outward): active[i, j] and not active[i-1, j]
    north_mask = np.ones_like(active, dtype=bool)
    north_mask[1:, :] = ~active[:-1, :]
    ni, nj = np.nonzero(active & north_mask)
    if len(ni) > 0:
        tl_wt, tr_wt = v_top(ni, nj), v_top(ni, nj + 1)
        tl_wb, tr_wb = v_bot(ni, nj), v_bot(ni, nj + 1)
        # Outward (+Y): TR_b -> TL_b -> TL_t and TR_b -> TL_t -> TR_t
        parts.append(np.stack([tr_wb, tl_wb, tl_wt], axis=1))
        parts.append(np.stack([tr_wb, tl_wt, tr_wt], axis=1))

    # South wall (-Y outward): active[i, j] and not active[i+1, j]
    south_mask = np.ones_like(active, dtype=bool)
    south_mask[:-1, :] = ~active[1:, :]
    si, sj = np.nonzero(active & south_mask)
    if len(si) > 0:
        bl_wt, br_wt = v_top(si + 1, sj), v_top(si + 1, sj + 1)
        bl_wb, br_wb = v_bot(si + 1, sj), v_bot(si + 1, sj + 1)
        # Outward (-Y): BL_b -> BR_b -> BR_t and BL_b -> BR_t -> BL_t
        parts.append(np.stack([bl_wb, br_wb, br_wt], axis=1))
        parts.append(np.stack([bl_wb, br_wt, bl_wt], axis=1))

    # West wall (-X outward): active[i, j] and not active[i, j-1]
    west_mask = np.ones_like(active, dtype=bool)
    west_mask[:, 1:] = ~active[:, :-1]
    wi, wj = np.nonzero(active & west_mask)
    if len(wi) > 0:
        tl_wt, bl_wt = v_top(wi, wj), v_top(wi + 1, wj)
        tl_wb, bl_wb = v_bot(wi, wj), v_bot(wi + 1, wj)
        # Outward (-X): TL_b -> BL_b -> BL_t and TL_b -> BL_t -> TL_t
        parts.append(np.stack([tl_wb, bl_wb, bl_wt], axis=1))
        parts.append(np.stack([tl_wb, bl_wt, tl_wt], axis=1))

    # East wall (+X outward): active[i, j] and not active[i, j+1]
    east_mask = np.ones_like(active, dtype=bool)
    east_mask[:, :-1] = ~active[:, 1:]
    ei, ej = np.nonzero(active & east_mask)
    if len(ei) > 0:
        tr_wt, br_wt = v_top(ei, ej + 1), v_top(ei + 1, ej + 1)
        tr_wb, br_wb = v_bot(ei, ej + 1), v_bot(ei + 1, ej + 1)
        # Outward (+X): BR_b -> TR_b -> TR_t and BR_b -> TR_t -> BR_t
        parts.append(np.stack([br_wb, tr_wb, tr_wt], axis=1))
        parts.append(np.stack([br_wb, tr_wt, br_wt], axis=1))

    return np.concatenate(parts, axis=0)


def _rounded_rect_mask(cx: np.ndarray, cy: np.ndarray, half_w: float, half_h: float, radius: float) -> np.ndarray:
    r = max(0.0, min(radius, half_w * 0.9, half_h * 0.9))
    dx = np.maximum(np.abs(cx) - (half_w - r), 0.0)
    dy = np.maximum(np.abs(cy) - (half_h - r), 0.0)
    return (dx * dx + dy * dy) <= (r * r + 1e-6)


def _build_shape_mask_and_hole(
    shape: str,
    width_mm: float,
    height_mm: float,
    rows: int,
    cols: int,
    border_mm: float,
    hole_diameter_mm: float,
) -> Tuple[np.ndarray, np.ndarray, Optional[Tuple[float, float]]]:
    """Return (active_cell_mask, in_relief_area_vertex_mask, hole_center_xy)."""
    # Cell centers
    cell_x = np.linspace(-width_mm / 2.0, width_mm / 2.0, cols + 1, dtype=np.float32)
    cell_y = np.linspace(height_mm / 2.0, -height_mm / 2.0, rows + 1, dtype=np.float32)
    cx = 0.5 * (cell_x[:-1] + cell_x[1:])
    cy = 0.5 * (cell_y[:-1] + cell_y[1:])
    cxx, cyy = np.meshgrid(cx, cy)

    vxx, vyy = np.meshgrid(cell_x, cell_y)
    half_w = width_mm / 2.0
    half_h = height_mm / 2.0

    if shape == "circle":
        outer_r = min(half_w, half_h)
        active = (cxx * cxx + cyy * cyy) <= (outer_r * outer_r)
        inner_r = max(1.0, outer_r - border_mm)
        in_relief = (vxx * vxx + vyy * vyy) <= (inner_r * inner_r)
    elif shape == "rounded_rect":
        corner_r = min(width_mm, height_mm) * 0.14
        active = _rounded_rect_mask(cxx, cyy, half_w, half_h, corner_r)
        in_relief = _rounded_rect_mask(vxx, vyy, max(1.0, half_w - border_mm), max(1.0, half_h - border_mm), max(0.0, corner_r - border_mm))
    else:
        active = np.ones((rows, cols), dtype=bool)
        if border_mm > 0.0:
            in_relief = (np.abs(vxx) <= max(0.0, half_w - border_mm)) & (np.abs(vyy) <= max(0.0, half_h - border_mm))
        else:
            in_relief = np.ones((rows + 1, cols + 1), dtype=bool)

    hole_center: Optional[Tuple[float, float]] = None
    if hole_diameter_mm > 0.0:
        hole_r = hole_diameter_mm / 2.0
        # Place keyring hole centered near top edge inside a solid rim.
        rim_mm = max(2.2, hole_r * 0.9)
        hole_cy = half_h - rim_mm - hole_r
        hole_cx = 0.0
        if shape == "circle":
            outer_r = min(half_w, half_h)
            hole_cy = outer_r - rim_mm - hole_r
        if hole_cy - hole_r > -half_h + rim_mm:
            dist_c = (cxx - hole_cx) ** 2 + (cyy - hole_cy) ** 2
            active = active & (dist_c > hole_r * hole_r)
            # Keep a flat reinforced rim around the keyring hole
            rim_outer = hole_r + rim_mm
            dist_v = (vxx - hole_cx) ** 2 + (vyy - hole_cy) ** 2
            in_relief = in_relief & (dist_v > rim_outer * rim_outer)
            hole_center = (hole_cx, hole_cy)

    active = _eliminate_diagonal_pinches(active)
    return active, in_relief, hole_center


def convert_image_to_stl(payload: Dict[str, Any]) -> Dict[str, Any]:
    """Convert an uploaded or generated image into a watertight printable binary STL."""
    if not isinstance(payload, dict):
        raise ValueError("A JSON request body is required.")

    mode = str(payload.get("mode") or "relief").strip().lower()
    if mode not in VALID_MODES:
        raise ValueError(f"Unsupported mode '{mode}'. Choose one of: relief, lithophane, coaster, keychain.")

    default_widths = {"relief": 80.0, "lithophane": 100.0, "coaster": 90.0, "keychain": 50.0}
    default_bases = {"relief": 2.0, "lithophane": 0.8, "coaster": 3.0, "keychain": 2.6}
    default_reliefs = {"relief": 3.0, "lithophane": 2.4, "coaster": 1.5, "keychain": 1.6}
    default_borders = {"relief": 0.0, "lithophane": 2.5, "coaster": 2.5, "keychain": 1.5}
    default_shapes = {"relief": "rect", "lithophane": "rect", "coaster": "circle", "keychain": "rounded_rect"}
    default_blur = {"relief": 0.8, "lithophane": 0.8, "coaster": 0.4, "keychain": 0.4}
    default_holes = {"relief": 0.0, "lithophane": 0.0, "coaster": 0.0, "keychain": 4.0}

    width_mm = _parse_float(payload.get("width_mm"), default_widths[mode], MIN_WIDTH_MM, MAX_WIDTH_MM, "width_mm")
    base_mm = _parse_float(payload.get("base_thickness_mm"), default_bases[mode], 0.4, 20.0, "base_thickness_mm")
    relief_mm = _parse_float(payload.get("relief_height_mm"), default_reliefs[mode], 0.4, 30.0, "relief_height_mm")
    border_mm = _parse_float(payload.get("border_mm"), default_borders[mode], 0.0, 15.0, "border_mm")
    blur_radius = _parse_float(payload.get("blur_radius"), default_blur[mode], 0.0, 4.0, "blur_radius")
    resolution = _parse_int(payload.get("resolution"), 160, MIN_RESOLUTION, MAX_RESOLUTION, "resolution")
    invert = bool(payload.get("invert", False))

    raw_shape = str(payload.get("shape") or default_shapes[mode]).strip().lower()
    if raw_shape not in VALID_SHAPES:
        raise ValueError(f"Unsupported shape '{raw_shape}'. Choose one of: rect, rounded_rect, circle.")
    shape = raw_shape

    hole_mm = _parse_float(payload.get("hole_diameter_mm"), default_holes[mode], 0.0, 12.0, "hole_diameter_mm")
    if hole_mm > 0.0 and hole_mm < 2.0:
        raise ValueError("hole_diameter_mm must be 0 (disabled) or between 2.0 and 12.0 mm.")
    if hole_mm >= width_mm * 0.4:
        raise ValueError("hole_diameter_mm is too large relative to width_mm.")

    display_name = _sanitize_stl_filename(payload.get("filename"), mode)

    with tempfile.TemporaryDirectory(prefix="lm_img2stl_") as tmp_dir_str:
        image_path = upscaler_runner._resolve_input_image(payload, tmp_dir=Path(tmp_dir_str))
        with Image.open(image_path) as raw_img:
            upscaler_runner.validate_input_image_dimensions(*raw_img.size)
            transposed = ImageOps.exif_transpose(raw_img)
            if transposed.mode in {"RGBA", "LA", "PA"} or (transposed.mode == "P" and "transparency" in transposed.info):
                rgba = transposed.convert("RGBA")
                # Composite transparent pixels onto white (for lithophane/keychain clarity)
                bg = Image.new("RGBA", rgba.size, (255, 255, 255, 255))
                composited = Image.alpha_composite(bg, rgba)
                gray = composited.convert("L")
            else:
                gray = transposed.convert("L")

            img_w, img_h = gray.size
            aspect = img_h / max(1, img_w)

            raw_height = payload.get("height_mm")
            if raw_height is not None:
                height_mm = _parse_float(raw_height, width_mm, MIN_WIDTH_MM, MAX_WIDTH_MM, "height_mm")
            elif mode in {"coaster", "keychain"} and shape == "circle":
                height_mm = width_mm
            elif mode == "keychain" and hole_mm > 0.0:
                # Add a slight top extension so the keyring hole doesn't clip the artwork
                height_mm = max(MIN_WIDTH_MM, min(MAX_WIDTH_MM, width_mm * aspect + hole_mm + 4.5))
            else:
                height_mm = max(MIN_WIDTH_MM, min(MAX_WIDTH_MM, width_mm * aspect))

            if width_mm >= height_mm:
                cols = resolution
                rows = max(MIN_RESOLUTION, int(round(resolution * (height_mm / width_mm))))
            else:
                rows = resolution
                cols = max(MIN_RESOLUTION, int(round(resolution * (width_mm / height_mm))))

            # Resize to (cols+1, rows+1) vertices
            resized = gray.resize((cols + 1, rows + 1), Image.Resampling.LANCZOS)
            if blur_radius > 0.0:
                resized = resized.filter(ImageFilter.GaussianBlur(radius=blur_radius))

            arr = np.asarray(resized, dtype=np.float32) / 255.0

    # Lithophane maps dark -> thicker; relief/coaster/keychain map bright -> higher
    if mode == "lithophane":
        norm = arr if invert else (1.0 - arr)
    else:
        norm = (1.0 - arr) if invert else arr

    if mode in {"coaster", "keychain"}:
        # Boost contrast slightly so embossed logos/icons read crisply
        norm = np.clip((norm - 0.15) / 0.70, 0.0, 1.0)

    active, in_relief, hole_center = _build_shape_mask_and_hole(
        shape=shape,
        width_mm=width_mm,
        height_mm=height_mm,
        rows=rows,
        cols=cols,
        border_mm=border_mm,
        hole_diameter_mm=hole_mm,
    )

    if mode == "lithophane" and border_mm > 0.0:
        # Lithophane frame sits at full max thickness for light blocking and stiffness
        z_top = np.where(in_relief, base_mm + norm * relief_mm, base_mm + relief_mm).astype(np.float32)
    elif mode in {"coaster", "keychain"} and border_mm > 0.0:
        # Raised outer rim keeps coasters/keychains clean and protects inner relief
        rim_height = base_mm + relief_mm * 0.75
        z_top = np.where(in_relief, base_mm + norm * relief_mm, rim_height).astype(np.float32)
        if hole_center is not None:
            # Keep the hole rim flat at base_mm for easy keyring insertion
            hx, hy = hole_center
            xs_tmp = np.linspace(-width_mm / 2.0, width_mm / 2.0, cols + 1, dtype=np.float32)
            ys_tmp = np.linspace(height_mm / 2.0, -height_mm / 2.0, rows + 1, dtype=np.float32)
            vxx, vyy = np.meshgrid(xs_tmp, ys_tmp)
            near_hole = ((vxx - hx) ** 2 + (vyy - hy) ** 2) <= ((hole_mm / 2.0 + max(2.2, hole_mm * 0.45)) ** 2)
            z_top = np.where(near_hole, base_mm, z_top).astype(np.float32)
    else:
        z_top = (base_mm + norm * relief_mm).astype(np.float32)

    xs = np.linspace(-width_mm / 2.0, width_mm / 2.0, cols + 1, dtype=np.float32)
    ys = np.linspace(height_mm / 2.0, -height_mm / 2.0, rows + 1, dtype=np.float32)

    triangles = _build_watertight_masked_mesh(xs, ys, z_top, active)
    stl_bytes = _encode_binary_stl(triangles, header_text=f"LocalMind {mode} ({width_mm:.1f}x{height_mm:.1f}mm)")

    staged = storage.save_staged_file_bytes(
        stl_bytes,
        original_name=display_name,
        mime_type="model/stl",
    )

    actual_min_x = float(np.min(triangles[:, :, 0]))
    actual_max_x = float(np.max(triangles[:, :, 0]))
    actual_min_y = float(np.min(triangles[:, :, 1]))
    actual_max_y = float(np.max(triangles[:, :, 1]))
    actual_max_z = float(np.max(triangles[:, :, 2]))

    return {
        "status": "success",
        "mode": mode,
        "shape": shape,
        "fileId": staged["fileId"],
        "fileName": staged["fileName"],
        "originalName": staged["originalName"],
        "fileUrl": staged["fileUrl"],
        "extension": "stl",
        "sizeBytes": staged["sizeBytes"],
        "triangleCount": int(triangles.shape[0]),
        "dimensionsMm": {
            "x": round(actual_max_x - actual_min_x, 2),
            "y": round(actual_max_y - actual_min_y, 2),
            "z": round(actual_max_z, 2),
        },
        "holeDiameterMm": round(hole_mm, 2) if hole_center is not None else 0.0,
        "isWatertight": True,
        "summary": (
            f"Generated watertight {mode} STL ({staged['originalName']}): "
            f"{(actual_max_x - actual_min_x):.1f} × {(actual_max_y - actual_min_y):.1f} × {actual_max_z:.1f} mm, "
            f"{triangles.shape[0]:,} triangles."
        ),
    }
