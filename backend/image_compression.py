from __future__ import annotations

import io
import math
import uuid
from typing import Any, Dict, Optional, Tuple

from PIL import Image, ImageOps

if __package__:
    from .upscaler import catalog as upscaler_catalog
    from .upscaler import runner as upscaler_runner
else:
    from upscaler import catalog as upscaler_catalog
    from upscaler import runner as upscaler_runner


ALLOWED_FORMATS = {"webp", "jpeg", "jpg", "png"}
MIN_QUALITY = 1
MAX_QUALITY = 100
DEFAULT_LOSSY_QUALITY = 82
MIN_RESIZE_DIMENSION = 16
MIN_TARGET_SIZE_KB = 5.0
MAX_TARGET_SIZE_KB = 25_600.0
MIN_TARGET_SEARCH_QUALITY = 10
MIN_AUTO_SCALE_SIDE = 64


def _parse_optional_int(raw: Any, name: str, min_value: int, max_value: int) -> Optional[int]:
    if raw is None or raw == "":
        return None
    if isinstance(raw, bool):
        raise ValueError(f"{name} must be an integer between {min_value} and {max_value}.")
    try:
        numeric = float(raw)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"{name} must be an integer between {min_value} and {max_value}.") from exc
    if not math.isfinite(numeric) or int(numeric) != numeric:
        raise ValueError(f"{name} must be an integer between {min_value} and {max_value}.")
    value = int(numeric)
    if value < min_value or value > max_value:
        raise ValueError(f"{name} must be between {min_value} and {max_value}.")
    return value


def _parse_optional_target_kb(raw: Any) -> Optional[float]:
    if raw is None or raw == "":
        return None
    if isinstance(raw, bool):
        raise ValueError(f"target_size_kb must be a number between {int(MIN_TARGET_SIZE_KB)} and {int(MAX_TARGET_SIZE_KB)}.")
    try:
        value = float(raw)
    except (TypeError, ValueError) as exc:
        raise ValueError(
            f"target_size_kb must be a number between {int(MIN_TARGET_SIZE_KB)} and {int(MAX_TARGET_SIZE_KB)}."
        ) from exc
    if not math.isfinite(value) or value < MIN_TARGET_SIZE_KB or value > MAX_TARGET_SIZE_KB:
        raise ValueError(
            f"target_size_kb must be between {int(MIN_TARGET_SIZE_KB)} and {int(MAX_TARGET_SIZE_KB)}."
        )
    return value


def _normalize_format(raw: Any) -> Tuple[str, str, str]:
    """Returns (canonical_format, file_ext, pillow_format)."""
    if raw is None or str(raw).strip() == "":
        return "webp", "webp", "WEBP"
    if not isinstance(raw, str):
        raise ValueError('format must be one of "webp", "jpeg", or "png".')
    cleaned = raw.strip().lower()
    if cleaned not in ALLOWED_FORMATS:
        raise ValueError('format must be one of "webp", "jpeg", or "png".')
    if cleaned in {"jpg", "jpeg"}:
        return "jpeg", "jpg", "JPEG"
    if cleaned == "png":
        return "png", "png", "PNG"
    return "webp", "webp", "WEBP"


def _load_source_bytes(payload: Dict[str, Any]) -> bytes:
    image_base64 = payload.get("image_base64")
    if isinstance(image_base64, str) and image_base64.strip():
        return upscaler_runner.decode_base64_image(image_base64)

    source_image_id = payload.get("source_image_id")
    if isinstance(source_image_id, str) and source_image_id.strip():
        image_path = upscaler_runner._resolve_source_image_path(source_image_id)
        return image_path.read_bytes()

    raise ValueError("Either source_image_id or image_base64 is required.")


def _has_alpha(img: Image.Image) -> bool:
    if img.mode in ("RGBA", "LA", "PA"):
        return True
    if img.mode == "P" and "transparency" in img.info:
        return True
    return False


def _prepare_image_for_format(img: Image.Image, canonical_format: str) -> Image.Image:
    if canonical_format == "jpeg":
        if _has_alpha(img):
            rgba = img.convert("RGBA")
            background = Image.new("RGB", rgba.size, (255, 255, 255))
            background.paste(rgba, mask=rgba.getchannel("A"))
            return background
        return img.convert("RGB")
    if _has_alpha(img):
        return img.convert("RGBA")
    return img.convert("RGB")


def _resize_within_bounds(img: Image.Image, max_width: Optional[int], max_height: Optional[int]) -> Image.Image:
    if max_width is None and max_height is None:
        return img
    width, height = img.size
    scale = 1.0
    if max_width is not None and width > max_width:
        scale = min(scale, max_width / float(width))
    if max_height is not None and height > max_height:
        scale = min(scale, max_height / float(height))
    if scale >= 1.0:
        return img
    new_width = max(1, int(round(width * scale)))
    new_height = max(1, int(round(height * scale)))
    return img.resize((new_width, new_height), Image.Resampling.LANCZOS)


def _encode_image(
    img: Image.Image,
    canonical_format: str,
    pillow_format: str,
    quality: Optional[int],
    exif_bytes: Optional[bytes],
    icc_profile: Optional[bytes],
    png_colors: Optional[int] = None,
) -> bytes:
    buf = io.BytesIO()
    prepared = _prepare_image_for_format(img, canonical_format)
    save_kwargs: Dict[str, Any] = {}

    if icc_profile:
        save_kwargs["icc_profile"] = icc_profile

    if canonical_format == "jpeg":
        save_kwargs["quality"] = int(quality if quality is not None else DEFAULT_LOSSY_QUALITY)
        save_kwargs["optimize"] = True
        save_kwargs["progressive"] = True
        if exif_bytes:
            save_kwargs["exif"] = exif_bytes
        prepared.save(buf, format=pillow_format, **save_kwargs)
        return buf.getvalue()

    if canonical_format == "webp":
        save_kwargs["quality"] = int(quality if quality is not None else DEFAULT_LOSSY_QUALITY)
        save_kwargs["method"] = 5
        if exif_bytes:
            save_kwargs["exif"] = exif_bytes
        prepared.save(buf, format=pillow_format, **save_kwargs)
        return buf.getvalue()

    # PNG encoding
    save_kwargs["optimize"] = True
    save_kwargs["compress_level"] = 9
    target_img = prepared
    if png_colors is not None and 2 <= png_colors <= 256:
        quant_method = Image.Quantize.FASTOCTREE if prepared.mode == "RGBA" else Image.Quantize.MEDIANCUT
        target_img = prepared.quantize(colors=png_colors, method=quant_method)
    target_img.save(buf, format=pillow_format, **save_kwargs)
    return buf.getvalue()


def _png_colors_for_quality(quality: Optional[int]) -> Optional[int]:
    if quality is None or quality >= 95:
        return None
    # Map quality [1..94] smoothly onto palette colors [16..256].
    ratio = max(0.0, min(1.0, (quality - 1) / 93.0))
    return max(16, min(256, int(round(16 + ratio * 240))))


def _fit_lossy_to_target(
    img: Image.Image,
    canonical_format: str,
    pillow_format: str,
    target_bytes: int,
    initial_quality: int,
    exif_bytes: Optional[bytes],
    icc_profile: Optional[bytes],
) -> Tuple[bytes, Image.Image, int, bool]:
    current_img = img
    best_bytes = _encode_image(current_img, canonical_format, pillow_format, initial_quality, exif_bytes, icc_profile)
    best_quality = initial_quality
    if len(best_bytes) <= target_bytes:
        return best_bytes, current_img, best_quality, True

    for attempt in range(5):
        low = MIN_TARGET_SEARCH_QUALITY
        high = initial_quality if attempt == 0 else min(initial_quality, 88)
        found_bytes: Optional[bytes] = None
        found_quality: Optional[int] = None

        # Quick check at minimum quality before binary searching.
        min_bytes = _encode_image(current_img, canonical_format, pillow_format, low, exif_bytes, icc_profile)
        if len(min_bytes) < len(best_bytes):
            best_bytes = min_bytes
            best_quality = low

        if len(min_bytes) <= target_bytes:
            found_bytes = min_bytes
            found_quality = low
            lo = low + 1
            hi = high
            while lo <= hi:
                mid = (lo + hi) // 2
                trial = _encode_image(current_img, canonical_format, pillow_format, mid, exif_bytes, icc_profile)
                if len(trial) <= target_bytes:
                    found_bytes = trial
                    found_quality = mid
                    lo = mid + 1
                else:
                    hi = mid - 1
            return found_bytes, current_img, found_quality, True

        # Still too large even at minimum quality; downscale smoothly if image is still above minimum side.
        w, h = current_img.size
        if max(w, h) <= MIN_AUTO_SCALE_SIDE:
            break
        ratio = math.sqrt(target_bytes / float(max(1, len(min_bytes)))) * 0.94
        scale = max(0.35, min(0.85, ratio))
        next_w = max(MIN_AUTO_SCALE_SIDE if w >= h else 1, int(round(w * scale)))
        next_h = max(MIN_AUTO_SCALE_SIDE if h > w else 1, int(round(h * scale)))
        if next_w >= w and next_h >= h:
            break
        current_img = current_img.resize((next_w, next_h), Image.Resampling.LANCZOS)

    return best_bytes, current_img, best_quality, len(best_bytes) <= target_bytes


def _fit_png_to_target(
    img: Image.Image,
    target_bytes: int,
    exif_bytes: Optional[bytes],
    icc_profile: Optional[bytes],
) -> Tuple[bytes, Image.Image, Optional[int], bool]:
    current_img = img
    best_bytes = _encode_image(current_img, "png", "PNG", None, exif_bytes, icc_profile, png_colors=None)
    if len(best_bytes) <= target_bytes:
        return best_bytes, current_img, 100, True

    color_steps = [256, 128, 64, 32]
    for _ in range(5):
        for colors in color_steps:
            trial = _encode_image(current_img, "png", "PNG", None, exif_bytes, icc_profile, png_colors=colors)
            if len(trial) < len(best_bytes):
                best_bytes = trial
            if len(trial) <= target_bytes:
                approx_quality = max(20, min(94, int(round((colors / 256.0) * 90))))
                return trial, current_img, approx_quality, True

        w, h = current_img.size
        if max(w, h) <= MIN_AUTO_SCALE_SIDE:
            break
        ratio = math.sqrt(target_bytes / float(max(1, len(best_bytes)))) * 0.92
        scale = max(0.35, min(0.85, ratio))
        next_w = max(MIN_AUTO_SCALE_SIDE if w >= h else 1, int(round(w * scale)))
        next_h = max(MIN_AUTO_SCALE_SIDE if h > w else 1, int(round(h * scale)))
        if next_w >= w and next_h >= h:
            break
        current_img = current_img.resize((next_w, next_h), Image.Resampling.LANCZOS)

    return best_bytes, current_img, None, len(best_bytes) <= target_bytes


def compress_image(payload: Dict[str, Any]) -> Dict[str, Any]:
    if not isinstance(payload, dict):
        raise ValueError("A JSON request body is required.")

    canonical_format, file_ext, pillow_format = _normalize_format(payload.get("format"))
    requested_quality = _parse_optional_int(payload.get("quality"), "quality", MIN_QUALITY, MAX_QUALITY)
    max_width = _parse_optional_int(
        payload.get("max_width"),
        "max_width",
        MIN_RESIZE_DIMENSION,
        upscaler_runner.MAX_INPUT_DIMENSION,
    )
    max_height = _parse_optional_int(
        payload.get("max_height"),
        "max_height",
        MIN_RESIZE_DIMENSION,
        upscaler_runner.MAX_INPUT_DIMENSION,
    )
    target_size_kb = _parse_optional_target_kb(payload.get("target_size_kb"))

    raw_strip = payload.get("strip_metadata")
    if raw_strip is None:
        strip_metadata = True
    elif isinstance(raw_strip, bool):
        strip_metadata = raw_strip
    else:
        raise ValueError("strip_metadata must be a boolean.")

    raw_bytes = _load_source_bytes(payload)
    original_bytes = len(raw_bytes)

    try:
        with Image.open(io.BytesIO(raw_bytes)) as src_img:
            raw_w, raw_h = src_img.size
            upscaler_runner.validate_input_image_dimensions(raw_w, raw_h)
            original_format = (src_img.format or "").lower() or None

            raw_icc = src_img.info.get("icc_profile") if not strip_metadata else None
            icc_profile = raw_icc if isinstance(raw_icc, (bytes, bytearray)) else None

            transposed = ImageOps.exif_transpose(src_img)
            original_width, original_height = transposed.size
            upscaler_runner.validate_input_image_dimensions(original_width, original_height)

            exif_bytes: Optional[bytes] = None
            if not strip_metadata:
                try:
                    exif_obj = transposed.getexif()
                    if exif_obj:
                        # Orientation was already applied by exif_transpose; reset tag 274 to normal (1).
                        if 274 in exif_obj:
                            exif_obj[274] = 1
                        exif_bytes = exif_obj.tobytes()
                except Exception:
                    exif_bytes = None

            working_img = transposed.copy()
    except ValueError:
        raise
    except Image.DecompressionBombError as exc:
        raise ValueError("Input image exceeds maximum safe pixel dimensions.") from exc
    except Exception as exc:
        raise ValueError(f"Input data is not a valid image: {exc}") from exc

    working_img = _resize_within_bounds(working_img, max_width, max_height)

    target_met: Optional[bool] = None
    quality_used: Optional[int] = requested_quality

    if target_size_kb is not None:
        target_bytes = int(round(target_size_kb * 1024))
        if canonical_format == "png":
            output_bytes, final_img, quality_used, target_met = _fit_png_to_target(
                working_img,
                target_bytes=target_bytes,
                exif_bytes=exif_bytes,
                icc_profile=icc_profile,
            )
        else:
            start_q = requested_quality if requested_quality is not None else 90
            output_bytes, final_img, quality_used, target_met = _fit_lossy_to_target(
                working_img,
                canonical_format=canonical_format,
                pillow_format=pillow_format,
                target_bytes=target_bytes,
                initial_quality=start_q,
                exif_bytes=exif_bytes,
                icc_profile=icc_profile,
            )
    else:
        if canonical_format == "png":
            png_colors = _png_colors_for_quality(requested_quality)
            output_bytes = _encode_image(
                working_img,
                canonical_format,
                pillow_format,
                requested_quality,
                exif_bytes,
                icc_profile,
                png_colors=png_colors,
            )
            quality_used = requested_quality if requested_quality is not None else 100
        else:
            quality_used = requested_quality if requested_quality is not None else DEFAULT_LOSSY_QUALITY
            output_bytes = _encode_image(
                working_img,
                canonical_format,
                pillow_format,
                quality_used,
                exif_bytes,
                icc_profile,
            )
        final_img = working_img

    out_width, out_height = final_img.size
    compressed_bytes = len(output_bytes)
    saved_bytes = original_bytes - compressed_bytes
    saved_percent = round((saved_bytes / float(original_bytes)) * 100.0, 1) if original_bytes > 0 else 0.0

    output_dir = upscaler_catalog._active_generated_images_dir()
    output_dir.mkdir(parents=True, exist_ok=True)
    upscaler_catalog.ensure_data_gitignore(output_dir)

    image_id = f"compressed_{uuid.uuid4().hex}"
    file_name = f"{image_id}.{file_ext}"
    output_path = output_dir / file_name
    output_path.write_bytes(output_bytes)

    return {
        "status": "success",
        "imageId": image_id,
        "fileName": file_name,
        "imageUrl": f"/api/upscale/images/{file_name}",
        "format": canonical_format,
        "originalFormat": original_format,
        "originalBytes": original_bytes,
        "compressedBytes": compressed_bytes,
        "savedBytes": saved_bytes,
        "savedPercent": saved_percent,
        "originalWidth": original_width,
        "originalHeight": original_height,
        "width": out_width,
        "height": out_height,
        "quality": quality_used,
        "metadataStripped": strip_metadata,
        "targetSizeKb": target_size_kb,
        "targetMet": target_met,
    }
