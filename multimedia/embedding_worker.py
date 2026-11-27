"""Private long-lived OpenCLIP worker used by the Application Backend."""
from __future__ import annotations

import json
import math
import sys
from pathlib import Path


def _emit(message: dict) -> None:
    print(json.dumps(message, separators=(",", ":")), flush=True)


def _validate(values) -> list[float]:
    result = [float(value) for value in values]
    if len(result) != 512 or any(not math.isfinite(value) for value in result):
        raise ValueError("invalid embedding")
    return result


def main() -> int:
    root = Path(__file__).resolve().parent
    sys.path.insert(0, str(root))
    try:
        from processing.image_embeddings import generate_image_embedding, generate_text_embedding
    except Exception:
        _emit({"ready": False})
        return 1
    _emit({"ready": True})
    for line in sys.stdin:
        request: dict = {}
        try:
            request = json.loads(line)
            kind = request["kind"]
            value = request["value"]
            if kind == "image":
                raw = generate_image_embedding(value)
            elif kind == "text":
                raw = generate_text_embedding(value)
            else:
                raise ValueError("unsupported worker request kind")
            _emit({"id": request["id"], "ok": True, "embedding": _validate(raw)})
        except Exception:
            _emit({"id": request.get("id", ""), "ok": False})
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
