"""Persistent phone memory identity, settings and historical retrieval."""
from __future__ import annotations

import asyncio
import logging
import math
import re
from datetime import datetime, timezone
from typing import Annotated, Literal
from uuid import uuid4

from fastapi import APIRouter, Depends, Header, HTTPException
from pydantic import BaseModel, Field

from app.api.multimedia import MultimediaResult
from app.core.auth import PairedClient, get_current_client
from app.memory.store import MemoryOwner, MemoryStoreUnavailable, memory_store
from app.multimedia.runtime import multimedia_runtime

router = APIRouter(prefix="/memory", tags=["Historical memory"])
logger = logging.getLogger("walklin.memory")


def _memory_error(status_code: int, code: str, message: str) -> HTTPException:
    # Stable codes let clients distinguish persistent-memory failures from a
    # genuinely expired phone bearer token without changing HTTP semantics.
    return HTTPException(status_code, detail={"code": code, "message": message})


class IdentityRequest(BaseModel):
    memory_secret: str = Field(min_length=32, max_length=256)
    memory_owner_id: str | None = Field(default=None, min_length=1, max_length=100)


class IdentityResponse(BaseModel):
    memory_owner_id: str


class MemorySettingsResponse(BaseModel):
    image_retrieval_enabled: bool


class MemorySettingsUpdate(BaseModel):
    image_retrieval_enabled: bool


class MemorySearchRequest(BaseModel):
    query_text: str = Field(min_length=1, max_length=500)
    language: Literal["en", "fr"] = "en"
    start_time: datetime | None = None
    end_time: datetime | None = None
    limit: int = Field(default=5, ge=1, le=20)


class MemorySearchResponse(BaseModel):
    results: list[MultimediaResult]
    status: Literal["confirmed", "uncertain", "no_evidence"]
    explanation: str


class MemoryAnswerResponse(MemorySearchResponse):
    answer: str


async def _owner(
    client: Annotated[PairedClient, Depends(get_current_client)],
    owner_id: Annotated[str | None, Header(alias="X-Walklin-Memory-Id")] = None,
    secret: Annotated[str | None, Header(alias="X-Walklin-Memory-Secret")] = None,
) -> MemoryOwner:
    if client.client_type != "mobile":
        raise HTTPException(403, "Only the owning mobile client can access phone memory")
    if not owner_id or not secret:
        raise _memory_error(401, "memory_headers_missing", "Persistent memory credentials are required")
    try:
        return await asyncio.to_thread(memory_store.authenticate, owner_id, secret)
    except PermissionError as exc:
        raise _memory_error(401, "invalid_memory_identity", "Invalid persistent memory credentials") from exc
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    except MemoryStoreUnavailable as exc:
        raise HTTPException(503, "Persistent memory storage is unavailable") from exc


@router.post("/identity", response_model=IdentityResponse)
async def register_identity(
    body: IdentityRequest,
    client: Annotated[PairedClient, Depends(get_current_client)],
) -> IdentityResponse:
    if client.client_type != "mobile":
        raise HTTPException(403, "Only a mobile client can register phone memory")
    try:
        owner = await asyncio.to_thread(memory_store.register, body.memory_secret, body.memory_owner_id)
    except PermissionError as exc:
        raise _memory_error(401, "invalid_memory_identity", "Invalid persistent memory credentials") from exc
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    except MemoryStoreUnavailable as exc:
        raise HTTPException(503, "Persistent memory storage is unavailable") from exc
    return IdentityResponse(memory_owner_id=owner.owner_id)


@router.get("/settings", response_model=MemorySettingsResponse)
async def get_settings(owner: Annotated[MemoryOwner, Depends(_owner)]) -> MemorySettingsResponse:
    try:
        settings = await asyncio.to_thread(memory_store.get_settings, owner.owner_id)
    except MemoryStoreUnavailable as exc:
        raise HTTPException(503, "Persistent memory storage is unavailable") from exc
    return MemorySettingsResponse(image_retrieval_enabled=settings.image_retrieval_enabled)


@router.put("/settings", response_model=MemorySettingsResponse)
async def update_settings(
    body: MemorySettingsUpdate,
    owner: Annotated[MemoryOwner, Depends(_owner)],
) -> MemorySettingsResponse:
    if body.image_retrieval_enabled:
        if not await multimedia_runtime.enable_embedding_indexing():
            raise HTTPException(503, "OpenCLIP indexing is unavailable")
    try:
        settings = await asyncio.to_thread(
            memory_store.set_settings, owner.owner_id, body.image_retrieval_enabled
        )
    except MemoryStoreUnavailable as exc:
        if body.image_retrieval_enabled:
            await multimedia_runtime.disable_embedding_indexing()
        raise HTTPException(503, "Persistent memory storage is unavailable") from exc

    multimedia_runtime.set_owner_indexing(owner.owner_id, body.image_retrieval_enabled)
    if not body.image_retrieval_enabled:
        # The indexer is shared by the process, while the setting is owned by
        # one phone.  Do not stop indexing for another phone that remains
        # enabled.  If the settings query is unavailable, leave the indexer
        # running conservatively and report the lifecycle uncertainty.
        try:
            another_owner_enabled = await asyncio.to_thread(memory_store.any_enabled)
        except MemoryStoreUnavailable as exc:
            raise HTTPException(503, "Persistent memory storage is unavailable") from exc
        if not another_owner_enabled:
            await multimedia_runtime.disable_embedding_indexing()
    return MemorySettingsResponse(image_retrieval_enabled=settings.image_retrieval_enabled)


def _validate_utc(value: datetime | None) -> datetime | None:
    if value is None:
        return None
    if value.tzinfo is None or value.utcoffset() != timezone.utc.utcoffset(value):
        raise HTTPException(422, "Timestamps must be timezone-aware UTC values")
    return value.astimezone(timezone.utc)


async def _search(owner: MemoryOwner, body: MemorySearchRequest) -> MemorySearchResponse:
    diagnostic_id = str(uuid4())
    try:
        settings = await asyncio.to_thread(memory_store.get_settings, owner.owner_id)
    except MemoryStoreUnavailable as exc:
        raise HTTPException(503, "Persistent memory storage is unavailable") from exc
    if not settings.image_retrieval_enabled:
        raise HTTPException(403, "Image retrieval is disabled")

    start_time = _validate_utc(body.start_time)
    end_time = _validate_utc(body.end_time)
    if start_time is not None and end_time is not None and start_time > end_time:
        raise HTTPException(422, "start_time cannot be after end_time")
    coordinator = multimedia_runtime.coordinator
    if coordinator is None or not hasattr(coordinator.repository, "search_multimedia_frames"):
        raise HTTPException(503, "Historical multimedia retrieval is unavailable")

    indexer = multimedia_runtime.embedding_indexer
    query_embedding = [0.0] * 512
    if indexer is not None:
        try:
            query_embedding = await indexer.text_embedding(body.query_text.strip())
        except Exception:
            # OCR/YOLO evidence remains searchable when OpenCLIP is absent or
            # temporarily unavailable; semantic similarity is then null.
            query_embedding = [0.0] * 512
    try:
        rows = await asyncio.to_thread(
            coordinator.repository.search_multimedia_frames,
            query_embedding,
            body.query_text.strip(),
            body.limit,
            None,
            start_time,
            end_time,
            owner_id=owner.owner_id,
        )
    except TypeError:
        # Compatibility with an older adapter during rollout; the production
        # repository supports owner_id and must use the branch above.
        raise HTTPException(503, "Historical retrieval adapter is outdated")
    except Exception as exc:
        raise HTTPException(503, "Historical multimedia retrieval is unavailable") from exc

    results: list[MultimediaResult] = []
    text_request = bool(re.search(r"\b(?:written|text|number|label|say|read|écrit|texte|numéro|lis)\b", body.query_text.casefold()))
    for row in rows:
        if str(row.get("session_id", "")) == "":
            continue
        score = row.get("combined_score", 0.0)
        if not isinstance(score, (int, float)) or not math.isfinite(float(score)):
            continue
        verified = bool(row.get("verified", False))
        candidate_status = row.get("status")
        if candidate_status not in {"confirmed", "uncertain", "no_evidence"}:
            candidate_status = "confirmed" if verified else "uncertain"
        similarity = row.get("semantic_similarity")
        result = MultimediaResult(
            frame_id=str(row["frame_id"]),
            session_id=str(row["session_id"]),
            captured_at=row["captured_at"],
            semantic_similarity=(float(similarity) if isinstance(similarity, (int, float)) and math.isfinite(float(similarity)) else None),
            ocr_texts=[str(item) for item in row.get("ocr_texts", [])],
            object_labels=[str(item) for item in row.get("object_labels", [])],
            ocr_match=bool(row.get("ocr_match", False)),
            object_match=bool(row.get("object_match", False)),
            combined_score=float(score),
            status=candidate_status,
            verified=verified,
            supporting_ocr_texts=[str(item) for item in row.get("supporting_ocr_texts", [])],
            associated_ocr_texts=[str(item) for item in row.get("associated_ocr_texts", [])],
            supporting_object_labels=[str(item) for item in row.get("supporting_object_labels", [])],
            ocr_evidence=[item for item in row.get("ocr_evidence", []) if isinstance(item, dict)],
            yolo_evidence=[item for item in row.get("object_evidence", []) if isinstance(item, dict)],
            explanation=str(row.get("explanation", "")),
        )
        object_specific_text = bool(result.object_match or result.supporting_object_labels or result.yolo_evidence)
        ocr_has_boxes = any(isinstance(item, dict) and item.get("bbox") for item in result.ocr_evidence)
        if text_request and object_specific_text and ocr_has_boxes and not result.associated_ocr_texts:
            result.status = "uncertain"
            result.verified = False
        results.append(result)
    if any(item.status == "confirmed" for item in results):
        status: Literal["confirmed", "uncertain", "no_evidence"] = "confirmed"
        explanation = "Historical OCR or YOLO evidence supports at least one saved frame."
    elif results:
        status = "uncertain"
        explanation = "Potentially relevant historical frames were found, but independent evidence is insufficient."
    else:
        status = "no_evidence"
        explanation = "I couldn't find reliable evidence in the saved frames."
    logger.debug(
        "historical search id=%s owner=%s candidates=%d ocr=%d objects=%d embeddings=%d text_request=%s status=%s",
        diagnostic_id,
        owner.owner_id,
        len(results),
        sum(bool(item.ocr_evidence) for item in results),
        sum(bool(item.yolo_evidence) for item in results),
        sum(item.semantic_similarity is not None for item in results),
        text_request,
        status,
    )
    return MemorySearchResponse(results=results, status=status, explanation=explanation)


@router.post("/search", response_model=MemorySearchResponse)
async def search_memory(
    body: MemorySearchRequest,
    owner: Annotated[MemoryOwner, Depends(_owner)],
) -> MemorySearchResponse:
    return await _search(owner, body)


@router.post("/ask", response_model=MemoryAnswerResponse)
async def ask_memory(
    body: MemorySearchRequest,
    owner: Annotated[MemoryOwner, Depends(_owner)],
) -> MemoryAnswerResponse:
    result = await _search(owner, body)
    query = body.query_text.casefold()
    text_request = bool(re.search(r"\b(?:written|text|number|label|say|read|écrit|texte|numéro|lis)\b", query))
    if result.status == "confirmed":
        confirmed = next(item for item in result.results if item.status == "confirmed")
        object_specific_text = bool(confirmed.object_match or confirmed.supporting_object_labels or confirmed.yolo_evidence)
        ocr_has_boxes = any(isinstance(item, dict) and item.get("bbox") for item in confirmed.ocr_evidence)
        if text_request and object_specific_text and ocr_has_boxes and not confirmed.associated_ocr_texts:
            answer = (
                "I found an earlier scene containing the requested object, but I couldn't reliably read the writing."
                if body.language == "en" else
                "J’ai trouvé une scène précédente contenant l’objet demandé, mais je n’ai pas pu lire le texte de façon fiable."
            )
        else:
            evidence = ", ".join(
                confirmed.associated_ocr_texts
                if text_request and confirmed.associated_ocr_texts
                else confirmed.supporting_ocr_texts
                if text_request
                else confirmed.supporting_object_labels + confirmed.supporting_ocr_texts
            )
            answer = f"I found evidence in frame {confirmed.frame_id}: {evidence or 'a matching saved scene'}."
    elif result.status == "uncertain":
        object_candidate = next(
            (
                item
                for item in result.results
                if item.object_match or item.supporting_object_labels or item.yolo_evidence
            ),
            None,
        )
        if text_request and object_candidate is not None:
            answer = (
                "I found an earlier scene containing the requested object, but I couldn't reliably read the writing."
                if body.language == "en" else
                "J’ai trouvé une scène précédente contenant l’objet demandé, mais je n’ai pas pu lire le texte de façon fiable."
            )
        else:
            answer = "I found potentially relevant saved scenes, but I cannot verify the requested item."
    else:
        answer = "I couldn't find reliable evidence in the saved frames."
    return MemoryAnswerResponse(**result.model_dump(), answer=answer)
