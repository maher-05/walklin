# Walklin architecture

## Overall system

```mermaid
flowchart TB
  subgraph Clients
    Phone[Samsung React Native app]
    Dash[React dashboard]
  end
  subgraph Application[Application Backend]
    API[FastAPI auth, pairing, sessions, WebRTC, public APIs]
    Sample[Frame sampler and coordinator]
  end
  subgraph Workers[Private inference workers]
    OCR[PaddleOCR]
    YOLO[YOLO26n]
    STT[Faster-Whisper]
  end
  DB[(PostgreSQL + pgvector)]
  Gemini[Gemini VLM]
  Phone -->|REST and WebRTC| API
  Dash -->|REST and WebRTC| API
  API --> Sample
  Sample --> OCR
  Sample --> YOLO
  API --> STT
  Sample --> DB
  API -->|one request, explicit consent| Gemini
```

Maher owns the application boundary and worker clients. Zeinab owns the
multimedia schema, storage, retrieval, novelty, and retention implementation.
Mario owns the phone and dashboard clients. Clients do not call private
workers or databases directly.

## Samsung to dashboard

```mermaid
sequenceDiagram
  participant P as Samsung
  participant A as FastAPI
  participant D as Dashboard
  P->>A: Pair and create authenticated session
  P->>A: WebRTC offer with camera track
  A-->>D: Authorized viewer signaling
  P-->>A: RTP camera frames
  A-->>D: Relayed video
  A->>A: Sample, quality-check, and queue selected frames
  P->>A: Stop session
  A-->>D: Session ended; viewer cleanup
```

Health endpoints validate HTTP transport only. ICE and RTP must be checked for
real device validation.

## Gemini-first visual questions

```mermaid
flowchart TD
  Q[Authenticated mobile question] --> Fresh{Active session and fresh frame?}
  Fresh -- no --> Reject[409; no cloud request]
  Fresh -- yes --> Consent{cloud_consent=true?}
  Consent -- no --> Local[OCR/YOLO grounded local fallback]
  Consent -- yes --> G[Gemini image + question]
  G -- success --> Answer[provider=gemini; cloud_used=true]
  G -- failure --> Local
  Local --> Fallback[cloud_used=false; fallback diagnostics]
```

The prompt and image remain server-side. Answers must express uncertainty and
must not claim safety, distance, navigation, identity, or face-recognition
guarantees.

## Frame persistence

```mermaid
flowchart LR
  RTP[Sampled WebRTC frame] --> Eval[Quality and novelty evaluation]
  Eval -- rejected/dropped --> End[No database reference]
  Eval -- accepted --> JPEG[Relative JPEG storage]
  JPEG --> Tx[PostgreSQL frame transaction]
  Tx --> Frame[(session_id, captured_at, frame_id)]
  Frame --> Embed[Optional OpenCLIP 512-vector indexing]
  Frame --> Retrieve[Authorized multimedia retrieval]
```

The exact `(session_id, captured_at)` identity is retained across asynchronous
processing. OCR/object persistence must use the committed frame ID, never the
nearest timestamp.
