from pathlib import Path
from typing import Dict, List, Optional, Tuple


PROJECT_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_MODEL_DIR = PROJECT_ROOT / "backend" / "default_voice_model"
MODELS_DIR = PROJECT_ROOT / "models" / "tts"
HUGGINGFACE_BASE_URL = "https://huggingface.co/rhasspy/piper-voices/resolve/main/"
FALLBACK_BUILT_IN_VOICE_ID = "en_US-hfc_female-medium"


def _voice_entry(
    voice_id: str,
    name: str,
    language: str,
    locale: str,
    gender: str,
    quality: str,
    estimated_size: str,
    hf_rel_dir: str,
) -> Dict:
    onnx_filename = f"{voice_id}.onnx"
    json_filename = f"{voice_id}.onnx.json"
    return {
        "id": voice_id,
        "name": name,
        "language": language,
        "locale": locale,
        "gender": gender,
        "quality": quality,
        "sizeLabel": estimated_size,
        "files": [
            {
                "filename": onnx_filename,
                "url": f"{HUGGINGFACE_BASE_URL}{hf_rel_dir}/{onnx_filename}",
            },
            {
                "filename": json_filename,
                "url": f"{HUGGINGFACE_BASE_URL}{hf_rel_dir}/{json_filename}",
            },
        ],
    }


CATALOG_VOICES: List[Dict] = [
    _voice_entry(
        "en_US-hfc_female-medium",
        "HFC Female",
        "English (US)",
        "en_US",
        "Female",
        "Medium",
        "~63.2 MB",
        "en/en_US/hfc_female/medium",
    ),
    _voice_entry(
        "en_US-amy-medium",
        "Amy",
        "English (US)",
        "en_US",
        "Female",
        "Medium",
        "~63.2 MB",
        "en/en_US/amy/medium",
    ),
    _voice_entry(
        "en_US-lessac-medium",
        "Lessac",
        "English (US)",
        "en_US",
        "Female",
        "Medium",
        "~63.2 MB",
        "en/en_US/lessac/medium",
    ),
    _voice_entry(
        "en_US-ryan-medium",
        "Ryan",
        "English (US)",
        "en_US",
        "Male",
        "Medium",
        "~63.2 MB",
        "en/en_US/ryan/medium",
    ),
    _voice_entry(
        "en_GB-alba-medium",
        "Alba",
        "English (GB)",
        "en_GB",
        "Female",
        "Medium",
        "~63.2 MB",
        "en/en_GB/alba/medium",
    ),
    _voice_entry(
        "en_GB-alan-medium",
        "Alan",
        "English (GB)",
        "en_GB",
        "Male",
        "Medium",
        "~63.2 MB",
        "en/en_GB/alan/medium",
    ),
    _voice_entry(
        "ro_RO-irina-medium",
        "Irina",
        "Romanian",
        "ro_RO",
        "Female",
        "Medium",
        "~63.2 MB",
        "ro/ro_RO/irina/medium",
    ),
    _voice_entry(
        "ro_RO-mihai-medium",
        "Mihai",
        "Romanian",
        "ro_RO",
        "Male",
        "Medium",
        "~63.2 MB",
        "ro/ro_RO/mihai/medium",
    ),
    _voice_entry(
        "es_ES-davefx-medium",
        "Davefx",
        "Spanish (ES)",
        "es_ES",
        "Male",
        "Medium",
        "~63.2 MB",
        "es/es_ES/davefx/medium",
    ),
    _voice_entry(
        "fr_FR-siwis-medium",
        "Siwis",
        "French",
        "fr_FR",
        "Female",
        "Medium",
        "~63.2 MB",
        "fr/fr_FR/siwis/medium",
    ),
    _voice_entry(
        "de_DE-thorsten-medium",
        "Thorsten",
        "German",
        "de_DE",
        "Male",
        "Medium",
        "~63.2 MB",
        "de/de_DE/thorsten/medium",
    ),
]


def ensure_models_dir() -> Path:
    MODELS_DIR.mkdir(parents=True, exist_ok=True)
    return MODELS_DIR


def format_size(size_bytes: int) -> str:
    value = float(size_bytes)
    for unit in ("B", "KB", "MB", "GB", "TB"):
        if value < 1024 or unit == "TB":
            return f"{value:.1f} {unit}".replace(".0 ", " ")
        value /= 1024
    return f"{size_bytes} B"


def _has_valid_pair(directory: Path, voice_id: str) -> bool:
    onnx_path = directory / f"{voice_id}.onnx"
    json_path = directory / f"{voice_id}.onnx.json"
    return (
        onnx_path.is_file()
        and onnx_path.stat().st_size > 0
        and json_path.is_file()
        and json_path.stat().st_size > 0
    )


def _pair_size_bytes(directory: Path, voice_id: str) -> int:
    onnx_path = directory / f"{voice_id}.onnx"
    json_path = directory / f"{voice_id}.onnx.json"
    total = 0
    if onnx_path.is_file():
        total += onnx_path.stat().st_size
    if json_path.is_file():
        total += json_path.stat().st_size
    return total


def get_built_in_voice_id() -> str:
    if DEFAULT_MODEL_DIR.exists():
        for onnx_file in sorted(DEFAULT_MODEL_DIR.glob("*.onnx")):
            if onnx_file.is_file() and onnx_file.stat().st_size > 0:
                return onnx_file.stem
    return FALLBACK_BUILT_IN_VOICE_ID


def get_built_in_voice_path() -> Optional[Path]:
    voice_id = get_built_in_voice_id()
    candidate = DEFAULT_MODEL_DIR / f"{voice_id}.onnx"
    if candidate.is_file() and candidate.stat().st_size > 0:
        return candidate
    return None


def resolve_voice_model_path(voice_id: Optional[str]) -> Tuple[str, Path]:
    ensure_models_dir()
    built_in_id = get_built_in_voice_id()

    if voice_id:
        cleaned = voice_id.strip()
        if cleaned and "/" not in cleaned and "\\" not in cleaned and ".." not in cleaned:
            user_onnx = MODELS_DIR / f"{cleaned}.onnx"
            user_json = MODELS_DIR / f"{cleaned}.onnx.json"
            if (
                user_onnx.is_file()
                and user_onnx.stat().st_size > 0
                and user_json.is_file()
                and user_json.stat().st_size > 0
            ):
                return cleaned, user_onnx

            default_onnx = DEFAULT_MODEL_DIR / f"{cleaned}.onnx"
            if default_onnx.is_file() and default_onnx.stat().st_size > 0:
                return cleaned, default_onnx

    built_in_path = get_built_in_voice_path()
    if built_in_path is None:
        raise ValueError("No built-in Piper voice model found on disk.")
    return built_in_id, built_in_path


def catalog_with_disk_status() -> List[Dict]:
    ensure_models_dir()
    built_in_id = get_built_in_voice_id()
    catalog_ids = {voice["id"] for voice in CATALOG_VOICES}
    entries: List[Dict] = []

    for voice in CATALOG_VOICES:
        voice_id = voice["id"]
        is_built_in = voice_id == built_in_id
        if is_built_in:
            installed = (DEFAULT_MODEL_DIR / f"{voice_id}.onnx").is_file()
            size_bytes = _pair_size_bytes(DEFAULT_MODEL_DIR, voice_id) if installed else 0
        else:
            installed = _has_valid_pair(MODELS_DIR, voice_id)
            size_bytes = _pair_size_bytes(MODELS_DIR, voice_id) if installed else 0

        entries.append({
            "id": voice_id,
            "name": voice["name"],
            "language": voice["language"],
            "locale": voice["locale"],
            "gender": voice["gender"],
            "quality": voice["quality"],
            "sizeLabel": format_size(size_bytes) if installed and size_bytes > 0 else voice["sizeLabel"],
            "builtIn": is_built_in,
            "installed": installed,
        })

    # Include any custom <name>.onnx + <name>.onnx.json pairs manually placed in models/tts/
    for onnx_path in sorted(MODELS_DIR.glob("*.onnx")):
        stem = onnx_path.stem
        if stem in catalog_ids or stem == built_in_id:
            continue
        if not _has_valid_pair(MODELS_DIR, stem):
            continue
        size_bytes = _pair_size_bytes(MODELS_DIR, stem)
        entries.append({
            "id": stem,
            "name": stem,
            "language": "Custom",
            "locale": "",
            "gender": "Unknown",
            "quality": "Custom",
            "sizeLabel": format_size(size_bytes),
            "builtIn": False,
            "installed": True,
        })

    return entries
