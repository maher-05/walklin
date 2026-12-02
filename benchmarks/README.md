# Walklin benchmarks

`walklin_bench.py` measures speed, frame selection, search quality, answer accuracy and proactive warnings. Results are written to `results/results.json` and summarised in [docs/test-results.md](../docs/test-results.md).

## What it needs

- The backend and multimedia Python dependencies, plus `opencv-python`, `ultralytics`, `open_clip_torch`, `rapidocr-onnxruntime`, `psycopg`.
- PostgreSQL 16 with pgvector and the Walklin schema (migrations 001–006), reachable through the usual `DB_*` variables.
- `yolo26n.pt`, an OpenCLIP ViT-B-32 checkpoint, and the COCO128 dataset (Ultralytics release) (`--yolo` defaults to `ai_engine/models/yolo26n.pt`, `--clip-arch` to `ViT-B-32-quickgelu`).

## Run

```bash
python benchmarks/walklin_bench.py --coco /path/to/coco128 --clip-weights /path/to/clip.pt
# one section only
python benchmarks/walklin_bench.py --coco /path/to/coco128 --clip-weights /path/to/clip.pt --sections search
```

Sections: `speed`, `frames`, `search`, `answers`, `proactive`.

Questions are sent through the real FastAPI `/questions` endpoint; only the OCR and detection worker calls are replaced by in-process models, so the numbers include routing, grounding and language handling. Synthetic sign images and degraded (dark, blurry, low-contrast) frames use fixed seeds, so runs are repeatable.

Never commit the data folder, weights or generated images.
