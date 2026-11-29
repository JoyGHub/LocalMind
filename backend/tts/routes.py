import asyncio
import json
import queue
import threading

from fastapi import APIRouter, HTTPException
from fastapi.responses import StreamingResponse

if __package__:
    from .catalog import (
        catalog_with_disk_status,
        ensure_models_dir,
        get_built_in_voice_id,
    )
    from .voice_manager import delete_voice, download_voice, find_catalog_voice
else:
    from catalog import (
        catalog_with_disk_status,
        ensure_models_dir,
        get_built_in_voice_id,
    )
    from voice_manager import delete_voice, download_voice, find_catalog_voice


tts_router = APIRouter(prefix="/api/tts", tags=["tts"])


@tts_router.get("/voices")
async def list_tts_voices():
    ensure_models_dir()
    return {
        "voices": catalog_with_disk_status(),
        "builtInVoiceId": get_built_in_voice_id(),
        "voicesDir": "models/tts",
    }


@tts_router.post("/voices/{voice_id}/download")
async def download_tts_voice(voice_id: str):
    if not find_catalog_voice(voice_id):
        raise HTTPException(status_code=404, detail=f"Unknown TTS voice: {voice_id}")

    def stream_events():
        progress_queue: queue.Queue = queue.Queue()
        sentinel = object()

        def worker():
            try:
                for progress in download_voice(voice_id):
                    progress_queue.put(progress)
            except Exception as error:
                progress_queue.put({
                    "voiceId": voice_id,
                    "stage": "error",
                    "fileIndex": 1,
                    "totalFiles": 2,
                    "fileName": "",
                    "percent": 100,
                    "downloadedBytes": 0,
                    "totalBytes": 0,
                    "message": str(error),
                    "error": str(error),
                })
            finally:
                progress_queue.put(sentinel)

        threading.Thread(target=worker, daemon=True).start()
        return progress_queue, sentinel

    progress_queue, sentinel = stream_events()

    async def events():
        loop = asyncio.get_running_loop()
        while True:
            item = await loop.run_in_executor(None, progress_queue.get)
            if item is sentinel:
                break
            yield f"data: {json.dumps(item)}\n\n"

    return StreamingResponse(
        events(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache, no-transform"},
    )


@tts_router.delete("/voices/{voice_id}")
async def delete_tts_voice(voice_id: str):
    if voice_id == get_built_in_voice_id():
        raise HTTPException(status_code=400, detail="Built-in voice cannot be deleted.")

    try:
        deleted = delete_voice(voice_id)
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error))

    if not deleted:
        raise HTTPException(status_code=404, detail=f"TTS voice not found: {voice_id}")

    return {"deleted": True, "voiceId": voice_id}
