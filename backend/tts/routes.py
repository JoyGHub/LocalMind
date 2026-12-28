import json

from fastapi import APIRouter, HTTPException, Response
from fastapi.responses import StreamingResponse

if __package__:
    from .catalog import (
        catalog_with_disk_status,
        ensure_models_dir,
        get_built_in_voice_id,
    )
    from .voice_manager import (
        delete_voice,
        find_catalog_voice,
        get_active_voice_download_job,
        get_active_voice_downloads,
        start_or_attach_voice_download,
    )
else:
    from catalog import (
        catalog_with_disk_status,
        ensure_models_dir,
        get_built_in_voice_id,
    )
    from voice_manager import (
        delete_voice,
        find_catalog_voice,
        get_active_voice_download_job,
        get_active_voice_downloads,
        start_or_attach_voice_download,
    )


tts_router = APIRouter(prefix="/api/tts", tags=["tts"])


def _sse_response_from_job(job, include_initial: bool = True):
    async def events():
        async for item in job.aiter_events(include_initial=include_initial):
            yield f"data: {json.dumps(item)}\n\n"

    return StreamingResponse(
        events(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache, no-transform"},
    )


@tts_router.get("/voices")
async def list_tts_voices():
    ensure_models_dir()
    return {
        "voices": catalog_with_disk_status(),
        "builtInVoiceId": get_built_in_voice_id(),
        "voicesDir": "models/tts",
        "activeDownloads": get_active_voice_downloads(),
    }


@tts_router.post("/voices/{voice_id}/download")
async def download_tts_voice(voice_id: str):
    if not find_catalog_voice(voice_id):
        raise HTTPException(status_code=404, detail=f"Unknown TTS voice: {voice_id}")

    job, created = start_or_attach_voice_download(voice_id)
    return _sse_response_from_job(job, include_initial=not created)


@tts_router.get("/voices/{voice_id}/download/stream")
async def stream_tts_voice_download(voice_id: str):
    job = get_active_voice_download_job(voice_id)
    if job is None:
        return Response(status_code=204)
    return _sse_response_from_job(job)


@tts_router.delete("/voices/{voice_id}")
async def delete_tts_voice(voice_id: str):
    if voice_id == get_built_in_voice_id():
        raise HTTPException(status_code=400, detail="Built-in voice cannot be deleted.")

    try:
        deleted = delete_voice(voice_id)
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error))
    except RuntimeError as error:
        raise HTTPException(status_code=409, detail=str(error))

    if not deleted:
        raise HTTPException(status_code=404, detail=f"TTS voice not found: {voice_id}")

    return {"deleted": True, "voiceId": voice_id}
