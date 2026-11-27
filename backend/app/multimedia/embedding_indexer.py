"""Opt-in, bounded OpenCLIP indexing outside the FastAPI event loop.

The worker process imports Zeinab's OpenCLIP module only when indexing is
enabled and a frame is actually submitted.  Normal backend startup therefore
does not load PyTorch or download model weights.
"""
from __future__ import annotations

import concurrent.futures
import asyncio
import logging
import math
import multiprocessing
import sys
import threading
from pathlib import Path

from app.multimedia.contracts import StoredFrame

logger = logging.getLogger("walklin.multimedia")


def _generate_embedding(kind: str, value: str) -> list[float]:
    # The image path is already absolute.  Add the repository's multimedia
    # directory by walking from the known storage path when importing there.
    multimedia_root = Path(value)
    if kind == "image":
        multimedia_root = multimedia_root.parents[2]
    else:
        multimedia_root = Path(__file__).resolve().parents[3] / "multimedia"
    root_text = str(multimedia_root)
    if root_text not in sys.path:
        sys.path.insert(0, root_text)
    from processing.image_embeddings import (  # type: ignore[import-not-found]
        generate_image_embedding,
        generate_text_embedding,
    )

    result = (
        generate_image_embedding(str(Path(value)))
        if kind == "image"
        else generate_text_embedding(value)
    )
    values = [float(item) for item in result]
    if len(values) != 512 or any(not math.isfinite(item) for item in values):
        raise ValueError("OpenCLIP embedding must contain 512 finite values.")
    return values


class EmbeddingIndexer:
    def __init__(self, repository, *, max_pending: int = 8) -> None:
        if max_pending < 1:
            raise ValueError("max_pending must be positive")
        self.repository = repository
        self.max_pending = max_pending
        self._pending = 0
        self._lock = threading.Lock()
        self._closed = False
        self._executor: concurrent.futures.ProcessPoolExecutor | None = None

    def _executor_for_use(self) -> concurrent.futures.ProcessPoolExecutor:
        if self._executor is None:
            context = multiprocessing.get_context("spawn")
            self._executor = concurrent.futures.ProcessPoolExecutor(
                max_workers=1,
                mp_context=context,
            )
        return self._executor

    def submit(self, stored: StoredFrame) -> bool:
        """Queue one actual stored JPEG without blocking frame processing."""
        if not hasattr(self.repository, "store_embedding"):
            return False
        with self._lock:
            if self._closed or self._pending >= self.max_pending:
                logger.warning("Dropped optional frame embedding: indexer is busy")
                return False
            self._pending += 1
        path = (Path(__file__).resolve().parents[3] / "multimedia" / stored.media_key).resolve()
        try:
            multimedia_root = (Path(__file__).resolve().parents[3] / "multimedia").resolve()
            if not path.is_relative_to(multimedia_root) or not path.is_file():
                raise ValueError("Stored media path is unavailable")
            future = self._executor_for_use().submit(_generate_embedding, "image", str(path))
            future.add_done_callback(
                lambda completed: self._finish_image(stored.frame_id, completed)
            )
            return True
        except Exception:
            with self._lock:
                self._pending -= 1
            logger.exception("Could not queue optional frame embedding")
            return False

    def _finish_image(self, frame_id: str, future) -> None:
        try:
            embedding = future.result()
            self.repository.store_embedding(frame_id, embedding)
        except Exception as exc:
            logger.warning("Frame embedding failed (%s)", type(exc).__name__)
        finally:
            with self._lock:
                self._pending -= 1

    async def text_embedding(self, query: str) -> list[float]:
        with self._lock:
            if self._closed:
                raise RuntimeError("Embedding indexer is closed")
            if self._pending >= self.max_pending:
                raise RuntimeError("Embedding worker is busy")
            self._pending += 1
        try:
            future = self._executor_for_use().submit(_generate_embedding, "text", query)
            return await asyncio.wrap_future(future)
        finally:
            with self._lock:
                self._pending -= 1

    def close(self) -> None:
        with self._lock:
            self._closed = True
            executor = self._executor
            self._executor = None
        if executor is not None:
            executor.shutdown(wait=False, cancel_futures=True)
