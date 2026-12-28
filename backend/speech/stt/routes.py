import asyncio
import json
import logging
import uuid
from pathlib import Path
from typing import Optional

from fastapi import APIRouter, Body, File, Form, HTTPException, Response, UploadFile
from fastapi.responses import StreamingResponse
from pydantic import BaseModel

from backend.speech.stt.whisper import whisper_manager

logger = logging.getLogger(__name__)

BACKEND_DIR = Path(__file__).resolve().parents[2]
TMP_DIR = BACKEND_DIR / "data" / "tmp"
TMP_DIR.mkdir(parents=True, exist_ok=True)

MAX_AUDIO_UPLOAD_BYTES = 100 * 1024 * 1024  # 100 MB
UPLOAD_CHUNK_BYTES = 65536
ALLOWED_AUDIO_SUFFIXES = frozenset({".wav", ".mp3", ".m4a", ".ogg", ".opus", ".flac", ".webm", ".mp4"})


class DownloadWhisperModelRequest(BaseModel):
    modelId: str


class PreloadWhisperRequest(BaseModel):
    model: Optional[str] = None
    device: Optional[str] = None
    computeType: Optional[str] = None


stt_router = APIRouter(prefix="/api/transcribe", tags=["stt"])


@stt_router.post("")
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
    TMP_DIR.mkdir(parents=True, exist_ok=True)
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


@stt_router.get("/status")
def transcribe_status():
    """Return current faster-whisper runtime, GPU, and model status."""
    return whisper_manager.get_status()


@stt_router.get("/models")
def list_transcribe_models():
    """Return curated Whisper models with local installation status."""
    raw_active = whisper_manager.get_active_downloads() if hasattr(whisper_manager, "get_active_downloads") else {}
    active_downloads = raw_active if isinstance(raw_active, dict) else {}
    return {
        "models": whisper_manager.get_models(),
        "activeDownloads": active_downloads,
    }


@stt_router.post("/models/download")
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


@stt_router.get("/models/{model_id}/download/stream")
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


@stt_router.delete("/models/{model_id}")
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


@stt_router.post("/preload")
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


@stt_router.post("/unload")
def unload_transcribe_model():
    """Unload the active Whisper model from memory to free VRAM."""
    return whisper_manager.unload()
