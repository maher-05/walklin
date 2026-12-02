import asyncio
from datetime import datetime, timezone

import numpy as np
import pytest

from app.multimedia.coordinator import MultimediaCoordinator
from app.multimedia.contracts import StoredFrame
from app.multimedia.mock_repository import MockMultimediaRepository
from app.multimedia.runtime import AutomaticAnalysis, MultimediaRuntime
from app.api.objects import DetectionFlightGate
from app.api.ocr import OCRFlightGate


def frame() -> np.ndarray:
    value = np.zeros((16, 16, 3), dtype=np.uint8)
    value[::2, ::2] = 255
    return value


class FakeGate:
    def __init__(self, response):
        self.response = response
        self.calls = []

    async def run(self, *args):
        self.calls.append(args)
        return self.response


class FailingGate(FakeGate):
    async def run(self, *args):
        self.calls.append(args)
        raise RuntimeError("injected worker failure")


def test_automatic_analysis_persists_exact_stored_frame(monkeypatch):
    async def scenario():
        ocr = FakeGate({"text": "hello"})
        yolo = FakeGate({"detections": [{"label": "cup", "confidence": 0.8, "bbox_xyxy": [1, 2, 8, 9]}]})
        monkeypatch.setattr("app.api.ocr.ocr_flight_gate", ocr)
        monkeypatch.setattr("app.api.objects.detection_flight_gate", yolo)
        repository = MockMultimediaRepository()
        coordinator = MultimediaCoordinator(repository)
        await coordinator.start()
        await coordinator.session_created("session-a")
        automatic = AutomaticAnalysis(coordinator, cooldown_seconds=0)
        await automatic.start()
        coordinator.set_frame_stored_callback(automatic.submit)
        captured = datetime(2026, 1, 1, tzinfo=timezone.utc)
        assert coordinator.submit_sample("session-a", captured, frame())
        await coordinator.queue.join()
        await automatic.queue.join()
        source = coordinator.get_source_frame("session-a", captured)
        assert source is not None
        assert repository._ocr_by_frame[source.frame_id] == "hello"
        assert repository._objects_by_frame[source.frame_id][0]["label"] == "cup"
        assert automatic.stats.ocr_successes == 1
        assert automatic.stats.yolo_successes == 1
        await automatic.shutdown()
        await coordinator.shutdown()

    asyncio.run(scenario())


def test_duplicate_notifications_and_queue_overflow_are_bounded():
    async def scenario():
        repository = MockMultimediaRepository()
        coordinator = MultimediaCoordinator(repository)
        await coordinator.start()
        await coordinator.session_created("session-a")
        automatic = AutomaticAnalysis(coordinator, queue_capacity=1, cooldown_seconds=0)
        stored = None
        captured = datetime(2026, 1, 1, tzinfo=timezone.utc)
        # A callback is only emitted after storage, so fill the bounded queue
        # with a valid StoredFrame produced by the coordinator itself.
        coordinator.set_frame_stored_callback(lambda value: None)
        assert coordinator.submit_sample("session-a", captured, frame())
        await coordinator.queue.join()
        stored = coordinator.get_source_frame("session-a", captured)
        assert stored is not None
        stored_frame = repository.get_frame(stored.frame_id).stored
        assert automatic.submit(stored_frame)
        assert not automatic.submit(stored_frame)
        second = stored_frame.__class__(
            frame_id="mock-frame-99999999", session_id="session-a",
            captured_at=datetime(2026, 1, 1, 0, 0, 1, tzinfo=timezone.utc),
            media_key="mock/second.jpg", width=16, height=16,
        )
        assert not automatic.submit(second)
        assert automatic.stats.duplicate_notifications == 1
        assert automatic.stats.dropped == 1
        await automatic.shutdown()
        await coordinator.shutdown()

    asyncio.run(scenario())


def test_closed_session_does_not_persist_late_results(monkeypatch):
    async def scenario():
        class BlockingGate(FakeGate):
            def __init__(self, response):
                super().__init__(response)
                self.started = asyncio.Event()
                self.release = asyncio.Event()

            async def run(self, *args):
                self.started.set()
                await self.release.wait()
                return self.response

        ocr = BlockingGate({"text": "late"})
        yolo = FakeGate({"detections": []})
        monkeypatch.setattr("app.api.ocr.ocr_flight_gate", ocr)
        monkeypatch.setattr("app.api.objects.detection_flight_gate", yolo)
        repository = MockMultimediaRepository()
        coordinator = MultimediaCoordinator(repository)
        await coordinator.start()
        await coordinator.session_created("session-a")
        automatic = AutomaticAnalysis(coordinator, cooldown_seconds=0)
        await automatic.start()
        coordinator.set_frame_stored_callback(automatic.submit)
        captured = datetime(2026, 1, 1, tzinfo=timezone.utc)
        assert coordinator.submit_sample("session-a", captured, frame())
        await coordinator.queue.join()
        await ocr.started.wait()
        source = coordinator.get_source_frame("session-a", captured)
        assert source is not None
        await coordinator.end_session("session-a")
        ocr.release.set()
        await automatic.queue.join()
        assert source.frame_id not in repository._ocr_by_frame
        await automatic.shutdown()
        await coordinator.shutdown()

    asyncio.run(scenario())


def test_runtime_defaults_automatic_analysis_off(monkeypatch):
    class FakeStream:
        def set_frame_subscriber(self, value):
            self.subscriber = value

    async def scenario():
        monkeypatch.setenv("WALKLIN_MULTIMEDIA_MODE", "mock")
        monkeypatch.delenv("WALKLIN_AUTO_ANALYSIS_ENABLED", raising=False)
        runtime = MultimediaRuntime()
        stream = FakeStream()
        await runtime.start(stream)
        assert runtime.automatic_analysis is None
        await runtime.shutdown(stream)

    asyncio.run(scenario())


def test_ocr_failure_does_not_prevent_yolo(monkeypatch):
    async def scenario():
        monkeypatch.setattr("app.api.ocr.ocr_flight_gate", FailingGate({}))
        monkeypatch.setattr(
            "app.api.objects.detection_flight_gate",
            FakeGate({"image_width": 16, "image_height": 16, "detections": [{"label": "cup", "confidence": 0.8, "bbox_xyxy": [1, 2, 8, 9]}]}),
        )
        repository = MockMultimediaRepository()
        coordinator = MultimediaCoordinator(repository)
        await coordinator.start()
        await coordinator.session_created("failure-a")
        automatic = AutomaticAnalysis(coordinator, cooldown_seconds=0)
        await automatic.start()
        coordinator.set_frame_stored_callback(automatic.submit)
        captured = datetime(2026, 1, 1, 0, 0, 2, tzinfo=timezone.utc)
        assert coordinator.submit_sample("failure-a", captured, frame())
        await coordinator.queue.join(); await automatic.queue.join()
        source = coordinator.get_source_frame("failure-a", captured)
        assert source is not None
        assert source.frame_id in repository._objects_by_frame
        assert automatic.stats.ocr_failures == 1
        assert automatic.stats.yolo_successes == 1
        await automatic.shutdown(); await coordinator.shutdown()

    asyncio.run(scenario())


def test_yolo_failure_does_not_prevent_ocr(monkeypatch):
    async def scenario():
        monkeypatch.setattr("app.api.ocr.ocr_flight_gate", FakeGate({"text": "sign"}))
        monkeypatch.setattr("app.api.objects.detection_flight_gate", FailingGate({}))
        repository = MockMultimediaRepository()
        coordinator = MultimediaCoordinator(repository)
        await coordinator.start(); await coordinator.session_created("failure-b")
        automatic = AutomaticAnalysis(coordinator, cooldown_seconds=0)
        await automatic.start(); coordinator.set_frame_stored_callback(automatic.submit)
        captured = datetime(2026, 1, 1, 0, 0, 3, tzinfo=timezone.utc)
        assert coordinator.submit_sample("failure-b", captured, frame())
        await coordinator.queue.join(); await automatic.queue.join()
        source = coordinator.get_source_frame("failure-b", captured)
        assert source is not None
        assert repository._ocr_by_frame[source.frame_id] == "sign"
        assert automatic.stats.ocr_successes == 1
        assert automatic.stats.yolo_failures == 1
        await automatic.shutdown(); await coordinator.shutdown()

    asyncio.run(scenario())


def test_openclip_and_automatic_callbacks_both_receive_stored_frame():
    received = []
    automatic = []
    callback = MultimediaRuntime._fanout_callbacks([received.append, automatic.append])
    repository = MockMultimediaRepository()
    coordinator = MultimediaCoordinator(repository)
    # The callback contract is synchronous and does not perform persistence.
    value = None
    async def scenario():
        nonlocal value
        await coordinator.start(); await coordinator.session_created("fanout")
        coordinator.set_frame_stored_callback(callback)
        captured = datetime(2026, 1, 1, 0, 0, 4, tzinfo=timezone.utc)
        assert coordinator.submit_sample("fanout", captured, frame())
        await coordinator.queue.join()
        source = coordinator.get_source_frame("fanout", captured)
        assert source is not None
        value = repository.get_frame(source.frame_id).stored
        # Generation is an in-memory lifecycle fence added by the coordinator;
        # the repository's read-back contract intentionally does not persist it.
        assert received[0].frame_id == value.frame_id
        assert received[0].session_id == value.session_id
        assert received[0].captured_at == value.captured_at
        assert received[0].generation == 1
        assert automatic[0] == received[0]
        await coordinator.shutdown()
    asyncio.run(scenario())


def test_invalid_boxes_are_not_persisted(monkeypatch):
    async def scenario():
        monkeypatch.setattr("app.api.ocr.ocr_flight_gate", FakeGate({"text": ""}))
        monkeypatch.setattr(
            "app.api.objects.detection_flight_gate",
            FakeGate({"image_width": 16, "image_height": 16, "detections": [
                {"label": "bad", "confidence": 0.9, "bbox_xyxy": [-1, 0, 4, 5]},
                {"label": "nan", "confidence": 0.9, "bbox_xyxy": [1, 2, float("nan"), 5]},
            ]}),
        )
        repository = MockMultimediaRepository()
        coordinator = MultimediaCoordinator(repository)
        await coordinator.start(); await coordinator.session_created("reject")
        automatic = AutomaticAnalysis(coordinator, cooldown_seconds=0)
        await automatic.start(); coordinator.set_frame_stored_callback(automatic.submit)
        assert coordinator.submit_sample("reject", datetime(2026, 1, 1, tzinfo=timezone.utc), frame())
        await coordinator.queue.join(); await automatic.queue.join()
        assert automatic.stats.ocr_successes == 1
        assert automatic.stats.yolo_successes == 1
        assert repository._objects_by_frame == {}
        await automatic.shutdown(); await coordinator.shutdown()
    asyncio.run(scenario())


def test_novelty_rejected_frames_never_reach_automatic_analysis(monkeypatch):
    async def scenario():
        ocr = FakeGate({"text": "unexpected"})
        yolo = FakeGate({"detections": []})
        monkeypatch.setattr("app.api.ocr.ocr_flight_gate", ocr)
        monkeypatch.setattr("app.api.objects.detection_flight_gate", yolo)
        repository = MockMultimediaRepository()
        coordinator = MultimediaCoordinator(repository, novelty_evaluator=lambda *args: (False, 0.0))
        await coordinator.start(); await coordinator.session_created("novelty")
        automatic = AutomaticAnalysis(coordinator, cooldown_seconds=0)
        await automatic.start(); coordinator.set_frame_stored_callback(automatic.submit)
        assert coordinator.submit_sample("novelty", datetime(2026, 1, 1, 0, 0, 6, tzinfo=timezone.utc), frame())
        await coordinator.queue.join()
        await asyncio.sleep(0)
        assert automatic.stats.queued == 0
        assert not ocr.calls and not yolo.calls
        await automatic.shutdown(); await coordinator.shutdown()
    asyncio.run(scenario())


def test_manual_and_automatic_ocr_share_one_flight_gate(monkeypatch):
    async def scenario():
        import threading
        from app.api.ocr import OCRFlightGate

        started = threading.Event()
        release = threading.Event()
        active = 0
        peak = 0

        def recognize(*args):
            nonlocal active, peak
            active += 1; peak = max(peak, active); started.set()
            release.wait(timeout=2)
            active -= 1
            return {"text": "ok"}

        gate = OCRFlightGate()
        monkeypatch.setattr("app.api.ocr.recognize", recognize)
        monkeypatch.setattr("app.api.ocr._flight_gate", gate)
        monkeypatch.setattr("app.api.ocr.ocr_flight_gate", gate)
        monkeypatch.setattr("app.api.objects.detection_flight_gate", FakeGate({"detections": []}))
        repository = MockMultimediaRepository()
        coordinator = MultimediaCoordinator(repository)
        await coordinator.start(); await coordinator.session_created("gate")
        automatic = AutomaticAnalysis(coordinator, cooldown_seconds=0, timeout_seconds=2)
        await automatic.start(); coordinator.set_frame_stored_callback(automatic.submit)
        captured = datetime(2026, 1, 1, 0, 0, 7, tzinfo=timezone.utc)
        assert coordinator.submit_sample("gate", captured, frame())
        await coordinator.queue.join()
        assert await asyncio.to_thread(started.wait, 1)
        with pytest.raises(Exception) as error:
            await gate.run(frame(), "en", 1)
        assert type(error.value).__name__ == "AIEngineBusy"
        release.set()
        await automatic.queue.join()
        assert peak == 1
        await automatic.shutdown(); await coordinator.shutdown()

    asyncio.run(scenario())


def test_worker_timeout_is_counted_without_unbounded_queue(monkeypatch):
    async def scenario():
        class TimeoutGate(FakeGate):
            async def run(self, *args):
                raise asyncio.TimeoutError()
        monkeypatch.setattr("app.api.ocr.ocr_flight_gate", TimeoutGate({}))
        monkeypatch.setattr("app.api.objects.detection_flight_gate", FakeGate({"detections": []}))
        repository = MockMultimediaRepository()
        coordinator = MultimediaCoordinator(repository)
        await coordinator.start(); await coordinator.session_created("timeout")
        automatic = AutomaticAnalysis(coordinator, queue_capacity=1, cooldown_seconds=0)
        await automatic.start()
        stored = []
        coordinator.set_frame_stored_callback(stored.append)
        for second in (8, 9, 10):
            assert coordinator.submit_sample("timeout", datetime(2026, 1, 1, 0, 0, second, tzinfo=timezone.utc), frame())
        await coordinator.queue.join()
        for item in stored:
            automatic.submit(item)
        assert automatic.queue.qsize() <= 1
        await automatic.queue.join()
        assert automatic.stats.timeouts >= 1
        assert automatic.queue.qsize() <= 1
        await automatic.shutdown(); await coordinator.shutdown()
    asyncio.run(scenario())


def test_automatic_yolo_timeout_is_counted(monkeypatch):
    async def scenario():
        monkeypatch.setattr("app.api.ocr.ocr_flight_gate", FakeGate({"text": ""}))

        class TimeoutGate(FakeGate):
            async def run(self, *args):
                raise asyncio.TimeoutError()

        monkeypatch.setattr("app.api.objects.detection_flight_gate", TimeoutGate({}))
        repository = MockMultimediaRepository()
        coordinator = MultimediaCoordinator(repository)
        await coordinator.start(); await coordinator.session_created("yolo-timeout")
        automatic = AutomaticAnalysis(coordinator, cooldown_seconds=0)
        await automatic.start(); coordinator.set_frame_stored_callback(automatic.submit)
        assert coordinator.submit_sample("yolo-timeout", datetime(2026, 1, 1, 0, 0, 14, tzinfo=timezone.utc), frame())
        await coordinator.queue.join(); await automatic.queue.join()
        assert automatic.stats.yolo_failures == 1
        assert automatic.stats.timeouts == 1
        await automatic.shutdown(); await coordinator.shutdown()
    asyncio.run(scenario())


def test_shutdown_cancels_inflight_read_without_leaking_queue_task():
    async def scenario():
        # Use threading events because get_frame runs in a Python thread.
        import threading
        class BlockingRepository(MockMultimediaRepository):
            def __init__(self):
                super().__init__(); self.started = threading.Event(); self.release = threading.Event()
            def get_frame(self, frame_id):
                self.started.set(); self.release.wait(timeout=2)
                return super().get_frame(frame_id)
        repository = BlockingRepository()
        coordinator = MultimediaCoordinator(repository)
        await coordinator.start(); await coordinator.session_created("shutdown")
        automatic = AutomaticAnalysis(coordinator, cooldown_seconds=0)
        await automatic.start()
        captured = datetime(2026, 1, 1, 0, 0, 5, tzinfo=timezone.utc)
        assert coordinator.submit_sample("shutdown", captured, frame())
        await coordinator.queue.join()
        source = coordinator.get_source_frame("shutdown", captured)
        assert source is not None
        assert automatic.submit(repository.get_frame(source.frame_id).stored)
        assert await asyncio.to_thread(repository.started.wait, 1)
        await automatic.shutdown()
        assert automatic.queue.qsize() == 0
        repository.release.set()
        await coordinator.shutdown()
    asyncio.run(scenario())


def test_session_close_waits_for_blocked_ocr_metadata_write():
    async def scenario():
        import threading

        class BlockingRepository(MockMultimediaRepository):
            def __init__(self):
                super().__init__(); self.started = threading.Event(); self.release = threading.Event()
            def store_ocr(self, frame_id, recognized_text, confidence=None, bbox=None):
                self.started.set(); self.release.wait(timeout=2)
                return super().store_ocr(frame_id, recognized_text, confidence, bbox)

        repository = BlockingRepository()
        coordinator = MultimediaCoordinator(repository)
        await coordinator.start(); await coordinator.session_created("write-a")
        captured = datetime(2026, 1, 1, 0, 0, 11, tzinfo=timezone.utc)
        assert coordinator.submit_sample("write-a", captured, frame())
        await coordinator.queue.join()
        source = coordinator.get_source_frame("write-a", captured)
        assert source is not None
        write = asyncio.create_task(
            coordinator.run_metadata_write(
                source, lambda: repository.store_ocr(source.frame_id, "text")
            )
        )
        assert await asyncio.to_thread(repository.started.wait, 1)
        closing = asyncio.create_task(coordinator.end_session("write-a"))
        await asyncio.sleep(0)
        assert not closing.done()
        repository.release.set()
        await write; await closing
        assert repository._ocr_by_frame[source.frame_id] == "text"
        assert not coordinator.source_is_current(source)
        await coordinator.shutdown()

    asyncio.run(scenario())


def test_shutdown_waits_for_blocked_object_metadata_write():
    async def scenario():
        import threading

        class BlockingRepository(MockMultimediaRepository):
            def __init__(self):
                super().__init__(); self.started = threading.Event(); self.release = threading.Event()
            def store_object(self, frame_id, label, confidence, bbox):
                self.started.set(); self.release.wait(timeout=2)
                return super().store_object(frame_id, label, confidence, bbox)

        repository = BlockingRepository()
        coordinator = MultimediaCoordinator(repository)
        await coordinator.start(); await coordinator.session_created("write-b")
        captured = datetime(2026, 1, 1, 0, 0, 12, tzinfo=timezone.utc)
        assert coordinator.submit_sample("write-b", captured, frame())
        await coordinator.queue.join()
        source = coordinator.get_source_frame("write-b", captured)
        assert source is not None
        write = asyncio.create_task(
            coordinator.run_metadata_write(
                source, lambda: repository.store_object(source.frame_id, "cup", 0.8, [1, 2, 8, 9])
            )
        )
        assert await asyncio.to_thread(repository.started.wait, 1)
        stopping = asyncio.create_task(coordinator.shutdown())
        await asyncio.sleep(0)
        assert not stopping.done()
        repository.release.set()
        await write; await stopping
        assert repository._objects_by_frame[source.frame_id]

    asyncio.run(scenario())


def test_yolo_gate_honors_automatic_timeout_and_preserves_manual_default(monkeypatch):
    async def scenario():
        import threading

        started = threading.Event(); release = threading.Event(); seen_timeouts = []
        def detect(image, timeout):
            seen_timeouts.append(timeout); started.set(); release.wait(timeout=2)
            return {"detections": []}

        monkeypatch.setattr("app.api.objects.detect_objects", detect)
        gate = DetectionFlightGate()
        with pytest.raises(asyncio.TimeoutError):
            await gate.run(frame(), timeout_seconds=0.01)
        with pytest.raises(Exception) as busy:
            await gate.run(frame(), timeout_seconds=0.01)
        assert type(busy.value).__name__ == "AIEngineBusy"
        release.set()
        await asyncio.sleep(0.05)
        await gate.run(frame())
        assert seen_timeouts[0] == 0.01
        assert seen_timeouts[-1] == 20.0

    asyncio.run(scenario())


def test_session_close_fences_partial_yolo_persistence(monkeypatch):
    async def scenario():
        import threading

        class BlockingRepository(MockMultimediaRepository):
            def __init__(self):
                super().__init__(); self.started = threading.Event(); self.release = threading.Event(); self.calls = 0
            def store_object(self, frame_id, label, confidence, bbox):
                self.calls += 1
                if self.calls == 1:
                    self.started.set(); self.release.wait(timeout=2)
                return super().store_object(frame_id, label, confidence, bbox)

        monkeypatch.setattr("app.api.ocr.ocr_flight_gate", FakeGate({"text": ""}))
        monkeypatch.setattr("app.api.objects.detection_flight_gate", FakeGate({
            "image_width": 16, "image_height": 16,
            "detections": [
                {"label": "one", "confidence": 0.8, "bbox_xyxy": [1, 2, 8, 9]},
                {"label": "two", "confidence": 0.7, "bbox_xyxy": [2, 3, 9, 10]},
            ],
        }))
        repository = BlockingRepository()
        coordinator = MultimediaCoordinator(repository)
        await coordinator.start(); await coordinator.session_created("partial")
        automatic = AutomaticAnalysis(coordinator, cooldown_seconds=0)
        await automatic.start(); coordinator.set_frame_stored_callback(automatic.submit)
        captured = datetime(2026, 1, 1, 0, 0, 13, tzinfo=timezone.utc)
        assert coordinator.submit_sample("partial", captured, frame())
        await coordinator.queue.join(); await asyncio.to_thread(repository.started.wait, 1)
        source = coordinator.get_source_frame("partial", captured)
        assert source is not None
        closing = asyncio.create_task(coordinator.end_session("partial"))
        await asyncio.sleep(0)
        repository.release.set()
        await automatic.queue.join(); await closing
        assert len(repository._objects_by_frame[source.frame_id]) == 1
        await automatic.shutdown(); await coordinator.shutdown()
    asyncio.run(scenario())


def test_actual_runtime_registers_embedding_and_automatic_callbacks(monkeypatch):
    async def scenario():
        class FakeStream:
            def set_frame_subscriber(self, value):
                self.subscriber = value

        class FakeIndexer:
            def __init__(self, repository, **kwargs): self.received = []
            def submit(self, value): self.received.append(value); return True
            def close(self): pass

        repository = MockMultimediaRepository()
        monkeypatch.setattr("app.multimedia.runtime.PostgresMultimediaRepository", lambda: repository)
        monkeypatch.setattr("app.multimedia.runtime.EmbeddingIndexer", FakeIndexer)
        monkeypatch.setattr("app.multimedia.runtime.memory_store.enabled_owner_ids", lambda: set())
        monkeypatch.setenv("WALKLIN_MULTIMEDIA_MODE", "real")
        monkeypatch.setenv("WALKLIN_MULTIMEDIA_EMBEDDINGS", "1")
        monkeypatch.setenv("WALKLIN_AUTO_ANALYSIS_ENABLED", "1")
        runtime = MultimediaRuntime()
        stream = FakeStream()
        await runtime.start(stream)
        assert runtime.embedding_indexer is not None
        assert runtime.automatic_analysis is not None
        stored = StoredFrame("frame-1", "session-1", datetime(2026, 1, 1, tzinfo=timezone.utc), "storage/frame.jpg", 16, 16)
        runtime.coordinator._on_frame_stored(stored)
        assert runtime.embedding_indexer.received == [stored]
        assert runtime.automatic_analysis.stats.queued == 1
        await runtime.shutdown(stream)

    asyncio.run(scenario())
