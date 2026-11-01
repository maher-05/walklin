
import threading
import time

from dataclasses import dataclass

import numpy as np

from ultralytics.models import YOLO
from ultralytics.engine.results import Results


@dataclass
class DetectedObject:
    label: str
    confidence: float
    bbox_xyxy: tuple[int, int, int, int]


@dataclass
class DetectionResult:
    model_name: str
    inference_ms: float
    objects: list[DetectedObject]


class ObjectDetector:
    """
    CPU-based YOLO object detector for Walklin.

    Uses YOLO11 Extra Large to evaluate maximum
    detection accuracy in the YOLO11 model family.
    """

    def __init__(self) -> None:
        self.model_name = "yolo11m.pt"

        self._model: YOLO | None = None
        self._lock = threading.Lock()

    def detect(
        self,
        image_bgr: np.ndarray,
    ) -> DetectionResult:

        if image_bgr.size == 0:
            raise ValueError("The image is empty.")

        with self._lock:
            start_time = time.perf_counter()

            # Load model on first use.
            if self._model is None:
                self._model = YOLO(self.model_name)

            predictions = self._model.predict(
                source=image_bgr,
                device="cpu",
                imgsz=640,
                conf=0.35,
                stream=False,
                verbose=False,
            )

            objects: list[DetectedObject] = []

            result = next(iter(predictions), None)

            if isinstance(result, Results):
                boxes = result.boxes

                if boxes is not None:
                    coordinates = boxes.xyxy.tolist()
                    classes = boxes.cls.tolist()
                    confidences = boxes.conf.tolist()

                    for coords, class_id, confidence in zip(
                        coordinates,
                        classes,
                        confidences,
                    ):
                        label = result.names[int(class_id)]

                        bbox = tuple(
                            int(round(value))
                            for value in coords
                        )

                        objects.append(
                            DetectedObject(
                                label=label,
                                confidence=round(
                                    float(confidence),
                                    3,
                                ),
                                bbox_xyxy=(
                                    bbox[0],
                                    bbox[1],
                                    bbox[2],
                                    bbox[3],
                                ),
                            )
                        )

            elapsed_ms = (
                time.perf_counter() - start_time
            ) * 1000

            return DetectionResult(
                model_name=self.model_name,
                inference_ms=round(elapsed_ms, 2),
                objects=objects,
            )


object_detector = ObjectDetector()
