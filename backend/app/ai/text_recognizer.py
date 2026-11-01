
import threading
import time

from dataclasses import dataclass

import numpy as np
from paddleocr import PaddleOCR


@dataclass
class RecognizedText:
    text: str
    confidence: float
    bbox_xyxy: tuple[int, int, int, int] | None


@dataclass
class OCRResult:
    detection_model: str
    recognition_model: str
    inference_ms: float
    lines: list[RecognizedText]
    combined_text: str


def build_reading_order(
    lines: list[RecognizedText],
    image_width: int,
) -> str:
    """
    Produce readable text from OCR regions.

    Filters low-confidence predictions and detects
    simple two-column layouts based on text positions.
    """

    minimum_confidence = 0.60

    readable = [
        line
        for line in lines
        if line.confidence >= minimum_confidence
        and line.text.strip()
    ]

    if not readable:
        return ""

    def top(line: RecognizedText) -> int:
        if line.bbox_xyxy is None:
            return 0
        return line.bbox_xyxy[1]

    def left(line: RecognizedText) -> int:
        if line.bbox_xyxy is None:
            return 0
        return line.bbox_xyxy[0]

    def sort_by_position(
        items: list[RecognizedText],
    ) -> list[RecognizedText]:
        return sorted(
            items,
            key=lambda line: (
                top(line),
                left(line),
            ),
        )

    # Look for two groups of text that begin
    # at substantially different X positions.
    positioned = [
        line
        for line in readable
        if line.bbox_xyxy is not None
    ]

    if len(positioned) >= 10:
        sorted_by_x = sorted(
            positioned,
            key=left,
        )

        largest_gap = 0
        split_index = -1

        # Require at least four regions per column.
        for index in range(
            4,
            len(sorted_by_x) - 3,
        ):
            gap = (
                left(sorted_by_x[index])
                - left(sorted_by_x[index - 1])
            )

            if gap > largest_gap:
                largest_gap = gap
                split_index = index

        # A large separation between text starts
        # suggests two different columns.
        if (
            split_index != -1
            and largest_gap >= image_width * 0.15
        ):
            split_x = (
                left(sorted_by_x[split_index - 1])
                + left(sorted_by_x[split_index])
            ) / 2

            left_column = [
                line
                for line in readable
                if left(line) <= split_x
            ]

            right_column = [
                line
                for line in readable
                if left(line) > split_x
            ]

            left_text = "\n".join(
                line.text
                for line in sort_by_position(
                    left_column
                )
            )

            right_text = "\n".join(
                line.text
                for line in sort_by_position(
                    right_column
                )
            )

            return left_text + "\n\n" + right_text

    # Default: normal top-to-bottom reading order.
    return "\n".join(
        line.text
        for line in sort_by_position(readable)
    )


class TextRecognizer:
    """
    Local English/French OCR for Walklin.

    Uses PaddleOCR mobile detection and recognition.
    """

    def __init__(self) -> None:
        self.detection_model = (
            "PP-OCRv5_mobile_det"
        )

        self.recognition_model = (
            "latin_PP-OCRv5_mobile_rec"
        )

        self._ocr: PaddleOCR | None = None
        self._lock = threading.Lock()

    def recognize(
        self,
        image_bgr: np.ndarray,
    ) -> OCRResult:

        if (
            image_bgr.size == 0
            or image_bgr.ndim != 3
            or image_bgr.shape[2] != 3
        ):
            raise ValueError(
                "OCR requires a nonempty BGR image."
            )

        with self._lock:
            start = time.perf_counter()

            # Initialize the model only once.
            if self._ocr is None:
                self._ocr = PaddleOCR(
                    device="cpu",
                    text_detection_model_name=(
                        self.detection_model
                    ),
                    text_recognition_model_name=(
                        self.recognition_model
                    ),
                    text_det_limit_side_len=960,
                    text_det_limit_type="max",
                    use_doc_orientation_classify=False,
                    use_doc_unwarping=False,
                    use_textline_orientation=False,
                )

            predictions = self._ocr.predict(
                image_bgr
            )

            lines: list[RecognizedText] = []

            for prediction in predictions:
                payload = prediction.json
                data = payload.get(
                    "res",
                    payload,
                )

                texts = data.get(
                    "rec_texts",
                    [],
                )

                scores = data.get(
                    "rec_scores",
                    [],
                )

                boxes = data.get(
                    "rec_boxes",
                    [],
                )

                for index, (text, score) in enumerate(
                    zip(texts, scores)
                ):
                    text = str(text).strip()

                    if not text:
                        continue

                    bbox = None

                    if index < len(boxes):
                        coords = boxes[index]

                        if len(coords) == 4:
                            bbox = (
                                int(coords[0]),
                                int(coords[1]),
                                int(coords[2]),
                                int(coords[3]),
                            )

                    lines.append(
                        RecognizedText(
                            text=text,
                            confidence=round(
                                float(score),
                                3,
                            ),
                            bbox_xyxy=bbox,
                        )
                    )

            height, width = image_bgr.shape[:2]

            combined_text = build_reading_order(
                lines,
                image_width=width,
            )

            elapsed_ms = (
                time.perf_counter() - start
            ) * 1000

            return OCRResult(
                detection_model=self.detection_model,
                recognition_model=self.recognition_model,
                inference_ms=round(
                    elapsed_ms,
                    2,
                ),
                lines=lines,
                combined_text=combined_text,
            )


text_recognizer = TextRecognizer()
