from __future__ import annotations

from dataclasses import dataclass
import os
from pathlib import Path
import platform
import shutil
from typing import Dict, List, Optional, Tuple


@dataclass(frozen=True)
class BrowserInfo:
    available: bool
    executable_path: Optional[str]
    browser_name: Optional[str]
    source: str  # "custom" | "auto" | "none"
    error: Optional[str] = None
    install_hint: Optional[str] = None

    def to_dict(self) -> Dict[str, object]:
        payload: Dict[str, object] = {
            "available": self.available,
            "executablePath": self.executable_path,
            "browserName": self.browser_name,
            "source": self.source,
        }
        if self.error:
            payload["error"] = self.error
        if self.install_hint:
            payload["installHint"] = self.install_hint
        return payload


def _infer_browser_name(executable_path: str) -> str:
    lower = Path(executable_path).name.lower()
    if "edge" in lower or "msedge" in lower:
        return "Microsoft Edge"
    if "brave" in lower:
        return "Brave"
    if "chromium" in lower:
        return "Chromium"
    if "chrome" in lower:
        return "Google Chrome"
    return Path(executable_path).stem or "Chromium Browser"


def _windows_candidates() -> List[Tuple[str, str]]:
    candidates: List[Tuple[str, str]] = []
    for cmd, label in (
        ("msedge", "Microsoft Edge"),
        ("chrome", "Google Chrome"),
        ("brave", "Brave"),
        ("chromium", "Chromium"),
    ):
        found = shutil.which(cmd)
        if found:
            candidates.append((found, label))

    roots = [
        os.environ.get("PROGRAMFILES"),
        os.environ.get("PROGRAMFILES(X86)"),
        os.environ.get("LOCALAPPDATA"),
    ]
    rel_paths = [
        (r"Microsoft\Edge\Application\msedge.exe", "Microsoft Edge"),
        (r"Google\Chrome\Application\chrome.exe", "Google Chrome"),
        (r"BraveSoftware\Brave-Browser\Application\brave.exe", "Brave"),
        (r"Chromium\Application\chrome.exe", "Chromium"),
    ]
    for root in roots:
        if not root:
            continue
        for rel, label in rel_paths:
            candidates.append((str(Path(root) / rel), label))
    return candidates


def _macos_candidates() -> List[Tuple[str, str]]:
    candidates: List[Tuple[str, str]] = [
        ("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "Google Chrome"),
        ("/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge", "Microsoft Edge"),
        ("/Applications/Brave Browser.app/Contents/MacOS/Brave Browser", "Brave"),
        ("/Applications/Chromium.app/Contents/MacOS/Chromium", "Chromium"),
    ]
    for cmd, label in (
        ("google-chrome", "Google Chrome"),
        ("chromium", "Chromium"),
        ("microsoft-edge", "Microsoft Edge"),
        ("brave-browser", "Brave"),
    ):
        found = shutil.which(cmd)
        if found:
            candidates.append((found, label))
    return candidates


def _linux_candidates() -> List[Tuple[str, str]]:
    candidates: List[Tuple[str, str]] = []
    for cmd, label in (
        ("google-chrome", "Google Chrome"),
        ("google-chrome-stable", "Google Chrome"),
        ("chromium", "Chromium"),
        ("chromium-browser", "Chromium"),
        ("microsoft-edge", "Microsoft Edge"),
        ("microsoft-edge-stable", "Microsoft Edge"),
        ("brave-browser", "Brave"),
    ):
        found = shutil.which(cmd)
        if found:
            candidates.append((found, label))
    return candidates


def _install_hint_for_platform(system_name: str) -> str:
    if system_name == "windows":
        return "Install Microsoft Edge or Google Chrome, or set a custom Chromium executable path in Settings -> General -> PDF Generation."
    if system_name == "darwin":
        return "Install Google Chrome, Microsoft Edge, or Chromium, or set a custom executable path in Settings -> General -> PDF Generation."
    return "Install Chromium or Google Chrome (e.g. 'sudo apt install chromium' or 'google-chrome-stable'), or set a custom executable path in Settings -> General -> PDF Generation."


def detect_chromium_browser(custom_path: Optional[str] = None) -> BrowserInfo:
    system_name = platform.system().lower()
    hint = _install_hint_for_platform(system_name)

    cleaned_custom = (custom_path or "").strip().strip('"').strip("'")
    if cleaned_custom:
        resolved_custom = Path(cleaned_custom).expanduser()
        if resolved_custom.is_file():
            return BrowserInfo(
                available=True,
                executable_path=str(resolved_custom.resolve()),
                browser_name=_infer_browser_name(str(resolved_custom)),
                source="custom",
            )
        # Also allow command names on PATH as custom overrides (e.g. "chromium")
        on_path = shutil.which(cleaned_custom)
        if on_path and Path(on_path).is_file():
            return BrowserInfo(
                available=True,
                executable_path=str(Path(on_path).resolve()),
                browser_name=_infer_browser_name(on_path),
                source="custom",
            )
        return BrowserInfo(
            available=False,
            executable_path=None,
            browser_name=None,
            source="custom",
            error=f"Custom browser executable not found: {cleaned_custom}",
            install_hint=hint,
        )

    if system_name == "windows":
        candidates = _windows_candidates()
    elif system_name == "darwin":
        candidates = _macos_candidates()
    else:
        candidates = _linux_candidates()

    seen = set()
    for path_str, label in candidates:
        if not path_str:
            continue
        norm = os.path.normcase(os.path.abspath(path_str))
        if norm in seen:
            continue
        seen.add(norm)
        path_obj = Path(path_str)
        if path_obj.is_file():
            return BrowserInfo(
                available=True,
                executable_path=str(path_obj.resolve()),
                browser_name=label,
                source="auto",
            )

    return BrowserInfo(
        available=False,
        executable_path=None,
        browser_name=None,
        source="none",
        error="No Chromium-based browser (Edge, Chrome, Brave, or Chromium) was found on this system.",
        install_hint=hint,
    )


def get_pdf_browser_status(custom_path: Optional[str] = None) -> Dict[str, object]:
    return detect_chromium_browser(custom_path=custom_path).to_dict()
