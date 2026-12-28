from __future__ import annotations

import asyncio
import os
import queue
import threading
from contextlib import contextmanager
from pathlib import Path
from typing import Any, AsyncIterator, Callable, Dict, Iterator, List, Optional, Tuple

_SENTINEL = object()


class ConflictError(RuntimeError):
    """Raised when starting a background job conflicts with another active job."""


class FileLockPool:
    """Thread-safe per-path lock pool preventing concurrent writes to the same target/.part file."""

    def __init__(self) -> None:
        self._guard = threading.Lock()
        self._locks: Dict[str, Tuple[threading.Lock, int]] = {}

    @staticmethod
    def _normalize_path(path: Path) -> str:
        try:
            resolved = str(path.resolve())
        except OSError:
            resolved = str(path)
        return resolved.lower() if os.name == "nt" else resolved

    @contextmanager
    def lock_path(self, path: Path) -> Iterator[None]:
        key = self._normalize_path(path)
        with self._guard:
            lock, refcount = self._locks.get(key, (threading.Lock(), 0))
            self._locks[key] = (lock, refcount + 1)

        lock.acquire()
        try:
            yield
        finally:
            lock.release()
            with self._guard:
                current = self._locks.get(key)
                if current is not None:
                    cur_lock, cur_count = current
                    if cur_count <= 1:
                        self._locks.pop(key, None)
                    else:
                        self._locks[key] = (cur_lock, cur_count - 1)


class BackgroundJob:
    """Single in-flight background job with fan-out pub/sub event streaming."""

    def __init__(self, key: str, initial_event: Optional[Dict[str, Any]] = None) -> None:
        self.key = key
        self._lock = threading.Lock()
        self._latest: Optional[Dict[str, Any]] = dict(initial_event) if initial_event is not None else None
        self._has_emitted = False
        self._subscribers: List[queue.Queue] = []
        self._done = False
        self._done_event = threading.Event()
        self.result: Any = None
        self.error: Optional[str] = None

    @property
    def is_done(self) -> bool:
        with self._lock:
            return self._done

    def get_latest(self) -> Optional[Dict[str, Any]]:
        with self._lock:
            return dict(self._latest) if self._latest is not None else None

    @staticmethod
    def _enqueue(sub_queue: queue.Queue, item: Any) -> None:
        try:
            sub_queue.put_nowait(item)
        except queue.Full:
            try:
                sub_queue.get_nowait()
            except queue.Empty:
                pass
            try:
                sub_queue.put_nowait(item)
            except queue.Full:
                pass

    def emit(self, event: Dict[str, Any]) -> None:
        payload = dict(event)
        with self._lock:
            self._latest = payload
            self._has_emitted = True
            subscribers = list(self._subscribers)
        for sub_queue in subscribers:
            self._enqueue(sub_queue, dict(payload))

    def finish(self, *, result: Any = None, error: Optional[str] = None) -> None:
        with self._lock:
            self.result = result
            self.error = error
            self._done = True
            subscribers = list(self._subscribers)
            self._subscribers.clear()
        for sub_queue in subscribers:
            self._enqueue(sub_queue, _SENTINEL)
        self._done_event.set()

    def wait(self, timeout: Optional[float] = None) -> bool:
        return self._done_event.wait(timeout=timeout)

    def _subscribe_with_snapshot(
        self, include_initial: bool = True
    ) -> Tuple[Optional[Dict[str, Any]], Optional[queue.Queue]]:
        with self._lock:
            should_include = include_initial or self._has_emitted
            snapshot = dict(self._latest) if (should_include and self._latest is not None) else None
            if self._done:
                return snapshot, None
            sub_queue: queue.Queue = queue.Queue(maxsize=256)
            self._subscribers.append(sub_queue)
            return snapshot, sub_queue

    def _unsubscribe(self, sub_queue: queue.Queue) -> None:
        with self._lock:
            try:
                self._subscribers.remove(sub_queue)
            except ValueError:
                pass

    def iter_events(self, include_initial: bool = True) -> Iterator[Dict[str, Any]]:
        """Yield the latest progress snapshot followed by all live events until completion."""
        snapshot, sub_queue = self._subscribe_with_snapshot(include_initial=include_initial)
        try:
            if snapshot is not None:
                yield snapshot
            if sub_queue is None:
                return
            while True:
                item = sub_queue.get()
                if item is _SENTINEL:
                    break
                yield item
        finally:
            if sub_queue is not None:
                self._unsubscribe(sub_queue)

    async def aiter_events(self, include_initial: bool = True) -> AsyncIterator[Dict[str, Any]]:
        """Async equivalent of iter_events() for FastAPI StreamingResponse."""
        snapshot, sub_queue = self._subscribe_with_snapshot(include_initial=include_initial)
        loop = asyncio.get_running_loop()
        try:
            if snapshot is not None:
                yield snapshot
            if sub_queue is None:
                return
            while True:
                item = await loop.run_in_executor(None, sub_queue.get)
                if item is _SENTINEL:
                    break
                yield item
        finally:
            if sub_queue is not None:
                self._unsubscribe(sub_queue)


class JobRegistry:
    """Thread-safe registry for deduplicating and re-attaching to active background jobs."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._active_jobs: Dict[str, BackgroundJob] = {}

    def get_active_job(self, key: str) -> Optional[BackgroundJob]:
        with self._lock:
            job = self._active_jobs.get(key)
            if job is not None and job.is_done:
                self._active_jobs.pop(key, None)
                return None
            return job

    def is_active(self, key: str) -> bool:
        return self.get_active_job(key) is not None

    def has_any_active(self) -> bool:
        with self._lock:
            return any(not job.is_done for job in self._active_jobs.values())

    def active_keys(self) -> List[str]:
        with self._lock:
            return [key for key, job in self._active_jobs.items() if not job.is_done]

    def get_active_states(self) -> Dict[str, Dict[str, Any]]:
        with self._lock:
            items = [(key, job) for key, job in self._active_jobs.items() if not job.is_done]
        states: Dict[str, Dict[str, Any]] = {}
        for key, job in items:
            latest = job.get_latest()
            if latest is not None:
                states[key] = latest
        return states

    def start_or_attach(
        self,
        key: str,
        worker_fn: Callable[[Callable[[Dict[str, Any]], None]], Any],
        *,
        initial_event: Optional[Dict[str, Any]] = None,
        error_event_fn: Optional[Callable[[Exception], Dict[str, Any]]] = None,
        conflict_check: Optional[Callable[[], Optional[str]]] = None,
    ) -> Tuple[BackgroundJob, bool]:
        with self._lock:
            existing = self._active_jobs.get(key)
            if existing is not None and not existing.is_done:
                return existing, False
            if conflict_check is not None:
                conflict_reason = conflict_check()
                if conflict_reason:
                    raise ConflictError(conflict_reason)
            job = BackgroundJob(key, initial_event=initial_event)
            self._active_jobs[key] = job

        def run_worker() -> None:
            result = None
            error_msg: Optional[str] = None
            try:
                result = worker_fn(job.emit)
            except Exception as exc:
                error_msg = str(exc) or "Background job failed."
                if error_event_fn is not None:
                    job.emit(error_event_fn(exc))
            finally:
                with self._lock:
                    job.finish(result=result, error=error_msg)
                    if self._active_jobs.get(key) is job:
                        self._active_jobs.pop(key, None)

        threading.Thread(target=run_worker, daemon=True, name=f"localmind-job-{key}").start()
        return job, True
