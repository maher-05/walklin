
from pathlib import Path
from tempfile import TemporaryDirectory
from time import perf_counter
from statistics import mean

from PIL import Image, ImageDraw, ImageFont
from paddleocr import PaddleOCR


def create_test_image(path: Path) -> None:
    """Create a multilingual image for OCR testing."""

    image = Image.new(
        "RGB",
        (1200, 500),
        color="white",
    )

    draw = ImageDraw.Draw(image)

    font = ImageFont.truetype(
        "C:/Windows/Fonts/arial.ttf",
        size=72,
    )

    draw.text(
        (60, 40),
        "EXIT",
        fill="black",
        font=font,
    )

    draw.text(
        (60, 180),
        "BIBLIOTHÈQUE",
        fill="black",
        font=font,
    )

    draw.text(
        (60, 320),
        "ENTRÉE PRINCIPALE",
        fill="black",
        font=font,
    )

    image.save(path)


def main() -> None:
    print("Starting Walklin optimized OCR benchmark...")

    with TemporaryDirectory() as temp_dir:
        image_path = (
            Path(temp_dir) / "walklin_ocr_test.png"
        )

        create_test_image(image_path)

        print("\nLoading optimized OCR models...")

        init_start = perf_counter()

        ocr = PaddleOCR(
            lang="fr",
            ocr_version="PP-OCRv5",
            device="cpu",

            # Use a lightweight text detector.
            text_detection_model_name=(
                "PP-OCRv5_mobile_det"
            ),

            # Preserve our French/Latin recognizer.
            text_recognition_model_name=(
                "latin_PP-OCRv5_mobile_rec"
            ),

            # Limit unnecessary image scaling.
            text_det_limit_side_len=960,
            text_det_limit_type="max",

            # Disable optional document processing.
            use_doc_orientation_classify=False,
            use_doc_unwarping=False,
            use_textline_orientation=False,
        )

        initialization_seconds = (
            perf_counter() - init_start
        )

        print(
            f"\nInitialization: "
            f"{initialization_seconds:.2f} seconds"
        )

        inference_times = []

        for run_number in range(1, 5):
            start = perf_counter()

            results = ocr.predict(str(image_path))

            elapsed_ms = (
                perf_counter() - start
            ) * 1000

            inference_times.append(elapsed_ms)

            print(
                f"\nRun {run_number}: "
                f"{elapsed_ms:.2f} ms"
            )

            if run_number == 1:
                print("\nRecognized text:")

                for result in results:
                    data = result.json
                    data = data.get("res", data)

                    texts = data.get("rec_texts", [])
                    scores = data.get("rec_scores", [])

                    for text, score in zip(
                        texts,
                        scores,
                    ):
                        print(
                            f"  {text} "
                            f"({float(score):.3f})"
                        )

        warm_times = inference_times[1:]

        print("\n========== SUMMARY ==========")

        print(
            f"Initialization: "
            f"{initialization_seconds:.2f} seconds"
        )

        print(
            f"First inference: "
            f"{inference_times[0]:.2f} ms"
        )

        print(
            f"Average warm inference: "
            f"{mean(warm_times):.2f} ms"
        )

        print(
            f"Fastest warm inference: "
            f"{min(warm_times):.2f} ms"
        )

        print("=============================")


if __name__ == "__main__":
    main()
