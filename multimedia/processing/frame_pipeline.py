"""Session-aware quality + novelty gate for Walklin camera frames.

Call FramePipeline.process_and_store() from the ingestion endpoint.
No database or disk access happens when a frame fails quality/novelty checks.
"""
import threading

from processing.image_processing import process_frame
from processing.frame_novelty import is_novel_frame
from storage.frame_storage import store_frame


class FramePipeline:
    def __init__(self, novelty_threshold=0.06):
        if not isinstance(novelty_threshold, (int, float)) or not 0 <= novelty_threshold <= 1:
            raise ValueError("novelty_threshold must be between 0 and 1")
        self.novelty_threshold = novelty_threshold
        self._last_saved_by_session = {}
        self._lock = threading.RLock()

    def process_and_store(self, session_id, captured_at, image_bgr):
        """Returns a decision dict; frame_id/path only for successfully stored frames.

        The lock serializes this pipeline instance's decisions by session.  All
        ingesters for a session must use the same instance to get consistent
        novelty decisions.  Cross-process coordination is not provided here.
        """
        if not isinstance(session_id, str) or not session_id.strip():
            raise ValueError("session_id cannot be empty")

        processed, blur_score, sharp_enough = process_frame(image_bgr)
        if not sharp_enough:
            return {
                "stored": False, "reason": "blurry", "frame_id": None,
                "image_path": None, "blur_score": float(blur_score),
                "novelty_score": None,
            }

        with self._lock:
            previous = self._last_saved_by_session.get(session_id)
            accepted, score = is_novel_frame(
                processed, previous, threshold=self.novelty_threshold
            )
            if not accepted:
                return {
                    "stored": False, "reason": "not_novel", "frame_id": None,
                    "image_path": None, "blur_score": float(blur_score),
                    "novelty_score": score,
                }

            # Store first; do not advance novelty history on storage failure.
            frame_id, image_path = store_frame(
                session_id, captured_at, processed, blur_score
            )
            self._last_saved_by_session[session_id] = processed.copy()
            return {
                "stored": True, "reason": "stored", "frame_id": frame_id,
                "image_path": image_path, "blur_score": float(blur_score),
                "novelty_score": score,
            }

    def forget_session(self, session_id):
        """Release session image memory when the camera session ends."""
        with self._lock:
            self._last_saved_by_session.pop(session_id, None)
