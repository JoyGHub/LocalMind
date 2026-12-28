from __future__ import annotations

import os
from pathlib import Path
import platform
import shutil
from typing import Callable, List, Optional

if __package__:
    from .base import SlicerInfo, SlicerProvider
    from . import registry
else:
    from base import SlicerInfo, SlicerProvider  # type: ignore
    import registry  # type: ignore


def _creality_candidates() -> List[str]:
    system_name = platform.system().lower()
    candidates: List[str] = []
    if system_name == "windows":
        found = shutil.which("CrealityPrint")
        if found:
            candidates.append(found)
        for env_key in ("PROGRAMFILES", "PROGRAMFILES(X86)", "LOCALAPPDATA"):
            root = os.environ.get(env_key)
            if not root:
                continue
            root_path = Path(root)
            for pattern in ("Creality Print*", "CrealityPrint*"):
                for folder in sorted(root_path.glob(pattern), reverse=True):
                    if folder.is_dir():
                        candidates.extend([
                            str(folder / "CrealityPrint.exe"),
                            str(folder / "Creality Print.exe"),
                        ])
    elif system_name == "darwin":
        candidates.extend([
            "/Applications/Creality Print.app",
            "/Applications/CrealityPrint.app",
            str(Path.home() / "Applications" / "Creality Print.app"),
        ])
    else:
        for cmd in ("creality-print", "CrealityPrint"):
            found = shutil.which(cmd)
            if found:
                candidates.append(found)
        home_apps = Path.home() / "Applications"
        if home_apps.is_dir():
            for entry in sorted(home_apps.glob("*Creality*Print*.AppImage"), reverse=True):
                candidates.append(str(entry))
    return candidates


def _cura_candidates() -> List[str]:
    system_name = platform.system().lower()
    candidates: List[str] = []
    if system_name == "windows":
        for cmd in ("UltiMaker-Cura", "Cura"):
            found = shutil.which(cmd)
            if found:
                candidates.append(found)
        for env_key in ("PROGRAMFILES", "PROGRAMFILES(X86)"):
            root = os.environ.get(env_key)
            if not root:
                continue
            root_path = Path(root)
            for pattern in ("UltiMaker Cura*", "Ultimaker Cura*"):
                for folder in sorted(root_path.glob(pattern), reverse=True):
                    if folder.is_dir():
                        candidates.extend([
                            str(folder / "UltiMaker-Cura.exe"),
                            str(folder / "UltiMaker Cura.exe"),
                            str(folder / "Cura.exe"),
                        ])
    elif system_name == "darwin":
        candidates.extend([
            "/Applications/UltiMaker Cura.app",
            "/Applications/Ultimaker Cura.app",
            str(Path.home() / "Applications" / "UltiMaker Cura.app"),
        ])
    else:
        for cmd in ("ultimaker-cura", "cura"):
            found = shutil.which(cmd)
            if found:
                candidates.append(found)
        home_apps = Path.home() / "Applications"
        if home_apps.is_dir():
            for entry in sorted(home_apps.glob("*Cura*.AppImage"), reverse=True):
                candidates.append(str(entry))
    return candidates


class GuiOnlySlicerProvider(SlicerProvider):
    supports_cli_slice = False
    supports_profile_index = False

    def __init__(
        self,
        slicer_id: str,
        display_name: str,
        dialect: str,
        candidate_fn: Callable[[], List[str]],
    ) -> None:
        self.slicer_id = slicer_id
        self.display_name = display_name
        self.dialect = dialect
        self._candidate_fn = candidate_fn

    def detect(
        self,
        custom_path: Optional[str] = None,
        flatpak_app_id: Optional[str] = None,
    ) -> SlicerInfo:
        _ = flatpak_app_id
        hint = registry.install_hint_for_slicer(self.slicer_id)
        if custom_path and custom_path.strip():
            resolved_exe, bundle = registry.validate_custom_slicer_path(
                custom_path, expected_slicer_id=self.slicer_id
            )
            if resolved_exe:
                sys_roots, user_roots = registry.discover_profile_roots(
                    self.slicer_id, executable_path=resolved_exe, app_bundle_path=bundle
                )
                return SlicerInfo(
                    id=self.slicer_id,
                    display_name=self.display_name,
                    available=True,
                    executable_path=resolved_exe,
                    version=registry.probe_slicer_version(resolved_exe, bundle, self.slicer_id),
                    source="custom",
                    dialect=self.dialect,
                    supports_cli_slice=False,
                    supports_profile_index=False,
                    profile_roots=[*sys_roots, *user_roots],
                    system_profile_roots=sys_roots,
                    user_profile_roots=user_roots,
                    app_bundle_path=bundle,
                )

        found = registry.find_first_existing_candidate(self._candidate_fn())
        if found:
            resolved_exe, bundle = found
            sys_roots, user_roots = registry.discover_profile_roots(
                self.slicer_id, executable_path=resolved_exe, app_bundle_path=bundle
            )
            return SlicerInfo(
                id=self.slicer_id,
                display_name=self.display_name,
                available=True,
                executable_path=resolved_exe,
                version=registry.probe_slicer_version(resolved_exe, bundle, self.slicer_id),
                source="auto",
                dialect=self.dialect,
                supports_cli_slice=False,
                supports_profile_index=False,
                profile_roots=[*sys_roots, *user_roots],
                system_profile_roots=sys_roots,
                user_profile_roots=user_roots,
                app_bundle_path=bundle,
            )

        return SlicerInfo(
            id=self.slicer_id,
            display_name=self.display_name,
            available=False,
            executable_path=None,
            version=None,
            source="none",
            dialect=self.dialect,
            supports_cli_slice=False,
            supports_profile_index=False,
            install_hint=hint,
        )


def create_creality_provider() -> GuiOnlySlicerProvider:
    return GuiOnlySlicerProvider(
        slicer_id="crealityprint",
        display_name="Creality Print",
        dialect="orca_bambu",
        candidate_fn=_creality_candidates,
    )


def create_cura_provider() -> GuiOnlySlicerProvider:
    return GuiOnlySlicerProvider(
        slicer_id="cura",
        display_name="UltiMaker Cura",
        dialect="cura",
        candidate_fn=_cura_candidates,
    )
