"""Adapter from the Application Backend contract to PostgreSQL media storage.

The multimedia package deliberately remains its own package.  Its OpenCV and
PostgreSQL imports are loaded only when real persistence is selected, so the
normal disabled and mock modes do not require either optional dependency.
"""

from __future__ import annotations

import importlib
import math
import os
import sys
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Callable, TypedDict

import numpy as np
from numpy.typing import NDArray

from app.multimedia.contracts import (
    FrameCandidate,
    FrameEvaluation,
    FrameNotFoundError,
    RepositoryError,
    RetrievedFrame,
    StoredFrame,
)


Image = NDArray[np.uint8]
EvaluateFunction = Callable[[Image], tuple[Image, float, bool]]
StoreFunction = Callable[[str, datetime, Image, float], tuple[object, str]]
SaveOCRFunction = Callable[[object, str, object, object], object]
SaveObjectFunction = Callable[[object, str, float, list[int]], object]
SaveEmbeddingFunction = Callable[[object, list[float]], object]
SearchFunction = Callable[..., list[dict[str, object]]]
FrameIdentifier = str | int | np.integer
MetadataInteger = int | np.integer
MetadataNumber = int | float | np.integer | np.floating
MetadataBoolean = bool | np.bool_


class FrameMetadata(TypedDict):
    """Metadata returned by the multimedia package's ``get_frame`` helper."""

    frame_id: FrameIdentifier
    session_id: str
    image_path: str
    captured_at: datetime
    image_width: MetadataInteger
    image_height: MetadataInteger
    blur_score: MetadataNumber
    is_good: MetadataBoolean


GetFunction = Callable[[FrameIdentifier], FrameMetadata | None]
LoadFunction = Callable[[str], Image]

_MULTIMEDIA_ENVIRONMENT_KEYS = frozenset(
    {"DB_HOST", "DB_PORT", "DB_NAME", "DB_USER", "DB_PASSWORD"}
)


@dataclass(frozen=True)
class PostgresMultimediaFunctions:
    """Public functions supplied by the separately owned multimedia package."""

    evaluate_frame: EvaluateFunction
    store_frame: StoreFunction
    get_frame: GetFunction
    load_image: LoadFunction
    save_ocr: SaveOCRFunction | None = None
    save_object: SaveObjectFunction | None = None
    save_embedding: SaveEmbeddingFunction | None = None
    search_multimedia_frames: SearchFunction | None = None
    list_session_frames: Callable[..., list[dict[str, object]]] | None = None


def _multimedia_root() -> Path:
    return Path(__file__).resolve().parents[3] / "multimedia"


def load_multimedia_environment(env_path: Path | None = None) -> bool:
    """Load local database settings for real multimedia mode without overriding env.

    Docker Compose reads ``multimedia/.env`` automatically, but a separately
    launched FastAPI process does not.  Only the five database settings used by
    the separately owned multimedia package are considered.  Process-level
    environment variables take precedence so deployments can use their normal
    secret-management mechanism.
    """
    path = env_path or _multimedia_root() / ".env"
    if not path.is_file():
        return False

    try:
        lines = path.read_text(encoding="utf-8").splitlines()
    except OSError as exc:
        raise RepositoryError("Could not read multimedia environment settings.") from exc

    loaded = False
    for raw_line in lines:
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        if key not in _MULTIMEDIA_ENVIRONMENT_KEYS or key in os.environ:
            continue
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in {"'", '"'}:
            value = value[1:-1]
        os.environ[key] = value
        loaded = True
    return loaded


def load_postgres_functions() -> PostgresMultimediaFunctions:
    """Load the merged package without making it a backend import-time dependency."""
    multimedia_root = _multimedia_root()
    if not multimedia_root.is_dir():
        raise RepositoryError("The multimedia package directory is unavailable.")
    load_multimedia_environment()
    root_text = str(multimedia_root)
    if root_text not in sys.path:
        # The multimedia package uses imports such as ``storage.image_storage``.
        # Keep that package untouched while making its root discoverable.
        sys.path.insert(0, root_text)
    try:
        processing = importlib.import_module("processing.image_processing")
        frame_storage = importlib.import_module("storage.frame_storage")
        image_storage = importlib.import_module("storage.image_storage")
        database_operations = importlib.import_module("database.database_operations")
        retrieval = importlib.import_module("database.multimedia_retrieval")
        timeline = importlib.import_module("database.frame_timeline")
    except (ImportError, ModuleNotFoundError) as exc:
        raise RepositoryError(
            "Real multimedia mode requires multimedia/requirements.txt dependencies."
        ) from exc
    return PostgresMultimediaFunctions(
        evaluate_frame=processing.evaluate_frame,
        store_frame=frame_storage.store_frame,
        get_frame=database_operations.get_frame,
        load_image=image_storage.load_image,
        save_ocr=database_operations.save_ocr,
        save_object=database_operations.save_object,
        save_embedding=database_operations.save_embedding,
        search_multimedia_frames=retrieval.search_multimedia_frames,
        list_session_frames=timeline.list_session_frames,
    )


class PostgresMultimediaRepository:
    """Synchronous V1 repository; the coordinator runs it off the event loop."""

    def __init__(self, functions: PostgresMultimediaFunctions | None = None) -> None:
        self._functions = functions or load_postgres_functions()

    def evaluate_frame(self, candidate: FrameCandidate) -> FrameEvaluation:
        try:
            processed, blur_score, accepted = self._functions.evaluate_frame(
                candidate.image_bgr
            )
            score = float(blur_score)
            if not math.isfinite(score):
                raise ValueError("The blur score must be finite.")
            accepted = bool(accepted)
        except Exception as exc:
            raise RepositoryError("Frame evaluation failed.") from exc
        return FrameEvaluation(
            candidate=candidate,
            processed_image_bgr=processed,
            blur_score=score,
            accepted=accepted,
            rejection_reason=None if accepted else "quality_rejected",
        )

    def store_frame(self, evaluation: FrameEvaluation) -> StoredFrame:
        if not evaluation.accepted:
            raise RepositoryError("Rejected frames cannot be persisted.")
        try:
            frame_id, media_key = self._functions.store_frame(
                evaluation.candidate.session_id,
                evaluation.candidate.captured_at,
                evaluation.processed_image_bgr,
                evaluation.blur_score,
            )
            height, width = evaluation.processed_image_bgr.shape[:2]
            return StoredFrame(
                frame_id=str(frame_id),
                session_id=evaluation.candidate.session_id,
                captured_at=evaluation.candidate.captured_at,
                media_key=str(media_key).replace("\\", "/"),
                width=width,
                height=height,
                quality={"blur_score": evaluation.blur_score, "accepted": True},
            )
        except RepositoryError:
            raise
        except Exception as exc:
            raise RepositoryError("Frame storage failed.") from exc

    def get_frame(self, frame_id: str) -> RetrievedFrame:
        try:
            metadata = self._functions.get_frame(frame_id)
            if metadata is None:
                raise FrameNotFoundError(f"Frame {frame_id} was not found.")
            image_path = _metadata_string(metadata["image_path"], "image_path")
            session_id = _metadata_string(metadata["session_id"], "session_id")
            stored_frame_id = _metadata_frame_id(metadata["frame_id"])
            captured_at = metadata["captured_at"]
            if not isinstance(captured_at, datetime):
                raise ValueError("Frame metadata has no datetime capture timestamp.")
            width = _metadata_positive_integer(metadata["image_width"], "image_width")
            height = _metadata_positive_integer(metadata["image_height"], "image_height")
            blur_score = _metadata_finite_number(metadata["blur_score"], "blur_score")
            is_good = _metadata_boolean(metadata["is_good"], "is_good")
            image = self._functions.load_image(image_path)
            stored = StoredFrame(
                frame_id=stored_frame_id,
                session_id=session_id,
                captured_at=captured_at,
                media_key=image_path.replace("\\", "/"),
                width=width,
                height=height,
                quality={"blur_score": blur_score, "accepted": is_good},
            )
            retrieved = RetrievedFrame(stored, image)
            if retrieved.image_bgr.shape[:2] != (height, width):
                raise ValueError("Frame image dimensions do not match stored metadata.")
            return retrieved
        except FrameNotFoundError:
            raise
        except Exception as exc:
            raise RepositoryError("Frame readback failed.") from exc

    def store_ocr(
        self,
        frame_id: str,
        recognized_text: str,
        confidence: float | None = None,
        bbox: list[int] | None = None,
    ) -> str:
        function = self._functions.save_ocr
        if function is None:
            raise RepositoryError("OCR persistence is unavailable.")
        try:
            return str(function(frame_id, recognized_text, confidence, bbox))
        except Exception as exc:
            raise RepositoryError("OCR persistence failed.") from exc

    def store_object(
        self,
        frame_id: str,
        label: str,
        confidence: float,
        bbox: list[int],
    ) -> str:
        function = self._functions.save_object
        if function is None:
            raise RepositoryError("Object persistence is unavailable.")
        try:
            return str(function(frame_id, label, confidence, bbox))
        except Exception as exc:
            raise RepositoryError("Object persistence failed.") from exc

    def store_embedding(self, frame_id: str, embedding: list[float]) -> str:
        function = self._functions.save_embedding
        if function is None:
            raise RepositoryError("Embedding persistence is unavailable.")
        try:
            return str(function(frame_id, embedding))
        except Exception as exc:
            raise RepositoryError("Embedding persistence failed.") from exc

    def list_session_frames(self, session_id: str, limit: int = 30) -> list[dict[str, object]]:
        function = self._functions.list_session_frames
        if function is None:
            raise RepositoryError("Frame timeline is unavailable.")
        try:
            rows = function(session_id, limit)
        except Exception as exc:
            raise RepositoryError("Frame timeline failed.") from exc
        return [{**row, "frame_id": str(row["frame_id"])} for row in rows]

    def search_multimedia_frames(
        self,
        query_embedding: list[float],
        query_text: str,
        limit: int,
        session_id: str | None = None,
        start_time: datetime | None = None,
        end_time: datetime | None = None,
        owner_id: str | None = None,
    ) -> list[dict[str, object]]:
        function = self._functions.search_multimedia_frames
        if function is None:
            raise RepositoryError("Multimedia retrieval is unavailable.")
        try:
            return function(
                query_embedding,
                query_text,
                limit=limit,
                session_id=session_id,
                start_time=start_time,
                end_time=end_time,
                owner_id=owner_id,
            )
        except Exception as exc:
            raise RepositoryError("Multimedia retrieval failed.") from exc


def _metadata_string(value: object, field: str) -> str:
    if not isinstance(value, str) or not value:
        raise ValueError(f"Frame metadata {field} must be a nonempty string.")
    return value


def _metadata_frame_id(value: object) -> str:
    if isinstance(value, bool) or not isinstance(value, (str, int, np.integer)):
        raise ValueError("Frame metadata frame_id must be a string or integer.")
    frame_id = str(value)
    if not frame_id:
        raise ValueError("Frame metadata frame_id must not be empty.")
    return frame_id


def _metadata_positive_integer(value: object, field: str) -> int:
    if isinstance(value, (bool, np.bool_)) or not isinstance(value, (int, np.integer)):
        raise ValueError(f"Frame metadata {field} must be an integer.")
    result = int(value)
    if result < 1:
        raise ValueError(f"Frame metadata {field} must be positive.")
    return result


def _metadata_finite_number(value: object, field: str) -> float:
    if isinstance(value, (bool, np.bool_)) or not isinstance(
        value, (int, float, np.integer, np.floating)
    ):
        raise ValueError(f"Frame metadata {field} must be numeric.")
    result = float(value)
    if not math.isfinite(result):
        raise ValueError(f"Frame metadata {field} must be finite.")
    return result


def _metadata_boolean(value: object, field: str) -> bool:
    if not isinstance(value, (bool, np.bool_)):
        raise ValueError(f"Frame metadata {field} must be boolean.")
    return bool(value)
