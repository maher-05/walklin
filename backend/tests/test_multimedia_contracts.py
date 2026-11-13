from datetime import datetime, timedelta, timezone

import numpy as np
import pytest

from app.multimedia.contracts import FrameCandidate, FrameNotFoundError, InvalidFrameError
from app.multimedia.mock_repository import MockMultimediaRepository


def image(value: int = 0) -> np.ndarray:
    result = np.zeros((4, 6, 3), dtype=np.uint8)
    result[::2, ::2] = value
    return result


def candidate(
    session_id: str = "session-a", key: str = "candidate-a"
) -> FrameCandidate:
    return FrameCandidate(
        session_id=session_id,
        captured_at=datetime.now(timezone.utc),
        image_bgr=image(255),
        candidate_key=key,
    )


def test_candidate_requires_utc_bgr_and_owns_a_copy() -> None:
    source = image(255)
    frame = FrameCandidate(
        session_id="session-a",
        captured_at=datetime.now(timezone.utc),
        image_bgr=source,
        candidate_key="copy-test",
    )
    source[:, :, :] = 0

    assert not np.shares_memory(source, frame.image_bgr)
    assert frame.image_bgr[0, 0, 0] == 255

    with pytest.raises(InvalidFrameError):
        FrameCandidate("", datetime.now(timezone.utc), image(), "x")
    with pytest.raises(InvalidFrameError):
        FrameCandidate("a", datetime.now(), image(), "x")
    with pytest.raises(InvalidFrameError):
        FrameCandidate("a", datetime.now(timezone.utc), image()[:, :, :2], "x")
    with pytest.raises(InvalidFrameError):
        FrameCandidate(
            "a",
            datetime.now(timezone(timedelta(hours=1))),
            image(),
            "x",
        )


def test_mock_storage_retrieval_is_idempotent_and_session_isolated() -> None:
    repository = MockMultimediaRepository(blur_threshold=1.0)
    first = candidate("session-a", "same")
    stored = repository.store_frame(repository.evaluate_frame(first))
    same = repository.store_frame(repository.evaluate_frame(first))
    second = repository.store_frame(
        repository.evaluate_frame(candidate("session-b", "other"))
    )

    assert same.frame_id == stored.frame_id
    assert second.session_id == "session-b"
    assert repository.frame_ids_for_session("session-a") == {stored.frame_id}
    retrieved = repository.get_frame(stored.frame_id)
    assert retrieved.stored.media_key.startswith("mock/sessions/session-a/")
    assert not np.shares_memory(retrieved.image_bgr, first.image_bgr)


def test_mock_rejects_low_variance_and_bounds_memory() -> None:
    repository = MockMultimediaRepository(blur_threshold=1.0, max_frames=1)
    flat = FrameCandidate(
        "session-a", datetime.now(timezone.utc), image(), "flat"
    )
    evaluation = repository.evaluate_frame(flat)
    assert not evaluation.accepted
    assert evaluation.rejection_reason == "mock_low_variance"

    one = repository.store_frame(repository.evaluate_frame(candidate("a", "one")))
    two = repository.store_frame(repository.evaluate_frame(candidate("b", "two")))
    with pytest.raises(FrameNotFoundError):
        repository.get_frame(one.frame_id)
    assert repository.get_frame(two.frame_id).stored.frame_id == two.frame_id
