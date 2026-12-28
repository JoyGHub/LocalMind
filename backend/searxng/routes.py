import json
import threading
from flask import Blueprint, Response, jsonify

if __package__ and "." in __package__:
    from ..background_jobs import ConflictError, JobRegistry
    from ..http_security import enforce_flask_local_request
    from . import installer, process_manager
elif __package__:
    from background_jobs import ConflictError, JobRegistry
    from http_security import enforce_flask_local_request
    from . import installer, process_manager
else:
    from background_jobs import ConflictError, JobRegistry
    from http_security import enforce_flask_local_request
    import installer
    import process_manager


searxng_blueprint = Blueprint("searxng", __name__, url_prefix="/api/searxng")
searxng_blueprint.before_request(enforce_flask_local_request)
_operation_lock = threading.Lock()
_state_lock = threading.Lock()
_install_state = {"status": "idle", "stage": "idle", "percent": 0, "message": "", "error": None}
_INSTALL_JOBS = JobRegistry()


def _sse_response_from_job(job, include_initial: bool = True):
    def events():
        for state in job.iter_events(include_initial=include_initial):
            yield f"data: {json.dumps(state)}\n\n"

    return Response(
        events(),
        mimetype="text/event-stream",
        headers={"Cache-Control": "no-cache, no-transform"},
    )


def _set_install_state(progress):
    with _state_lock:
        _install_state.update(progress)
        if progress.get("status") == "completed":
            _install_state.update({"status": "idle", "stage": "idle", "percent": 0, "message": "", "error": None})


def _read_metadata():
    metadata_path = installer.META_PATH
    if not metadata_path.is_file():
        return None
    try:
        with metadata_path.open("r", encoding="utf-8") as handle:
            metadata = json.load(handle)
        return metadata if isinstance(metadata, dict) else None
    except (OSError, json.JSONDecodeError):
        return None


def get_status():
    metadata = _read_metadata()
    installed = metadata is not None
    with _state_lock:
        install_state = dict(_install_state)
    return {
        "installed": installed,
        "running": bool(installed and process_manager.is_running() and process_manager.health_check()),
        "instanceUrl": metadata.get("instanceUrl", process_manager.INSTANCE_URL) if metadata else process_manager.INSTANCE_URL,
        "port": metadata.get("port", 8888) if metadata else 8888,
        "installPath": "modules/searxng",
        "version": metadata.get("commit") if metadata else None,
        "installedAt": metadata.get("installedAt") if metadata else None,
        "installState": install_state,
    }


@searxng_blueprint.route("/status", methods=["GET"])
def status():
    return jsonify(get_status())


@searxng_blueprint.route("/install", methods=["POST"])
def install():
    existing_job = _INSTALL_JOBS.get_active_job("searxng")
    if existing_job is not None:
        return _sse_response_from_job(existing_job)

    if not _operation_lock.acquire(blocking=False):
        existing_job = _INSTALL_JOBS.get_active_job("searxng")
        if existing_job is not None:
            return _sse_response_from_job(existing_job)

        def conflict_events():
            payload = {
                "status": "error",
                "stage": "error",
                "percent": 100,
                "message": "Another SearXNG operation is already in progress.",
                "error": "Another SearXNG operation is already in progress.",
            }
            yield f"data: {json.dumps(payload)}\n\n"

        return Response(
            conflict_events(),
            mimetype="text/event-stream",
            headers={"Cache-Control": "no-cache, no-transform"},
        )

    def run_install(emit):
        try:
            for progress in installer.install_searxng():
                _set_install_state(progress)
                emit(progress)
        except Exception as error:
            message = str(error) or "SearXNG installation failed."
            progress = {"status": "error", "stage": "error", "percent": 100, "message": message, "error": message}
            _set_install_state(progress)
            emit(progress)
        finally:
            _operation_lock.release()

    try:
        initial = {
            "status": "installing",
            "stage": "cloning",
            "percent": 0,
            "message": "Preparing the SearXNG repository...",
            "error": None,
        }
        _set_install_state(initial)
        job, created = _INSTALL_JOBS.start_or_attach(
            "searxng",
            run_install,
            initial_event=initial,
        )
        if not created:
            _operation_lock.release()
    except Exception:
        _operation_lock.release()
        raise

    return _sse_response_from_job(job, include_initial=not created)


@searxng_blueprint.route("/install/stream", methods=["GET"])
def install_stream():
    job = _INSTALL_JOBS.get_active_job("searxng")
    if job is None:
        return "", 204
    return _sse_response_from_job(job, include_initial=True)


@searxng_blueprint.route("/install", methods=["DELETE"])
def uninstall():
    if not _operation_lock.acquire(blocking=False):
        return jsonify({"error": "Another SearXNG operation is already in progress."}), 409
    try:
        installer.uninstall_searxng()
        _set_install_state({"status": "idle", "stage": "idle", "percent": 0, "message": "", "error": None})
        return jsonify({"uninstalled": True, "status": get_status()})
    except Exception as error:
        return jsonify({"error": str(error) or "SearXNG uninstall failed."}), 500
    finally:
        _operation_lock.release()


def _manage_process(action):
    if not _operation_lock.acquire(blocking=False):
        return jsonify({"error": "Another SearXNG operation is already in progress."}), 409
    try:
        if _read_metadata() is None:
            return jsonify({"error": "SearXNG is not installed."}), 409
        try:
            if action == "start":
                process_manager.start()
            elif action == "stop":
                process_manager.stop()
            else:
                process_manager.restart()
        except Exception as error:
            message = str(error) or f"Could not {action} SearXNG."
            _set_install_state({"status": "error", "stage": "error", "percent": 100, "message": message, "error": message})
            return jsonify({"error": message, "status": get_status()}), 500
        _set_install_state({"status": "idle", "stage": "idle", "percent": 0, "message": "", "error": None})
        return jsonify(get_status())
    finally:
        _operation_lock.release()


@searxng_blueprint.route("/start", methods=["POST"])
def start():
    return _manage_process("start")


@searxng_blueprint.route("/stop", methods=["POST"])
def stop():
    return _manage_process("stop")


def register_searxng_routes(app):
    app.register_blueprint(searxng_blueprint)
