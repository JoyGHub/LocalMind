import asyncio
import hashlib
import json
import os
import logging
import wave
import time
import uuid
from pathlib import Path
from typing import Optional
from fastapi import Body, FastAPI, File, Form, HTTPException, Query, Request, Response, UploadFile
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
from contextlib import asynccontextmanager

if __package__:
    from .http_security import (
        CORS_ALLOWED_HEADERS,
        CORS_ALLOWED_METHODS,
        LOCAL_ORIGIN_REGEX,
        validate_local_request,
    )
    from .tts import tts_router
    from .tts.catalog import resolve_voice_model_path
    from .tts.voice_manager import get_piper_voice
    from .whisper_stt import whisper_manager
else:
    from http_security import (
        CORS_ALLOWED_HEADERS,
        CORS_ALLOWED_METHODS,
        LOCAL_ORIGIN_REGEX,
        validate_local_request,
    )
    from tts import tts_router
    from tts.catalog import resolve_voice_model_path
    from tts.voice_manager import get_piper_voice
    from whisper_stt import whisper_manager

@asynccontextmanager
async def lifespan(app: FastAPI):
    cleanup_cache()
    yield

app = FastAPI(title="Local Piper TTS", lifespan=lifespan)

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

BASE_DIR = Path(__file__).resolve().parent
CACHE_DIR = BASE_DIR / "tts_cache"
TMP_DIR = BASE_DIR / "tmp"
MAX_CHARS = 5000
MAX_AUDIO_UPLOAD_BYTES = 100 * 1024 * 1024  # 100 MB
UPLOAD_CHUNK_BYTES = 65536
ALLOWED_AUDIO_SUFFIXES = frozenset({".wav", ".mp3", ".m4a", ".ogg", ".opus", ".flac", ".webm", ".mp4"})

for d in [CACHE_DIR, TMP_DIR]:
    d.mkdir(parents=True, exist_ok=True)

# --- WHISPER STT ---

logger = logging.getLogger(__name__)


class DownloadWhisperModelRequest(BaseModel):
    modelId: str


class PreloadWhisperRequest(BaseModel):
    model: Optional[str] = None
    device: Optional[str] = None
    computeType: Optional[str] = None

inflight = {}

def sanitize(text: str) -> str:
    return "".join(c if c >= " " else " " for c in text).strip()[:MAX_CHARS]

def text_hash(text: str, voice: str) -> str:
    h = hashlib.sha256()
    h.update(text.encode("utf-8"))
    h.update(voice.encode("utf-8"))
    return h.hexdigest()

def run_piper(text: str, voice_id: str, model_path: Path, out_path: str):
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

def cleanup_cache(max_age_seconds: int = 86400 * 1): # Default: delete files older than 1 day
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

# --- ENDPOINTS ---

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

@app.post("/api/transcribe")
async def transcribe_audio(
    file: UploadFile = File(...),
    model: Optional[str] = Form(None),
    language: Optional[str] = Form(None),
    device: Optional[str] = Form(None),
    compute_type: Optional[str] = Form(None),
    include_timestamps: Optional[bool] = Form(False),
):
    """Transcribe an uploaded audio file using faster-whisper."""
    if not file.filename:
        raise HTTPException(status_code=400, detail="No file uploaded.")

    raw_suffix = Path(file.filename).suffix.lower()
    if raw_suffix and raw_suffix not in ALLOWED_AUDIO_SUFFIXES:
        raise HTTPException(
            status_code=400,
            detail=f"Unsupported audio file extension '{raw_suffix}'. Allowed: {', '.join(sorted(ALLOWED_AUDIO_SUFFIXES))}.",
        )
    suffix = raw_suffix or ".wav"
    tmp_path = TMP_DIR / f"{uuid.uuid4().hex}{suffix}"
    try:
        total_written = 0
        with tmp_path.open("wb") as out_handle:
            while True:
                chunk = await file.read(UPLOAD_CHUNK_BYTES)
                if not chunk:
                    break
                total_written += len(chunk)
                if total_written > MAX_AUDIO_UPLOAD_BYTES:
                    raise HTTPException(
                        status_code=413,
                        detail=f"Uploaded audio exceeds the {MAX_AUDIO_UPLOAD_BYTES // (1024 * 1024)} MB size limit.",
                    )
                out_handle.write(chunk)

        if total_written == 0:
            raise HTTPException(status_code=400, detail="Uploaded audio file is empty.")

        loop = asyncio.get_running_loop()
        result = await loop.run_in_executor(
            None,
            lambda: whisper_manager.transcribe_file(
                str(tmp_path),
                model_id=model,
                language=language,
                device=device,
                compute_type=compute_type,
                include_timestamps=bool(include_timestamps),
            ),
        )
        return result
    except HTTPException:
        raise
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        logger.exception("Transcription failed")
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        tmp_path.unlink(missing_ok=True)


@app.get("/api/transcribe/status")
def transcribe_status():
    """Return current faster-whisper runtime, GPU, and model status."""
    return whisper_manager.get_status()


@app.get("/api/transcribe/models")
def list_transcribe_models():
    """Return curated Whisper models with local installation status."""
    raw_active = whisper_manager.get_active_downloads() if hasattr(whisper_manager, "get_active_downloads") else {}
    active_downloads = raw_active if isinstance(raw_active, dict) else {}
    return {
        "models": whisper_manager.get_models(),
        "activeDownloads": active_downloads,
    }


@app.post("/api/transcribe/models/download")
async def download_transcribe_model(payload: DownloadWhisperModelRequest):
    """Download and cache a Whisper model from Hugging Face."""
    try:
        loop = asyncio.get_running_loop()
        status = await loop.run_in_executor(
            None, lambda: whisper_manager.download_model_by_id(payload.modelId)
        )
        return status
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        logger.exception("Failed to download Whisper model %s", payload.modelId)
        raise HTTPException(status_code=500, detail=str(e))


@app.get("/api/transcribe/models/{model_id}/download/stream")
async def stream_transcribe_model_download(model_id: str):
    """Re-attach to an in-flight Whisper model download via SSE."""
    job = whisper_manager.get_active_download_job(model_id)
    if job is None:
        return Response(status_code=204)

    async def events():
        async for item in job.aiter_events():
            yield f"data: {json.dumps(item)}\n\n"

    return StreamingResponse(
        events(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache, no-transform"},
    )


@app.delete("/api/transcribe/models/{model_id}")
def delete_transcribe_model(model_id: str):
    """Delete a cached Whisper model from the Hugging Face cache."""
    try:
        return whisper_manager.delete_model_by_id(model_id)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except RuntimeError as e:
        raise HTTPException(status_code=409, detail=str(e))
    except Exception as e:
        logger.exception("Failed to delete Whisper model %s", model_id)
        raise HTTPException(status_code=500, detail=str(e))


@app.post("/api/transcribe/preload")
async def preload_transcribe_model(payload: Optional[PreloadWhisperRequest] = Body(default=None)):
    """Preload/warm up a Whisper model in memory."""
    try:
        loop = asyncio.get_running_loop()
        req = payload or PreloadWhisperRequest()
        return await loop.run_in_executor(
            None,
            lambda: whisper_manager.preload(
                model_id=req.model,
                device=req.device,
                compute_type=req.computeType,
            ),
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        logger.exception("Failed to preload Whisper model")
        raise HTTPException(status_code=500, detail=str(e))


@app.post("/api/transcribe/unload")
def unload_transcribe_model():
    """Unload the active Whisper model from memory to free VRAM."""
    return whisper_manager.unload()
