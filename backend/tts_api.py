import asyncio
from contextlib import asynccontextmanager
import hashlib
import os
from pathlib import Path
import time
from typing import Optional
import wave

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse

from backend.core.http_security import (
    CORS_ALLOWED_HEADERS,
    CORS_ALLOWED_METHODS,
    LOCAL_ORIGIN_REGEX,
    validate_local_request,
)
from backend.speech.stt import stt_router
from backend.speech.tts import tts_router
from backend.speech.tts.catalog import resolve_voice_model_path
from backend.speech.tts.voice_manager import get_piper_voice


BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = BASE_DIR / "data"
CACHE_DIR = DATA_DIR / "tts_cache"
TMP_DIR = DATA_DIR / "tmp"
MAX_CHARS = 5000

for d in (CACHE_DIR, TMP_DIR):
    d.mkdir(parents=True, exist_ok=True)

inflight: dict[str, asyncio.Future] = {}


def cleanup_cache(max_age_seconds: int = 86400 * 1):
    """Deletes old cached audio files to free up disk space."""
    now = time.time()
    if not CACHE_DIR.exists():
        return

    for file_path in CACHE_DIR.glob("*.wav"):
        try:
            if now - file_path.stat().st_mtime > max_age_seconds:
                file_path.unlink()
        except Exception as e:
            print(f"Failed to delete old cache file {file_path}: {e}")


@asynccontextmanager
async def lifespan(app: FastAPI):
    cleanup_cache()
    yield


app = FastAPI(title="LocalMind Speech API (Piper TTS & faster-whisper STT)", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origin_regex=LOCAL_ORIGIN_REGEX,
    allow_credentials=False,
    allow_methods=CORS_ALLOWED_METHODS,
    allow_headers=CORS_ALLOWED_HEADERS,
)


@app.middleware("http")
async def enforce_local_http_security(request: Request, call_next):
    allowed, reason = validate_local_request(
        method=request.method,
        headers=request.headers,
        host=request.headers.get("host"),
        path=request.url.path,
    )
    if not allowed:
        return JSONResponse(status_code=403, content={"detail": reason or "Request forbidden."})
    return await call_next(request)


app.include_router(tts_router)
app.include_router(stt_router)


def sanitize(text: str) -> str:
    return "".join(c if c >= " " else " " for c in text).strip()[:MAX_CHARS]


def text_hash(text: str, voice: str) -> str:
    h = hashlib.sha256()
    h.update(text.encode("utf-8"))
    h.update(voice.encode("utf-8"))
    return h.hexdigest()


def run_piper(text: str, voice_id: str, model_path: Path, out_path: str):
    TMP_DIR.mkdir(parents=True, exist_ok=True)
    tmp_path = str(TMP_DIR / (Path(out_path).name + ".tmp"))

    try:
        piper_voice = get_piper_voice(voice_id, model_path)

        with wave.open(tmp_path, "wb") as wav_file:
            piper_voice.synthesize_wav(text, wav_file)

        os.replace(tmp_path, out_path)
        return out_path
    except Exception as e:
        raise RuntimeError(f"Piper failed: {str(e)}")


async def synthesize(text: str, voice: Optional[str] = None) -> str:
    clean = sanitize(text)
    if not clean:
        raise ValueError("Empty text after sanitization.")

    resolved_voice_id, model_path = resolve_voice_model_path(voice)
    key = text_hash(clean, resolved_voice_id)
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    cached_path = str(CACHE_DIR / f"{key}.wav")

    if os.path.exists(cached_path):
        return cached_path

    if key in inflight:
        return await inflight[key]

    loop = asyncio.get_running_loop()
    future = loop.run_in_executor(None, run_piper, clean, resolved_voice_id, model_path, cached_path)
    inflight[key] = future

    try:
        out = await future
    finally:
        inflight.pop(key, None)
    return out


@app.get("/health")
def health():
    return {"status": "ok"}


@app.get("/tts")
async def tts_endpoint(
    text: str = Query(...),
    voice: Optional[str] = Query(None),
    voiceId: Optional[str] = Query(None),
):
    try:
        wav_path = await synthesize(text, voice or voiceId)
        return FileResponse(wav_path, media_type="audio/wav")
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
