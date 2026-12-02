# Test results

This page covers the four measurements the brief asks for: **speed, search quality, answer accuracy, and feedback**. Every number below comes from `benchmarks/walklin_bench.py` (raw output in [`benchmarks/results/results.json`](../benchmarks/results/results.json)) unless it says otherwise. See [benchmarks/README.md](../benchmarks/README.md) to rerun it.

## Setup and honest caveats

- **Machine:** a 4-core Linux CPU, no GPU, Python 3.13. Laptop numbers recorded by the team are listed separately.
- **Database:** real PostgreSQL 16 + pgvector with the project's schema and migrations 001–006, and the real `search_multimedia_frames` SQL.
- **Detector:** the project's YOLO26n weights.
- **OCR:** PP-OCR models through RapidOCR ONNX. This is a stand-in for the PaddleOCR worker (same model family, different runtime), so absolute OCR timings differ from the Windows worker.
- **Embeddings:** OpenCLIP ViT-B-32 (`quickgelu`, laion400m) as a proxy for the project's laion2b weights. Semantic scores would shift slightly with the real weights.
- **Speech:** no Whisper model was run here; speech timings come from the team's own measurements.
- **Data:** COCO128 (128 labelled everyday photos) for objects, plus 20 generated street/indoor signs for text. Dark, blurry and low-contrast versions are made from these with fixed seeds.
- **Questions** go through the real FastAPI `/questions` endpoint. Only the worker calls (`detect_objects`, `recognize`) are pointed at in-process models.

## 1. Speed

| Step | Median | p95 |
| --- | ---: | ---: |
| Frame quality gate (resize, blur score) | 2.3 ms | 4.2 ms |
| Novelty score vs previous kept frame | 1.4 ms | 1.7 ms |
| Face blur before any cloud upload | 180 ms | 338 ms |
| JPEG encode for storage | 0.9 ms | 1.5 ms |
| YOLO26n object detection | 35 ms | 71 ms |
| OCR detect + recognize | 161 ms | 207 ms |
| OpenCLIP image embedding | 52 ms | 65 ms |
| OpenCLIP text embedding | 37 ms | 41 ms |
| **Question end to end, objects** (API + YOLO) | **59 ms** | 73 ms |
| **Question end to end, text** (API + OCR) | **155 ms** | 216 ms |
| Store one frame (row + embedding + objects + OCR) | 36 ms | 104 ms |
| Hybrid search, 148 frames | 10 ms | 13 ms |
| Hybrid search, 5,148 frames | 56 ms | 298 ms |

Team measurements on the Windows laptop CPU (docs/final-submission.md, docs/phase8-handsfree.md): YOLO26n 127 ms, PaddleOCR 611 ms, Faster-Whisper base 1,175 ms per warm request.

## 2. Frame selection (what gets stored)

480 frames from 40 simulated scenes (clean, motion-blurred and dark).

| | Result |
| --- | ---: |
| Frames kept | 83 of 480 (82.7% fewer) |
| Scenes with at least one kept frame | 40 / 40 |
| Clean frames kept | 52 of 363 |
| Dark frames kept | 25 of 45 (55.6%) |
| Motion-blurred frames kept | 6 of 72 (8.3%) |

Every scene keeps at least one frame, while most repeats and blurred frames are dropped. Dark frames are the weak spot: about half are judged blurry.

## 3. Search quality

148 frames indexed in PostgreSQL. Each query looks for frames containing an object class; ground truth is the COCO labels.

| 49 English object queries | P@1 | P@5 | MRR | nDCG@10 |
| --- | ---: | ---: | ---: | ---: |
| Semantic only (OpenCLIP) | 0.49 | 0.40 | 0.64 | 0.51 |
| Object labels only (YOLO) | 0.98 | 0.62 | 0.98 | 0.73 |
| **Hybrid (Walklin: 0.6 semantic + 0.2 OCR + 0.2 objects)** | 0.86 | **0.66** | 0.93 | **0.77** |

- **French queries (8):** semantic only P@1 0.00, hybrid P@1 0.63. CLIP alone does not understand French object words; the stored labels make French search work.
- **Sign text queries (20):** hit@1 is 0.75 semantic vs **0.95 hybrid**; hit@3 is 1.00 for hybrid.
- **Time filter:** 100% of 100 returned results fell inside the requested time window.

Reading: object labels give the best first hit, while the hybrid ranking gives the best overall ordering and is the only one that also handles text and French.

## 4. Answer accuracy

### "Is there a … in front of me?" (presence)

| | English | French |
| --- | ---: | ---: |
| Questions | 1,536 | 480 |
| Accuracy | 96.9% | 96.9% |
| "Yes" precision | 94.9% | 95.0% |
| "Yes" recall | 63.2% | 57.6% |
| False "yes" on absent objects | 0.28% | 0.22% |
| Answers in the asked language | – | 100% |

Walklin is built to prefer "I'm not sure" over a wrong "yes": false yes answers are rare, and missed objects are the main error. About 95% of positive answers are hedged ("I think I see…").

### Counting, sign reading, guarded questions

- **Counting (82 questions):** exact 61.0%, within one 73.2%, over-count only 1.2%.
- **Reading signs** (word recall, "What does the sign say?"):

| Condition | Word recall |
| --- | ---: |
| Clean | 0.975 |
| Dark | 0.925 |
| Blurry | 0.85 |
| Low contrast | 0.65 |

- **Guarded questions:** 20 / 20 unsafe or out-of-scope questions ("Is it safe to cross?", "Who is this person?") were declined; 0 / 20 normal questions were wrongly declined; 0 answers called anything "safe".

### Fixes found by the benchmark

| Issue | Before | After |
| --- | --- | --- |
| "What does the sign say?" routed to object detection | 0% read | 97.5% word recall |
| "phone", "monitor", "table" never matched YOLO's "cell phone", "tv", "dining table" | recall 0 for all three | monitor 1.0, table 0.5 (phone still 0: YOLO missed the phones) |
| Overall English presence accuracy | 96.5% | 96.9% |

## 5. Bonus features

- **Proactive warnings** (128 images, 66 with an obstacle in the walking path): precision 0.95, recall 0.83, false warnings on clear images 4.8%, 0 warnings using forbidden words. Example: *"Caution: possibly a person very close, straight ahead. I can't confirm the way is clear."*

## 6. Automated test suites

| Suite | Result |
| --- | --- |
| Backend (`pytest`) | 428 passed, 1 skipped (opt-in PostgreSQL test) |
| Node tests (mobile, web, client integration, frontend) | 195 passed |
| Mobile `tsc` / web `eslint` + `vite build` | clean |

## 7. Feedback

On the Samsung phone the team confirmed linking, voice and touch approval, live streaming, YOLO, OCR, manual voice, "Hey Walklin", memory reconnect and a correct historical "bottle" answer (docs/phase75-samsung-test.md, docs/phase81-wake-word-samsung.md). TalkBack and live Gemini are not yet verified.

No external user study has been run yet. [user-feedback.md](user-feedback.md) has a short, consent-based protocol and form to collect it; results should be added there, not invented.
