from concurrent.futures import ThreadPoolExecutor
from collections.abc import Callable
from datetime import datetime, timedelta, timezone
import os
from pathlib import Path
from threading import Lock

import numpy as np
import pytest

from app.multimedia.contracts import FrameCandidate, FrameNotFoundError, RepositoryError
from app.multimedia.postgres_repository import (
    FrameMetadata,
    PostgresMultimediaFunctions,
    PostgresMultimediaRepository,
    _metadata_boolean,
    _metadata_finite_number,
    _metadata_positive_integer,
    load_multimedia_environment,
)


MetadataValidator = Callable[[object, str], object]


def candidate() -> FrameCandidate:
    image = np.zeros((8, 10, 3), dtype=np.uint8)
    image[::2, ::2] = 255
    return FrameCandidate(
        session_id="application-session",
        captured_at=datetime(2026, 11, 14, 12, 0, 0, 123456, tzinfo=timezone.utc),
        image_bgr=image,
        candidate_key="application-session:2026-11-14T12:00:00.123456+00:00",
    )


def stored_metadata() -> FrameMetadata:
    return {
        "frame_id": np.int64(42),
        "session_id": "application-session",
        "image_path": "storage/frames/42.jpg",
        "captured_at": candidate().captured_at,
        "image_width": np.int64(5),
        "image_height": np.int64(4),
        "blur_score": np.float64(123.5),
        "is_good": np.bool_(True),
    }


def test_adapter_preserves_candidate_timestamp_and_reads_back_bgr() -> None:
    calls: dict[str, object] = {}
    stored_image = np.full((4, 5, 3), 17, dtype=np.uint8)

    def evaluate(image_bgr: np.ndarray):
        assert not np.shares_memory(image_bgr, stored_image)
        return stored_image, 123.5, True

    def store(session_id, captured_at, image_bgr, blur_score):
        calls.update(
            session_id=session_id,
            captured_at=captured_at,
            image=image_bgr.copy(),
            blur_score=blur_score,
        )
        return 42, "storage\\frames\\42.jpg"

    functions = PostgresMultimediaFunctions(
        evaluate_frame=evaluate,
        store_frame=store,
        get_frame=lambda frame_id: stored_metadata(),
        load_image=lambda image_path: stored_image,
    )
    repository = PostgresMultimediaRepository(functions)

    evaluation = repository.evaluate_frame(candidate())
    stored = repository.store_frame(evaluation)
    readback = repository.get_frame(stored.frame_id)

    assert calls["session_id"] == "application-session"
    assert calls["captured_at"] == candidate().captured_at
    assert calls["blur_score"] == 123.5
    assert stored.frame_id == "42"
    assert stored.media_key == "storage/frames/42.jpg"
    assert (stored.width, stored.height) == (5, 4)
    assert np.array_equal(readback.image_bgr, stored_image)
    assert not np.shares_memory(readback.image_bgr, stored_image)


def test_adapter_rejects_quality_failures_without_storage() -> None:
    def should_not_store(*args):
        raise AssertionError("Rejected frames must not be stored")

    repository = PostgresMultimediaRepository(
        PostgresMultimediaFunctions(
            evaluate_frame=lambda image: (image, 0.0, False),
            store_frame=should_not_store,
            get_frame=lambda frame_id: None,
            load_image=lambda image_path: np.zeros((1, 1, 3), dtype=np.uint8),
        )
    )

    evaluation = repository.evaluate_frame(candidate())
    assert not evaluation.accepted
    assert evaluation.rejection_reason == "quality_rejected"
    with pytest.raises(RepositoryError, match="Rejected frames"):
        repository.store_frame(evaluation)


def test_adapter_translates_storage_and_readback_failures() -> None:
    repository = PostgresMultimediaRepository(
        PostgresMultimediaFunctions(
            evaluate_frame=lambda image: (image, 2.0, True),
            store_frame=lambda *args: (_ for _ in ()).throw(OSError("disk unavailable")),
            get_frame=lambda frame_id: None,
            load_image=lambda image_path: np.zeros((1, 1, 3), dtype=np.uint8),
        )
    )
    with pytest.raises(RepositoryError, match="storage failed"):
        repository.store_frame(repository.evaluate_frame(candidate()))
    with pytest.raises(FrameNotFoundError):
        repository.get_frame("missing")


def test_adapter_rejects_invalid_typed_metadata() -> None:
    def assert_readback_rejected(metadata: FrameMetadata) -> None:
        repository = PostgresMultimediaRepository(
            PostgresMultimediaFunctions(
                evaluate_frame=lambda image: (image, 2.0, True),
                store_frame=lambda *args: (1, "storage/frames/1.jpg"),
                get_frame=lambda frame_id: metadata,
                load_image=lambda image_path: np.zeros((4, 5, 3), dtype=np.uint8),
            )
        )
        with pytest.raises(RepositoryError, match="readback failed"):
            repository.get_frame("42")

    metadata = stored_metadata()
    metadata["image_width"] = 0
    assert_readback_rejected(metadata)

    metadata = stored_metadata()
    metadata["blur_score"] = float("nan")
    assert_readback_rejected(metadata)

    metadata = stored_metadata()
    metadata["image_path"] = ""
    assert_readback_rejected(metadata)

    metadata = stored_metadata()
    metadata["session_id"] = ""
    assert_readback_rejected(metadata)


@pytest.mark.parametrize(
    ("validator", "invalid_value"),
    [
        (_metadata_positive_integer, None),
        (_metadata_positive_integer, []),
        (_metadata_finite_number, None),
        (_metadata_finite_number, {}),
        (_metadata_boolean, "true"),
    ],
)
def test_metadata_validators_reject_untrusted_scalar_values(
    validator: MetadataValidator, invalid_value: object
) -> None:
    with pytest.raises(ValueError):
        validator(invalid_value, "test_field")


def test_adapter_rejects_image_dimension_mismatch() -> None:
    repository = PostgresMultimediaRepository(
        PostgresMultimediaFunctions(
            evaluate_frame=lambda image: (image, 2.0, True),
            store_frame=lambda *args: (1, "storage/frames/1.jpg"),
            get_frame=lambda frame_id: stored_metadata(),
            load_image=lambda image_path: np.zeros((3, 5, 3), dtype=np.uint8),
        )
    )

    with pytest.raises(RepositoryError, match="readback failed"):
        repository.get_frame("42")


def test_adapter_reuses_the_database_duplicate_key_with_concurrent_calls() -> None:
    """The adapter must not replace capture time with a storage-time timestamp."""
    lock = Lock()
    persisted: dict[tuple[str, datetime], tuple[int, str, np.ndarray]] = {}
    calls: list[tuple[str, datetime]] = []

    def store(session_id, captured_at, image_bgr, blur_score):
        key = (session_id, captured_at)
        with lock:
            calls.append(key)
            if key not in persisted:
                frame_id = len(persisted) + 1
                persisted[key] = (
                    frame_id,
                    f"storage/frames/{frame_id}.jpg",
                    image_bgr.copy(),
                )
            frame_id, image_path, _ = persisted[key]
            return frame_id, image_path

    functions = PostgresMultimediaFunctions(
        evaluate_frame=lambda image: (image, 3.0, True),
        store_frame=store,
        get_frame=lambda frame_id: None,
        load_image=lambda image_path: np.zeros((1, 1, 3), dtype=np.uint8),
    )
    repository = PostgresMultimediaRepository(functions)
    first = repository.evaluate_frame(candidate())

    with ThreadPoolExecutor(max_workers=2) as executor:
        stored = list(executor.map(repository.store_frame, (first, first)))

    assert {result.frame_id for result in stored} == {"1"}
    assert len(persisted) == 1
    assert calls == [
        ("application-session", candidate().captured_at),
        ("application-session", candidate().captured_at),
    ]

    # The same database session can store a separate, later capture normally.
    later_candidate = FrameCandidate(
        session_id="application-session",
        captured_at=first.candidate.captured_at + timedelta(microseconds=1),
        image_bgr=first.candidate.image_bgr,
        candidate_key="later-capture",
    )
    repository.store_frame(repository.evaluate_frame(later_candidate))
    assert len(persisted) == 2


def test_real_mode_loads_local_database_environment_without_overriding_process_env(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    environment = tmp_path / ".env"
    environment.write_text(
        "DB_HOST=database.example\nDB_PORT=5433\nDB_NAME=walklin\n"
        "DB_USER=walklin_user\nDB_PASSWORD=local-secret\nIGNORED=value\n",
        encoding="utf-8",
    )
    for name in ("DB_HOST", "DB_PORT", "DB_NAME", "DB_USER", "DB_PASSWORD"):
        monkeypatch.delenv(name, raising=False)

    assert load_multimedia_environment(environment)
    assert os.environ["DB_PASSWORD"] == "local-secret"
    assert os.environ["DB_HOST"] == "database.example"

    monkeypatch.setenv("DB_PASSWORD", "deployment-secret")
    assert not load_multimedia_environment(environment)
    assert os.environ["DB_PASSWORD"] == "deployment-secret"
