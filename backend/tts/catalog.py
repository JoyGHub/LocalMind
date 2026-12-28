import re
from pathlib import Path
from typing import Dict, List, Optional, Tuple


PROJECT_ROOT = Path(__file__).resolve().parents[2]
MODELS_DIR = PROJECT_ROOT / "models" / "tts"
HUGGINGFACE_BASE_URL = "https://huggingface.co/rhasspy/piper-voices/resolve/6992629d6fdfcf57cbf19cae34e747a532a390f6/"
SAFE_VOICE_ID_RE = re.compile(r"^[A-Za-z0-9._-]+$")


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
    # English (US)
    _voice_entry("en_US-hfc_female-medium", "HFC Female", "English (US)", "en_US", "Female", "Medium", "~60.3 MB", "en/en_US/hfc_female/medium"),
    _voice_entry("en_US-hfc_male-medium", "HFC Male", "English (US)", "en_US", "Male", "Medium", "~60.3 MB", "en/en_US/hfc_male/medium"),
    _voice_entry("en_US-amy-medium", "Amy", "English (US)", "en_US", "Female", "Medium", "~60.3 MB", "en/en_US/amy/medium"),
    _voice_entry("en_US-lessac-medium", "Lessac", "English (US)", "en_US", "Female", "Medium", "~60.3 MB", "en/en_US/lessac/medium"),
    _voice_entry("en_US-lessac-high", "Lessac High", "English (US)", "en_US", "Female", "High", "~108.6 MB", "en/en_US/lessac/high"),
    _voice_entry("en_US-ryan-medium", "Ryan", "English (US)", "en_US", "Male", "Medium", "~60.3 MB", "en/en_US/ryan/medium"),
    _voice_entry("en_US-ryan-high", "Ryan High", "English (US)", "en_US", "Male", "High", "~115.2 MB", "en/en_US/ryan/high"),
    _voice_entry("en_US-joe-medium", "Joe", "English (US)", "en_US", "Male", "Medium", "~60.3 MB", "en/en_US/joe/medium"),
    _voice_entry("en_US-kristin-medium", "Kristin", "English (US)", "en_US", "Female", "Medium", "~60.6 MB", "en/en_US/kristin/medium"),
    # English (GB)
    _voice_entry("en_GB-alba-medium", "Alba", "English (GB)", "en_GB", "Female", "Medium", "~60.3 MB", "en/en_GB/alba/medium"),
    _voice_entry("en_GB-alan-medium", "Alan", "English (GB)", "en_GB", "Male", "Medium", "~60.3 MB", "en/en_GB/alan/medium"),
    _voice_entry("en_GB-cori-medium", "Cori", "English (GB)", "en_GB", "Female", "Medium", "~60.3 MB", "en/en_GB/cori/medium"),
    _voice_entry("en_GB-cori-high", "Cori High", "English (GB)", "en_GB", "Female", "High", "~108.9 MB", "en/en_GB/cori/high"),
    _voice_entry("en_GB-jenny_dioco-medium", "Jenny", "English (GB)", "en_GB", "Female", "Medium", "~60.3 MB", "en/en_GB/jenny_dioco/medium"),
    _voice_entry("en_GB-northern_english_male-medium", "Northern Male", "English (GB)", "en_GB", "Male", "Medium", "~60.3 MB", "en/en_GB/northern_english_male/medium"),
    # Romanian
    _voice_entry("ro_RO-mihai-medium", "Mihai", "Romanian", "ro_RO", "Male", "Medium", "~60.3 MB", "ro/ro_RO/mihai/medium"),
    # Spanish
    _voice_entry("es_ES-davefx-medium", "Davefx", "Spanish (ES)", "es_ES", "Male", "Medium", "~60.3 MB", "es/es_ES/davefx/medium"),
    _voice_entry("es_MX-ald-medium", "Ald", "Spanish (MX)", "es_MX", "Male", "Medium", "~60.3 MB", "es/es_MX/ald/medium"),
    _voice_entry("es_MX-claude-high", "Claude High", "Spanish (MX)", "es_MX", "Male", "High", "~60.2 MB", "es/es_MX/claude/high"),
    # French
    _voice_entry("fr_FR-siwis-medium", "Siwis", "French", "fr_FR", "Female", "Medium", "~60.3 MB", "fr/fr_FR/siwis/medium"),
    _voice_entry("fr_FR-tom-medium", "Tom", "French", "fr_FR", "Male", "Medium", "~60.6 MB", "fr/fr_FR/tom/medium"),
    # German
    _voice_entry("de_DE-thorsten-medium", "Thorsten", "German", "de_DE", "Male", "Medium", "~60.3 MB", "de/de_DE/thorsten/medium"),
    _voice_entry("de_DE-thorsten-high", "Thorsten High", "German", "de_DE", "Male", "High", "~108.6 MB", "de/de_DE/thorsten/high"),
    _voice_entry("de_DE-kerstin-medium", "Kerstin", "German", "de_DE", "Female", "Medium", "~60.3 MB", "de/de_DE/kerstin/medium"),
    # Italian
    _voice_entry("it_IT-paola-medium", "Paola", "Italian", "it_IT", "Female", "Medium", "~60.3 MB", "it/it_IT/paola/medium"),
    _voice_entry("it_IT-serena-medium", "Serena", "Italian", "it_IT", "Female", "Medium", "~60.6 MB", "it/it_IT/serena/medium"),
    _voice_entry("it_IT-serena-high", "Serena High", "Italian", "it_IT", "Female", "High", "~108.9 MB", "it/it_IT/serena/high"),
    # Portuguese (BR)
    _voice_entry("pt_BR-faber-medium", "Faber", "Portuguese (BR)", "pt_BR", "Male", "Medium", "~60.3 MB", "pt/pt_BR/faber/medium"),
    _voice_entry("pt_BR-cadu-medium", "Cadu", "Portuguese (BR)", "pt_BR", "Male", "Medium", "~60.3 MB", "pt/pt_BR/cadu/medium"),
    # Dutch
    _voice_entry("nl_NL-pim-medium", "Pim", "Dutch", "nl_NL", "Male", "Medium", "~60.3 MB", "nl/nl_NL/pim/medium"),
    # Polish
    _voice_entry("pl_PL-gosia-medium", "Gosia", "Polish", "pl_PL", "Female", "Medium", "~60.3 MB", "pl/pl_PL/gosia/medium"),
    _voice_entry("pl_PL-darkman-medium", "Darkman", "Polish", "pl_PL", "Male", "Medium", "~60.3 MB", "pl/pl_PL/darkman/medium"),
    # Russian
    _voice_entry("ru_RU-irina-medium", "Irina", "Russian", "ru_RU", "Female", "Medium", "~60.3 MB", "ru/ru_RU/irina/medium"),
    _voice_entry("ru_RU-dmitri-medium", "Dmitri", "Russian", "ru_RU", "Male", "Medium", "~60.3 MB", "ru/ru_RU/dmitri/medium"),
    # Ukrainian
    _voice_entry("uk_UA-lada-medium", "Lada", "Ukrainian", "uk_UA", "Female", "Medium", "~60.3 MB", "uk/uk_UA/lada/medium"),
    _voice_entry("uk_UA-tetiana-high", "Tetiana High", "Ukrainian", "uk_UA", "Female", "High", "~108.9 MB", "uk/uk_UA/tetiana/high"),
    # Turkish
    _voice_entry("tr_TR-dfki-medium", "DFKI", "Turkish", "tr_TR", "Male", "Medium", "~60.3 MB", "tr/tr_TR/dfki/medium"),
    # Swedish
    _voice_entry("sv_SE-alma-medium", "Alma", "Swedish", "sv_SE", "Female", "Medium", "~60.5 MB", "sv/sv_SE/alma/medium"),
    # Greek
    _voice_entry("el_GR-rapunzelina-medium", "Rapunzelina", "Greek", "el_GR", "Female", "Medium", "~60.3 MB", "el/el_GR/rapunzelina/medium"),
    # Hungarian
    _voice_entry("hu_HU-anna-medium", "Anna", "Hungarian", "hu_HU", "Female", "Medium", "~60.3 MB", "hu/hu_HU/anna/medium"),
    _voice_entry("hu_HU-imre-medium", "Imre", "Hungarian", "hu_HU", "Male", "Medium", "~60.3 MB", "hu/hu_HU/imre/medium"),
    # Czech
    _voice_entry("cs_CZ-jirka-medium", "Jirka", "Czech", "cs_CZ", "Male", "Medium", "~60.3 MB", "cs/cs_CZ/jirka/medium"),
    # Bulgarian
    _voice_entry("bg_BG-dimitar-medium", "Dimitar", "Bulgarian", "bg_BG", "Male", "Medium", "~60.3 MB", "bg/bg_BG/dimitar/medium"),
    # Chinese
    _voice_entry("zh_CN-huayan-medium", "Huayan", "Chinese (CN)", "zh_CN", "Female", "Medium", "~60.3 MB", "zh/zh_CN/huayan/medium"),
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


def _find_first_installed_voice() -> Optional[Tuple[str, Path]]:
    models_root = MODELS_DIR.resolve()
    for voice in CATALOG_VOICES:
        voice_id = voice["id"]
        raw_onnx = MODELS_DIR / f"{voice_id}.onnx"
        raw_json = MODELS_DIR / f"{voice_id}.onnx.json"
        if raw_onnx.is_symlink() or raw_json.is_symlink():
            continue
        onnx_path = raw_onnx.resolve()
        json_path = raw_json.resolve()
        if (
            onnx_path.parent == models_root
            and json_path.parent == models_root
            and onnx_path.is_file()
            and onnx_path.stat().st_size > 0
            and json_path.is_file()
            and json_path.stat().st_size > 0
        ):
            return voice_id, onnx_path

    for raw_onnx in sorted(MODELS_DIR.glob("*.onnx")):
        stem = raw_onnx.stem
        if not is_safe_voice_id(stem):
            continue
        raw_json = MODELS_DIR / f"{stem}.onnx.json"
        if raw_onnx.is_symlink() or raw_json.is_symlink():
            continue
        onnx_path = raw_onnx.resolve()
        json_path = raw_json.resolve()
        if (
            onnx_path.parent == models_root
            and json_path.parent == models_root
            and onnx_path.is_file()
            and onnx_path.stat().st_size > 0
            and json_path.is_file()
            and json_path.stat().st_size > 0
        ):
            return stem, onnx_path

    return None


def is_safe_voice_id(voice_id: Optional[str]) -> bool:
    if not isinstance(voice_id, str):
        return False
    cleaned = voice_id.strip()
    if not cleaned or cleaned in {".", ".."} or ".." in cleaned:
        return False
    return SAFE_VOICE_ID_RE.fullmatch(cleaned) is not None


def resolve_voice_model_path(voice_id: Optional[str]) -> Tuple[str, Path]:
    ensure_models_dir()

    if voice_id:
        cleaned = voice_id.strip()
        if is_safe_voice_id(cleaned):
            models_root = MODELS_DIR.resolve()
            raw_user_onnx = MODELS_DIR / f"{cleaned}.onnx"
            raw_user_json = MODELS_DIR / f"{cleaned}.onnx.json"
            if not raw_user_onnx.is_symlink() and not raw_user_json.is_symlink():
                user_onnx = raw_user_onnx.resolve()
                user_json = raw_user_json.resolve()
                if (
                    user_onnx.parent == models_root
                    and user_json.parent == models_root
                    and user_onnx.is_file()
                    and user_onnx.stat().st_size > 0
                    and user_json.is_file()
                    and user_json.stat().st_size > 0
                ):
                    return cleaned, user_onnx

    fallback = _find_first_installed_voice()
    if fallback is not None:
        return fallback
    raise ValueError("No Piper TTS voice installed. Install a voice in Settings → Text to Speech.")


def catalog_with_disk_status() -> List[Dict]:
    ensure_models_dir()
    catalog_ids = {voice["id"] for voice in CATALOG_VOICES}
    entries: List[Dict] = []

    for voice in CATALOG_VOICES:
        voice_id = voice["id"]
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
            "installed": installed,
        })

    # Include any custom <name>.onnx + <name>.onnx.json pairs manually placed in models/tts/
    for onnx_path in sorted(MODELS_DIR.glob("*.onnx")):
        stem = onnx_path.stem
        if stem in catalog_ids:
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
            "installed": True,
        })

    return entries
