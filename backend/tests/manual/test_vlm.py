import base64
import io
import json
import urllib.request
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

MODEL = "qwen3-vl:2b"
OLLAMA_URL = "http://127.0.0.1:11434/api/chat"


def create_test_image() -> bytes:
    """
    Generate a simple image with a red STOP sign.
    No external image files are needed.
    """
    image = Image.new(
        "RGB",
        (640, 480),
        color=(238, 238, 238),
    )

    draw = ImageDraw.Draw(image)

    draw.rounded_rectangle(
        (135, 115, 505, 350),
        radius=25,
        fill=(185, 25, 30),
    )

    font_path = Path("C:/Windows/Fonts/arialbd.ttf")

    if font_path.exists():
        font = ImageFont.truetype(
            str(font_path),
            105,
        )
    else:
        font = ImageFont.load_default()

    text = "STOP"

    left, top, right, bottom = draw.textbbox(
        (0, 0),
        text,
        font=font,
    )

    text_width = right - left
    text_height = bottom - top

    x = (640 - text_width) / 2 - left
    y = (115 + 350 - text_height) / 2 - top

    draw.text(
        (x, y),
        text,
        fill="white",
        font=font,
    )

    buffer = io.BytesIO()
    image.save(buffer, format="PNG")
    return buffer.getvalue()


def main() -> None:
    print("Walklin - Local Vision Model Test")
    print(f"Model: {MODEL}")
    print("Creating test image...")

    image_bytes = create_test_image()
    image_base64 = base64.b64encode(
        image_bytes
    ).decode("ascii")

    payload = {
        "model": MODEL,
        "messages": [
            {
                "role": "user",
                "content": (
                    "Look carefully at the attached image. "
                    "What exact word is visible, and what color is the sign? "
                    "Answer in one short sentence."
                ),
                "images": [image_base64],
            }
        ],
        "think": False,
        "stream": False,
        "options": {
            "num_gpu": 0,
            "num_predict": 256,
            "temperature": 0.2,
        },
    }

    request = urllib.request.Request(
        OLLAMA_URL,
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "Content-Type": "application/json"
        },
        method="POST",
    )

    print("Sending image to local Ollama...")
    print("CPU-only mode is enabled.")
    print("The first inference may be slow.")

    try:
        with urllib.request.urlopen(
            request,
            timeout=240,
        ) as response:
            result = json.load(response)

    except Exception as exc:
        print(f"Vision model request failed: {exc}")
        raise

    message = result.get("message", {}) or {}
    answer = str(
        message.get("content", "")
    ).strip()

    thinking = str(
        message.get("thinking", "")
    )

    print("\nModel answer:")
    print(answer or "(No answer returned)")

    print("\nModel:", result.get("model"))
    print("Done:", result.get("done"))
    print("Done reason:", result.get("done_reason"))
    print("Generated tokens:", result.get("eval_count"))
    print("Thinking characters:", len(thinking))


if __name__ == "__main__":
    main()