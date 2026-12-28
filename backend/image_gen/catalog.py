from pathlib import Path
from typing import Dict, Iterable, List

from backend.image_gen.storage import DEFAULT_MODELS_DIR, PROJECT_ROOT, get_models_dir


MODELS_DIR = DEFAULT_MODELS_DIR
MODEL_EXTENSIONS = {".safetensors", ".gguf", ".ckpt"}


def _active_models_dir() -> Path:
    if MODELS_DIR != DEFAULT_MODELS_DIR:
        return MODELS_DIR
    return get_models_dir()


REF_EDIT_NAME_TOKENS = ("kontext", "klein", "flux2", "flux-2", "image-edit", "qwen-image-edit")


def supports_ref_edit_name(name: str) -> bool:
    lower = name.lower()
    return any(token in lower for token in REF_EDIT_NAME_TOKENS)


CATALOG_MODELS: List[Dict] = [
    {
        "id": "sd-turbo",
        "name": "SD Turbo",
        "family": "Stable Diffusion",
        "description": "Fast single-step and few-step image generation.",
        "minVramGb": 4,
        "sizeLabel": "2-4 GB",
        "estimatedSizeBytes": 3_500_000_000,
        "tags": ["Turbo", "Fast"],
        "supportsText2Img": True,
        "supportsImg2Img": True,
        "supportsRefEdit": False,
        "defaultSteps": 4,
        "defaultCfg": 1.0,
        "defaultResolution": "512x512",
        "files": [
            {
                "subdir": "checkpoints",
                "filename": "sd_turbo.safetensors",
                "url": "https://huggingface.co/stabilityai/sd-turbo/resolve/b261bac6fd2cf515557d5d0707481eafa0485ec2/sd_turbo.safetensors",
            },
        ],
    },
    {
        "id": "sdxl-turbo",
        "name": "SDXL Turbo",
        "family": "SDXL",
        "description": "Fast SDXL 1.0 generation optimized for a small step count.",
        "minVramGb": 6,
        "sizeLabel": "6-7 GB",
        "estimatedSizeBytes": 7_000_000_000,
        "tags": ["Turbo", "SDXL"],
        "supportsText2Img": True,
        "supportsImg2Img": True,
        "supportsRefEdit": False,
        "defaultSteps": 4,
        "defaultCfg": 1.0,
        "defaultResolution": "1024x1024",
        "files": [
            {
                "subdir": "checkpoints",
                "filename": "sd_xl_turbo_1.0_fp16.safetensors",
                "url": "https://huggingface.co/stabilityai/sdxl-turbo/resolve/71153311d3dbb46851df1931d3ca6e939de83304/sd_xl_turbo_1.0_fp16.safetensors",
            },
        ],
    },
    {
        "id": "flux2-klein-4b",
        "name": "FLUX.2 Klein 4B",
        "family": "FLUX.2",
        "description": "Compact FLUX.2 Klein model for efficient text-to-image and reference-image editing.",
        "minVramGb": 8,
        "sizeLabel": "10-11 GB",
        "estimatedSizeBytes": 10_850_000_000,
        "tags": ["FLUX", "Klein", "Text-to-Image", "Image Editing"],
        "supportsText2Img": True,
        "supportsImg2Img": True,
        "supportsRefEdit": True,
        "defaultSteps": 20,
        "defaultCfg": 3.5,
        "defaultResolution": "1024x1024",
        "files": [
            {
                "subdir": "diffusion_models",
                "filename": "flux-2-klein-4b-Q4_0.gguf",
                "url": "https://huggingface.co/leejet/FLUX.2-klein-4B-GGUF/resolve/3b1f5a9dc3abb32238b053aeb3d823c30afdacbd/flux-2-klein-4b-Q4_0.gguf",
            },
            {
                "subdir": "vae",
                "filename": "flux2-vae.safetensors",
                "url": "https://huggingface.co/Comfy-Org/Flux-2-Klein-4B/resolve/5b3abca5c0dc1ecd4eaf3340868d09063fc1c965/split_files/vae/flux2-vae.safetensors",
            },
            {
                "subdir": "text_encoders",
                "filename": "qwen_3_4b.safetensors",
                "url": "https://huggingface.co/Comfy-Org/Flux-2-Klein-4B/resolve/5b3abca5c0dc1ecd4eaf3340868d09063fc1c965/split_files/text_encoders/qwen_3_4b.safetensors",
            },
        ],
    },
    {
        "id": "z-image-turbo",
        "name": "Z-Image Turbo",
        "family": "Z-Image",
        "description": "Turbo image generation with strong prompt adherence (Q4_K).",
        "minVramGb": 8,
        "sizeLabel": "11-12 GB",
        "estimatedSizeBytes": 12_250_000_000,
        "tags": ["Turbo", "Photorealistic"],
        "supportsText2Img": True,
        "supportsImg2Img": True,
        "supportsRefEdit": False,
        "defaultSteps": 9,
        "defaultCfg": 1.0,
        "defaultResolution": "1024x1024",
        "files": [
            {
                "subdir": "diffusion_models",
                "filename": "z_image_turbo-Q4_K.gguf",
                "url": "https://huggingface.co/leejet/Z-Image-Turbo-GGUF/resolve/c61c0e422dc8b541b7548cf33a4ef8302b0f8085/z_image_turbo-Q4_K.gguf",
            },
            {
                "subdir": "vae",
                "filename": "ae.safetensors",
                "url": "https://huggingface.co/Comfy-Org/z_image_turbo/resolve/6fc90a3b1b653e935a0d175e260736de25b84df5/split_files/vae/ae.safetensors",
            },
            {
                "subdir": "text_encoders",
                "filename": "qwen_3_4b.safetensors",
                "url": "https://huggingface.co/Comfy-Org/z_image_turbo/resolve/6fc90a3b1b653e935a0d175e260736de25b84df5/split_files/text_encoders/qwen_3_4b.safetensors",
            },
        ],
    },
    {
        "id": "flux1-schnell",
        "name": "FLUX.1 Schnell",
        "family": "FLUX",
        "description": "FLUX.1 fast-distilled model for quick high-quality generations.",
        "minVramGb": 12,
        "sizeLabel": "12 GB",
        "estimatedSizeBytes": 12_000_000_000,
        "tags": ["FLUX", "Schnell", "Fast"],
        "supportsText2Img": True,
        "supportsImg2Img": True,
        "supportsRefEdit": False,
        "defaultSteps": 4,
        "defaultCfg": 1.0,
        "defaultResolution": "1024x1024",
        "files": [
            {
                "subdir": "diffusion_models",
                "filename": "flux1-schnell-Q4_K_S.gguf",
                "url": "https://huggingface.co/city96/FLUX.1-schnell-gguf/resolve/f495746ed9c5efcf4661f53ef05401dceadc17d2/flux1-schnell-Q4_K_S.gguf",
            },
            {
                "subdir": "vae",
                "filename": "ae.safetensors",
                "url": "https://huggingface.co/Comfy-Org/z_image_turbo/resolve/6fc90a3b1b653e935a0d175e260736de25b84df5/split_files/vae/ae.safetensors",
            },
            {
                "subdir": "text_encoders",
                "filename": "clip_l.safetensors",
                "url": "https://huggingface.co/comfyanonymous/flux_text_encoders/resolve/6af2a98e3f615bdfa612fbd85da93d1ed5f69ef5/clip_l.safetensors",
            },
            {
                "subdir": "text_encoders",
                "filename": "t5xxl_fp8_e4m3fn.safetensors",
                "url": "https://huggingface.co/comfyanonymous/flux_text_encoders/resolve/6af2a98e3f615bdfa612fbd85da93d1ed5f69ef5/t5xxl_fp8_e4m3fn.safetensors",
            },
        ],
    },
    {
        "id": "qwen-image-2.1",
        "name": "Qwen-Image",
        "family": "Qwen",
        "description": "High-quality text-to-image model (Qwen-Image 1.0, Q4_K_M).",
        "minVramGb": 16,
        "sizeLabel": "20 GB",
        "estimatedSizeBytes": 20_000_000_000,
        "tags": ["Qwen", "High Quality"],
        "supportsText2Img": True,
        "supportsImg2Img": True,
        "supportsRefEdit": False,
        "defaultSteps": 20,
        "defaultCfg": 4.0,
        "defaultResolution": "1024x1024",
        "files": [
            {
                "subdir": "diffusion_models",
                "filename": "qwen-image-Q4_K_M.gguf",
                "url": "https://huggingface.co/city96/Qwen-Image-gguf/resolve/e77babc55af111419e1714a7a0a848b9cac25db7/qwen-image-Q4_K_M.gguf",
            },
            {
                "subdir": "vae",
                "filename": "qwen_image_vae.safetensors",
                "url": "https://huggingface.co/Comfy-Org/Qwen-Image_ComfyUI/resolve/1f12b17be14c89b026c51a91d67c32f84bb047bc/split_files/vae/qwen_image_vae.safetensors",
            },
            {
                "subdir": "text_encoders",
                "filename": "qwen_2.5_vl_7b_fp8_scaled.safetensors",
                "url": "https://huggingface.co/Comfy-Org/Qwen-Image_ComfyUI/resolve/1f12b17be14c89b026c51a91d67c32f84bb047bc/split_files/text_encoders/qwen_2.5_vl_7b_fp8_scaled.safetensors",
            },
        ],
    },
]


def ensure_model_dirs() -> Path:
    models_dir = _active_models_dir()
    for directory in ("checkpoints", "diffusion_models", "text_encoders", "vae"):
        (models_dir / directory).mkdir(parents=True, exist_ok=True)
    models_dir.mkdir(parents=True, exist_ok=True)
    return models_dir


def iter_weight_files(create_dirs: bool = True) -> Iterable[Path]:
    models_dir = ensure_model_dirs() if create_dirs else _active_models_dir()
    if not models_dir.is_dir():
        return
    for path in models_dir.rglob("*"):
        if path.is_file() and path.suffix.lower() in MODEL_EXTENSIONS:
            yield path


def format_size(size_bytes: int) -> str:
    for unit in ("B", "KB", "MB", "GB", "TB"):
        if size_bytes < 1024 or unit == "TB":
            return f"{size_bytes:.1f} {unit}".replace(".0 ", " ")
        size_bytes /= 1024


def _format_weight_ref(path: Path) -> str:
    try:
        return str(path.relative_to(PROJECT_ROOT).as_posix())
    except ValueError:
        return str(path.as_posix())


def catalog_with_disk_status(create_dirs: bool = True) -> List[Dict]:
    models_dir = ensure_model_dirs() if create_dirs else _active_models_dir()
    weight_files = list(iter_weight_files(create_dirs=create_dirs))
    model_entries: List[Dict] = []

    for catalog_model in CATALOG_MODELS:
        artifact_paths = [
            models_dir / artifact["subdir"] / artifact["filename"]
            for artifact in catalog_model["files"]
        ]
        installed = all(
            path.is_file() and path.stat().st_size > 0
            for path in artifact_paths
        )
        entry = {
            **catalog_model,
            "installed": installed,
            "isCustom": False,
        }
        if installed and artifact_paths:
            entry["localPath"] = str(artifact_paths[0].resolve())
        model_entries.append(entry)

    for path in weight_files:
        stem = path.stem
        if any(
            path == models_dir / artifact["subdir"] / artifact["filename"]
            for model in CATALOG_MODELS
            for artifact in model["files"]
        ):
            continue
        size_bytes = path.stat().st_size
        model_entries.append({
            "id": f"custom:{path.name}",
            "name": stem,
            "family": "Custom",
            "description": f"Custom local weight ({path.suffix.lower().lstrip('.')}).",
            "minVramGb": 0,
            "sizeLabel": format_size(size_bytes),
            "estimatedSizeBytes": size_bytes,
            "tags": ["Custom", "Local"],
            "supportsText2Img": True,
            "supportsImg2Img": True,
            "supportsRefEdit": supports_ref_edit_name(stem),
            "defaultSteps": 20,
            "defaultCfg": 7.0,
            "defaultResolution": "1024x1024",
            "files": [_format_weight_ref(path)],
            "localPath": str(path.resolve()),
            "installed": True,
            "isCustom": True,
        })

    return model_entries
