# Team responsibilities

| Member | Area | Main work | Commits* |
| --- | --- | --- | ---: |
| **Maher** | Backend, AI and integration | FastAPI app, pairing and sessions, OCR / YOLO / Whisper worker processes, grounded and Gemini questions, memory API, hybrid Docker and start scripts, integration across all parts | 161 |
| **Mario** | Mobile app, streaming and dashboard | React Native app (camera, voice, wake word, accessibility, settings), WebRTC live streaming from phone to server and dashboard, React/Vite dashboard, client speech, client and mobile test suites | 49 |
| **Zeinab** | Images and multimedia database | PostgreSQL / pgvector schema and migrations, frame storage, blur and novelty filters, retrieval ranking, retention, multimedia tests | 10 |

\*From `git shortlog -sn --all` on 2 Dec 2026. Commit counts show activity, not effort: some members commit in larger batches.

## Where each member's commits landed

| Member | Most-changed areas |
| --- | --- |
| Maher | `backend/app`, `backend/tests`, `backend/docs`, `multimedia/database`, `scripts/`, parts of `mobile/src` |
| Mario | `mobile/src`, `web/src`, `mobile/modules`, `tests/client-integration`, `tests/mobile-phase2` |
| Zeinab | `multimedia/tests`, `multimedia/database`, `multimedia/processing`, `multimedia/storage` |

## Final-deliverable additions (Dec 2026)

Added after the snapshot presentation, mapped to each owner's area so each member can present them:

- Proactive warnings: backend engine and `/alerts` endpoint (backend area), phone polling and settings switch (mobile area).
- Stored-frames timeline on the dashboard: SQL and API (multimedia database / backend), timeline component (dashboard).
- Benchmark suite and test results (`benchmarks/`, `docs/test-results.md`).
- Proactive warnings never interrupt a question: questions take priority on the detector (backend) and warnings stay silent while a question is answered (mobile).
- Voice selection for English and French with preview and fallback (mobile area).
- Evidence-based confirmation of historical memory results: YOLO for object questions, OCR for text questions (backend and multimedia retrieval).
