from __future__ import annotations

from collections import OrderedDict, defaultdict
from threading import Lock

import numpy as np

from app.multimedia.contracts import (
    FrameCandidate,
    FrameEvaluation,
    FrameNotFoundError,
    RepositoryError,
    RetrievedFrame,
    StoredFrame,
)


class MockMultimediaRepository:
    """Bounded in-memory fake; it never writes files or database records."""

    def __init__(
        self,
        *,
        blur_threshold: float = 1.0,
        max_frames: int = 128,
        fail_evaluate: bool = False,
        fail_store: bool = False,
    ) -> None:
        self.blur_threshold = blur_threshold
        self.max_frames = max_frames
        self.fail_evaluate = fail_evaluate
        self.fail_store = fail_store
        if max_frames < 1:
            raise ValueError("max_frames must be positive")
        self._lock = Lock()
        self._counter = 0
        self._by_id: OrderedDict[str, RetrievedFrame] = OrderedDict()
        self._by_candidate: dict[str, str] = {}
        self._candidate_by_frame: dict[str, str] = {}
        self._session_ids: dict[str, set[str]] = defaultdict(set)
        self._ocr_by_frame: dict[str, str] = {}
        self._objects_by_frame: dict[str, list[dict[str, object]]] = defaultdict(list)
        self._embeddings_by_frame: dict[str, list[float]] = {}

    def evaluate_frame(self, candidate: FrameCandidate) -> FrameEvaluation:
        if self.fail_evaluate:
            raise RepositoryError("Injected mock evaluation failure.")
        # Deliberately simple and deterministic: this is not the production blur metric.
        score = float(np.var(candidate.image_bgr.astype(np.float32)))
        accepted = score >= self.blur_threshold
        return FrameEvaluation(
            candidate=candidate,
            processed_image_bgr=candidate.image_bgr,
            blur_score=score,
            accepted=accepted,
            rejection_reason=None if accepted else "mock_low_variance",
        )

    def store_frame(self, evaluation: FrameEvaluation) -> StoredFrame:
        if self.fail_store:
            raise RepositoryError("Injected mock storage failure.")
        if not evaluation.accepted:
            raise RepositoryError("Rejected frames cannot be stored.")
        key = evaluation.candidate.candidate_key
        with self._lock:
            existing_id = self._by_candidate.get(key)
            if existing_id is not None:
                return self._by_id[existing_id].stored
            self._counter += 1
            frame_id = f"mock-frame-{self._counter:08d}"
            image = evaluation.processed_image_bgr
            height, width = image.shape[:2]
            stored = StoredFrame(
                frame_id=frame_id,
                session_id=evaluation.candidate.session_id,
                captured_at=evaluation.candidate.captured_at,
                media_key=(
                    f"mock/sessions/{evaluation.candidate.session_id}/frames/"
                    f"{frame_id}.jpg"
                ),
                width=width,
                height=height,
                quality={"blur_score": evaluation.blur_score, "mock": True},
            )
            self._by_id[frame_id] = RetrievedFrame(stored, image)
            self._by_candidate[key] = frame_id
            self._candidate_by_frame[frame_id] = key
            self._session_ids[stored.session_id].add(frame_id)
            while len(self._by_id) > self.max_frames:
                expired_id, expired = self._by_id.popitem(last=False)
                self._by_candidate.pop(self._candidate_by_frame.pop(expired_id), None)
                expired_session_ids = self._session_ids[expired.stored.session_id]
                expired_session_ids.discard(expired_id)
                if not expired_session_ids:
                    self._session_ids.pop(expired.stored.session_id, None)
            return stored

    def get_frame(self, frame_id: str) -> RetrievedFrame:
        with self._lock:
            frame = self._by_id.get(frame_id)
            if frame is None:
                raise FrameNotFoundError(f"Mock frame {frame_id} was not found.")
            return RetrievedFrame(frame.stored, frame.image_bgr)

    def list_session_frames(self, session_id: str, limit: int = 30) -> list[dict[str, object]]:
        """Newest-first timeline rows, same shape as the PostgreSQL adapter."""
        with self._lock:
            frames = [self._by_id[f] for f in self._session_ids.get(session_id, set()) if f in self._by_id]
            frames.sort(key=lambda item: item.stored.captured_at, reverse=True)
            return [{
                "frame_id": item.stored.frame_id,
                "session_id": item.stored.session_id,
                "captured_at": item.stored.captured_at,
                "width": item.stored.width,
                "height": item.stored.height,
                "ocr_texts": [self._ocr_by_frame[item.stored.frame_id]] if item.stored.frame_id in self._ocr_by_frame else [],
                "object_labels": sorted({str(o["label"]) for o in self._objects_by_frame.get(item.stored.frame_id, [])
                                         if float(o["confidence"]) >= 0.5}),
            } for item in frames[:limit]]

    def frame_ids_for_session(self, session_id: str) -> set[str]:
        with self._lock:
            return set(self._session_ids.get(session_id, set()))

    def store_ocr(self, frame_id: str, recognized_text: str, confidence=None, bbox=None) -> str:
        with self._lock:
            if frame_id not in self._by_id:
                raise FrameNotFoundError(f"Mock frame {frame_id} was not found.")
            self._ocr_by_frame.setdefault(frame_id, recognized_text)
            return f"mock-ocr-{frame_id}"

    def store_object(self, frame_id: str, label: str, confidence: float, bbox: list[int]) -> str:
        with self._lock:
            if frame_id not in self._by_id:
                raise FrameNotFoundError(f"Mock frame {frame_id} was not found.")
            item = {"label": label, "confidence": confidence, "bbox": list(bbox)}
            if item not in self._objects_by_frame[frame_id]:
                self._objects_by_frame[frame_id].append(item)
            return f"mock-object-{frame_id}-{len(self._objects_by_frame[frame_id])}"

    def store_embedding(self, frame_id: str, embedding: list[float]) -> str:
        with self._lock:
            if frame_id not in self._by_id:
                raise FrameNotFoundError(f"Mock frame {frame_id} was not found.")
            self._embeddings_by_frame.setdefault(frame_id, list(embedding))
            return f"mock-embedding-{frame_id}"
