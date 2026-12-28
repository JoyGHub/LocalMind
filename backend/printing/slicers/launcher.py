from __future__ import annotations

from pathlib import Path
import platform
import shutil
import subprocess
from typing import Any, Dict, Optional

from backend.files import storage

if __package__:
    from . import registry
else:
    import registry  # type: ignore


def open_file_in_slicer(
    file_ref: str,
    slicer_id: Optional[str] = None,
    custom_path: Optional[str] = None,
    flatpak_app_id: Optional[str] = None,
) -> Dict[str, Any]:
    """Launch the user's desktop slicer detached with a staged 3D model path."""
    if not isinstance(file_ref, str) or not file_ref.strip():
        raise ValueError("file_ref is required.")

    model_path = storage.resolve_staged_file_path(file_ref)
    ext = storage.get_file_extension(model_path.name)
    if ext not in storage.MODEL_3D_EXTENSIONS:
        raise ValueError(f"Unsupported 3D model format: .{ext}.")

    provider, info = registry.resolve_active_slicer(
        slicer_id=slicer_id,
        custom_path=custom_path,
        flatpak_app_id=flatpak_app_id,
        require_cli=False,
    )
    if provider is None or info is None or not info.available:
        hint = info.install_hint if info and info.install_hint else registry.install_hint_for_slicer(slicer_id or "orcaslicer")
        raise FileNotFoundError(hint)

    system_name = platform.system().lower()
    if info.flatpak_app_id and not info.executable_path:
        validated_fp = registry.validate_flatpak_app_id(info.flatpak_app_id)
        if not validated_fp:
            raise ValueError("Invalid Flatpak app ID.")
        flatpak_bin = shutil.which("flatpak") or "flatpak"
        subprocess.Popen(
            [flatpak_bin, "run", validated_fp, str(model_path)],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            shell=False,
            close_fds=True,
            start_new_session=True,
        )
    else:
        if not info.executable_path:
            raise FileNotFoundError(f"{info.display_name} executable path is unavailable.")
        exe_path = Path(info.executable_path).resolve(strict=True)
        if not exe_path.is_file() or not registry.is_allowed_slicer_filename(exe_path.name):
            raise ValueError("Resolved slicer executable failed security validation.")

        if system_name == "windows":
            flags = getattr(subprocess, "DETACHED_PROCESS", 0) | getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0)
            subprocess.Popen(
                [str(exe_path), str(model_path)],
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                shell=False,
                close_fds=True,
                creationflags=flags,
            )
        elif system_name == "darwin" and info.app_bundle_path:
            subprocess.Popen(
                ["open", "-a", info.app_bundle_path, str(model_path)],
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                shell=False,
                close_fds=True,
                start_new_session=True,
            )
        else:
            subprocess.Popen(
                [str(exe_path), str(model_path)],
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                shell=False,
                close_fds=True,
                start_new_session=True,
            )

    return {
        "status": "success",
        "launched": True,
        "slicerId": info.id,
        "slicerName": info.display_name,
        "fileName": model_path.name,
    }
