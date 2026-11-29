"""Bounded OpenCLIP indexing through the dedicated multimedia interpreter."""
from __future__ import annotations

import asyncio
import concurrent.futures
from collections import deque
import json
import logging
import math
import os
import subprocess
import threading
import uuid
from pathlib import Path
from collections.abc import Callable

from app.multimedia.contracts import StoredFrame

logger = logging.getLogger("walklin.multimedia")


def _validate_embedding(result: object) -> list[float]:
    if not isinstance(result, (list, tuple)):
        raise ValueError("OpenCLIP embedding must be a sequence")
    values = [float(item) for item in result]
    if len(values) != 512 or any(not math.isfinite(item) for item in values):
        raise ValueError("OpenCLIP embedding must contain 512 finite values.")
    return values


class _EmbeddingWorker:
    """Long-lived JSON-lines worker; construction is intended off the event loop."""

    def __init__(self, interpreter: Path, script: Path, startup_timeout: float) -> None:
        self._lock = threading.Lock()
        self._pending: dict[str, concurrent.futures.Future[list[float]]] = {}
        self._timers: dict[str, threading.Timer] = {}
        self._closed = False
        self._ready = threading.Event()
        self._startup_error: str | None = None
        self._process = subprocess.Popen(
            [str(interpreter), "-u", str(script)],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            text=True,
            encoding="utf-8",
            cwd=str(script.parent),
        )
        self._reader = threading.Thread(target=self._read_loop, name="walklin-openclip-reader", daemon=True)
        self._reader.start()
        if not self._ready.wait(startup_timeout):
            self.close()
            raise TimeoutError("OpenCLIP worker startup timed out")
        if self._startup_error:
            error = self._startup_error
            self.close()
            raise RuntimeError(error)

    def _fail_pending(self, message: str) -> None:
        with self._lock:
            pending = list(self._pending.values())
            self._pending.clear()
            timers = list(self._timers.values())
            self._timers.clear()
        for timer in timers:
            timer.cancel()
        for future in pending:
            if not future.done():
                future.set_exception(RuntimeError(message))

    def _mark_unhealthy(self, message: str) -> None:
        with self._lock:
            if self._closed:
                return
            self._closed = True
            process = self._process
        self._fail_pending(message)

        def reap() -> None:
            try:
                process.terminate()
                process.wait(timeout=3)
            except (OSError, subprocess.TimeoutExpired):
                try:
                    process.kill()
                    process.wait(timeout=3)
                except (OSError, subprocess.TimeoutExpired):
                    pass

        threading.Thread(target=reap, name="walklin-openclip-reaper", daemon=True).start()

    def _read_loop(self) -> None:
        stream = self._process.stdout
        if stream is None:
            self._startup_error = "OpenCLIP worker stdout is unavailable"
            self._ready.set()
            self._mark_unhealthy(self._startup_error)
            return
        try:
            for line in stream:
                try:
                    message = json.loads(line)
                except json.JSONDecodeError:
                    self._mark_unhealthy("OpenCLIP worker emitted malformed response")
                    return
                if not isinstance(message, dict):
                    self._mark_unhealthy("OpenCLIP worker emitted an invalid response")
                    return
                if message.get("ready") is True:
                    self._ready.set()
                    continue
                if not self._ready.is_set() and message.get("ready") is False:
                    self._startup_error = "OpenCLIP model failed to load"
                    self._ready.set()
                    self._mark_unhealthy(self._startup_error)
                    return
                request_id = str(message.get("id", ""))
                if not request_id:
                    self._mark_unhealthy("OpenCLIP worker response is missing an id")
                    return
                with self._lock:
                    future = self._pending.pop(request_id, None)
                    timer = self._timers.pop(request_id, None)
                if timer is not None:
                    timer.cancel()
                if future is None or future.done():
                    continue
                if message.get("ok") is True:
                    try:
                        future.set_result(_validate_embedding(message.get("embedding", [])))
                    except Exception as exc:
                        future.set_exception(exc)
                        self._mark_unhealthy("OpenCLIP worker returned an invalid embedding")
                else:
                    future.set_exception(RuntimeError("OpenCLIP worker request failed"))
        finally:
            if not self._ready.is_set():
                self._startup_error = "OpenCLIP worker exited during startup"
                self._ready.set()
            self._mark_unhealthy("OpenCLIP worker stopped")

    def request(self, kind: str, value: str, timeout_seconds: float) -> concurrent.futures.Future[list[float]]:
        future: concurrent.futures.Future[list[float]] = concurrent.futures.Future()
        request_id = uuid.uuid4().hex
        write_failed = False
        with self._lock:
            if self._closed or self._process.stdin is None:
                future.set_exception(RuntimeError("OpenCLIP worker is unavailable"))
                return future
            self._pending[request_id] = future
            try:
                self._process.stdin.write(json.dumps({"id": request_id, "kind": kind, "value": value}) + "\n")
                self._process.stdin.flush()
            except Exception as exc:
                self._pending.pop(request_id, None)
                future.set_exception(RuntimeError("OpenCLIP worker is unavailable"))
                logger.warning("OpenCLIP worker write failed (%s)", type(exc).__name__)
                write_failed = True
            if write_failed:
                pass
            else:
                timer = threading.Timer(timeout_seconds, self._timeout_request, args=(request_id,))
                timer.daemon = True
                self._timers[request_id] = timer
                timer.start()
        if write_failed:
            self._mark_unhealthy("OpenCLIP worker pipe is broken")
        return future

    def _timeout_request(self, request_id: str) -> None:
        with self._lock:
            future = self._pending.pop(request_id, None)
            self._timers.pop(request_id, None)
        if future is not None and not future.done():
            future.set_exception(TimeoutError("OpenCLIP worker request timed out"))
            self._mark_unhealthy("OpenCLIP worker request timed out")

    def close(self) -> None:
        with self._lock:
            self._closed = True
            process = self._process
        self._fail_pending("OpenCLIP worker closed")
        if process.stdin is not None:
            try:
                process.stdin.close()
            except OSError:
                pass
        try:
            process.terminate()
            process.wait(timeout=3)
        except (OSError, subprocess.TimeoutExpired):
            try:
                process.kill()
                process.wait(timeout=3)
            except (OSError, subprocess.TimeoutExpired):
                pass


class EmbeddingIndexer:
    def __init__(
        self,
        repository,
        *,
        max_pending: int = 8,
        is_eligible: Callable[[StoredFrame], bool] | None = None,
    ) -> None:
        if max_pending < 1:
            raise ValueError("max_pending must be positive")
        self.repository = repository
        self.max_pending = max_pending
        self._is_eligible = is_eligible
        self._pending = 0
        self._lock = threading.Lock()
        self._write_fence = threading.Lock()
        self._closed = False
        self._worker: _EmbeddingWorker | None = None
        self._worker_lock = threading.Lock()
        self._seen_frames: set[str] = set()
        self._seen_order: deque[str] = deque()
        self._request_timeout = float(os.getenv("WALKLIN_EMBEDDING_TIMEOUT_SECONDS", "60"))
        self._startup_timeout = float(os.getenv("WALKLIN_EMBEDDING_STARTUP_TIMEOUT_SECONDS", "120"))
        self._dispatch = concurrent.futures.ThreadPoolExecutor(max_workers=1, thread_name_prefix="walklin-openclip")
        self._persistence = concurrent.futures.ThreadPoolExecutor(max_workers=1, thread_name_prefix="walklin-embedding-db")

    @staticmethod
    def _paths() -> tuple[Path, Path] | None:
        root = Path(__file__).resolve().parents[3]
        configured = os.getenv("WALKLIN_MULTIMEDIA_PYTHON", "").strip()
        default_executable = "Scripts/python.exe" if os.name == "nt" else "bin/python"
        interpreter = Path(configured).expanduser() if configured else root / "multimedia" / ".venv" / default_executable
        script = root / "multimedia" / "embedding_worker.py"
        if not interpreter.is_file() or not script.is_file():
            return None
        return interpreter, script

    @classmethod
    def available(cls) -> bool:
        """Return whether the dedicated worker environment is present."""
        return cls._paths() is not None

    @staticmethod
    def _frame_path(stored: StoredFrame) -> Path:
        root = Path(__file__).resolve().parents[3]
        frames_root = (root / "multimedia" / "storage" / "frames").resolve()
        path = (root / "multimedia" / stored.media_key).resolve()
        if not path.is_relative_to(frames_root) or not path.is_file() or path.suffix.lower() not in {".jpg", ".jpeg"}:
            raise ValueError("Stored media path is unavailable")
        return path

    def _worker_for_use(self) -> _EmbeddingWorker:
        with self._worker_lock:
            if self._worker is not None and not self._worker._closed:
                return self._worker
            self._worker = None
            paths = self._paths()
            if paths is None:
                raise FileNotFoundError("Dedicated multimedia Python environment is unavailable")
            self._worker = _EmbeddingWorker(*paths, self._startup_timeout)
            return self._worker

    def _forget(self, frame_id: str) -> None:
        with self._lock:
            self._seen_frames.discard(frame_id)
            self._pending = max(0, self._pending - 1)

    def _complete(self, frame_id: str) -> None:
        with self._lock:
            self._pending = max(0, self._pending - 1)

    def submit(self, stored: StoredFrame) -> bool:
        """Admit one persisted JPEG without starting a process or doing I/O."""
        if self._is_eligible is not None and not self._is_eligible(stored):
            return False
        if not hasattr(self.repository, "store_embedding") or self._paths() is None:
            return False
        try:
            self._frame_path(stored)
        except (OSError, ValueError):
            return False
        with self._lock:
            if self._closed or self._pending >= self.max_pending or stored.frame_id in self._seen_frames:
                return False
            self._pending += 1
            self._seen_frames.add(stored.frame_id)
            self._seen_order.append(stored.frame_id)
            while len(self._seen_order) > self.max_pending * 16:
                self._seen_frames.discard(self._seen_order.popleft())
        try:
            self._dispatch.submit(self._image_task, stored)
            return True
        except RuntimeError:
            self._forget(stored.frame_id)
            return False

    def _image_task(self, stored: StoredFrame) -> None:
        try:
            if self._is_eligible is not None and not self._is_eligible(stored):
                self._forget(stored.frame_id)
                return
            path = self._frame_path(stored)
            future = self._worker_for_use().request("image", str(path), self._request_timeout)
            embedding = _validate_embedding(future.result(timeout=self._request_timeout + 0.5))
            persistence = self._persistence.submit(self._persist_embedding, stored, embedding)
            persistence.add_done_callback(lambda done: self._finish_persistence(stored.frame_id, done))
        except Exception as exc:
            logger.warning("Frame embedding failed (%s)", type(exc).__name__)
            self._forget(stored.frame_id)

    def _persist_embedding(self, stored: StoredFrame, embedding: list[float]) -> None:
        with self._write_fence:
            with self._lock:
                if self._closed:
                    raise RuntimeError("Embedding indexer is closed")
            if self._is_eligible is not None and not self._is_eligible(stored):
                raise RuntimeError("Frame owner is no longer eligible for indexing")
            self.repository.store_embedding(stored.frame_id, embedding)

    def _finish_persistence(self, frame_id: str, future: concurrent.futures.Future[None]) -> None:
        try:
            future.result()
        except Exception as exc:
            logger.warning("Frame embedding persistence failed (%s)", type(exc).__name__)
            self._forget(frame_id)
        else:
            self._complete(frame_id)

    def _text_task(self, query: str) -> list[float]:
        future = self._worker_for_use().request("text", query, self._request_timeout)
        return _validate_embedding(future.result(timeout=self._request_timeout + 0.5))

    async def text_embedding(self, query: str) -> list[float]:
        with self._lock:
            if self._closed:
                raise RuntimeError("Embedding indexer is closed")
            if self._pending >= self.max_pending:
                raise RuntimeError("Embedding worker is busy")
            self._pending += 1
        try:
            task = self._dispatch.submit(self._text_task, query)
            try:
                return await asyncio.wait_for(asyncio.wrap_future(task), self._request_timeout + 1.0)
            except asyncio.TimeoutError as exc:
                with self._worker_lock:
                    worker = self._worker
                    self._worker = None
                if worker is not None:
                    worker.close()
                raise RuntimeError("OpenCLIP worker timed out") from exc
        finally:
            with self._lock:
                self._pending = max(0, self._pending - 1)

    def close(self) -> None:
        with self._lock:
            if self._closed:
                return
            self._closed = True
        with self._worker_lock:
            worker = self._worker
            self._worker = None
        if worker is not None:
            worker.close()
        self._dispatch.shutdown(wait=True, cancel_futures=True)
        self._persistence.shutdown(wait=True, cancel_futures=True)

    async def aclose(self) -> None:
        await asyncio.to_thread(self.close)
