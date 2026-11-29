
import math
import re

from database.database_operations import get_connection


_QUERY_STOPWORDS = {
    "a", "an", "the", "my", "i", "me", "it", "there", "is", "are",
    "was", "were", "did", "do", "does", "you", "can", "see", "saw",
    "where", "what", "which", "find", "locate", "show", "look", "for",
    "please", "have", "has", "had", "in", "on", "at", "of", "to",
    "from", "that", "this", "object", "objects", "thing", "things",
    "read", "text", "tell", "me",
    "qu", "est", "ce", "que", "j", "je", "ai", "vu", "avant", "où", "ou",
    "dans", "mon", "ma", "mes", "quel", "quelle", "quels", "quelles", "à",
    "vois", "voir", "décris", "decris",
}

_QUERY_ALIASES = {
    "ordinateur": "laptop", "portable": "laptop", "tasse": "cup",
    "sac": "backpack", "dos": "backpack", "carnet": "notebook",
    "livre": "book", "bouteille": "bottle", "chaise": "chair",
    "téléphone": "phone", "telephone": "phone", "clavier": "keyboard",
    "souris": "mouse", "écran": "monitor", "ecran": "monitor",
}


def normalize_query_terms(query_text: str) -> set[str]:
    """Return deterministic content terms, excluding question boilerplate."""
    terms: set[str] = set()
    for term in re.findall(r"\w+", query_text.casefold()):
        if term in _QUERY_STOPWORDS:
            continue
        canonical = _QUERY_ALIASES.get(term, term)
        terms.add(canonical)
        # Keep both simple plural and singular spellings because stored OCR
        # text and detector labels are preserved verbatim.
        if canonical.endswith("s") and len(canonical) > 3:
            terms.add(canonical[:-1])
    return terms


def search_multimedia_frames(
    query_embedding,
    query_text,
    limit=3,
    session_id=None,
    start_time=None,
    end_time=None,
    owner_id=None,
):
    # Validate input
    if len(query_embedding) != 512:
        raise ValueError("Embedding must contain 512 values.")

    if not isinstance(query_text, str) or not query_text.strip():
        raise ValueError("Query text cannot be empty.")

    if type(limit) is not int or limit < 1:
        raise ValueError("Limit must be a positive integer.")

    if start_time is not None and end_time is not None:
        if start_time > end_time:
            raise ValueError("Invalid time range.")

    if any(
        not isinstance(value, (int, float))
        or not math.isfinite(value)
        for value in query_embedding
    ):
        raise ValueError("Embedding contains invalid values.")

    # Convert embedding to pgvector format
    embedding_string = "[" + ",".join(
        str(value) for value in query_embedding
    ) + "]"

    # Extract query words for OCR and YOLO matching
    words = normalize_query_terms(query_text)

    connection = get_connection()

    try:
        with connection.cursor() as cursor:
            cursor.execute("""
                SELECT
                    f.frame_id,
                    f.session_id,
                    f.image_path,
                    f.captured_at,
                    1 - (e.embedding <=> %s::vector)
                        AS semantic_similarity,
                    o.recognized_text,
                    o.confidence AS ocr_confidence,
                    obj.label,
                    obj.confidence AS object_confidence
                FROM frames f
                JOIN sessions s ON s.session_id = f.session_id
                LEFT JOIN frame_embeddings e
                    ON e.frame_id = f.frame_id
                    AND e.embedding_type = 'openclip'
                LEFT JOIN frame_ocr o
                    ON o.frame_id = f.frame_id
                LEFT JOIN frame_objects obj
                    ON obj.frame_id = f.frame_id
                WHERE (%s::text IS NULL OR f.session_id = %s)
                  AND (%s::timestamptz IS NULL
                       OR f.captured_at >= %s)
                  AND (%s::timestamptz IS NULL
                       OR f.captured_at <= %s)
                  AND (
                      e.embedding IS NOT NULL
                      OR o.ocr_id IS NOT NULL
                      OR obj.object_id IS NOT NULL
                  )
                  AND (%s::text IS NULL OR s.memory_owner_id = %s)
            """, (
                embedding_string,
                session_id,
                session_id,
                start_time,
                start_time,
                end_time,
                end_time,
                owner_id,
                owner_id,
            ))

            rows = cursor.fetchall()

        # Group all evidence by frame
        frames = {}

        for row in rows:
            frame_id = row[0]

            if frame_id not in frames:
                frames[frame_id] = {
                    "frame_id": frame_id,
                    "session_id": row[1],
                    "image_path": row[2],
                    "captured_at": row[3],
                    "semantic_similarity": row[4],
                    "ocr_texts": set(),
                    "object_labels": set(),
                    "ocr_evidence": [],
                    "object_evidence": [],
                }

            if row[5]:
                frames[frame_id]["ocr_texts"].add(row[5])
                frames[frame_id]["ocr_evidence"].append(
                    {"text": row[5], "confidence": row[6]}
                )

            if row[7]:
                frames[frame_id]["object_labels"].add(row[7])
                frames[frame_id]["object_evidence"].append(
                    {"label": row[7], "confidence": row[8]}
                )

        # Calculate combined scores
        results = []

        for frame in frames.values():

            similarity = frame["semantic_similarity"]

            semantic_score = (
                max(0.0, min(1.0, similarity))
                if similarity is not None
                else 0.0
            )

            ocr_words = set()
            for text in frame["ocr_texts"]:
                ocr_words.update(
                    re.findall(r"\w+", text.lower())
                )

            object_words = set()
            for label in frame["object_labels"]:
                object_words.update(
                    re.findall(r"\w+", label.lower())
                )

            ocr_match = bool(words & ocr_words)
            object_match = bool(words & object_words)

            def evidence_score(items, key: str, matched: bool) -> float:
                if not matched:
                    return 0.0
                confidences = [
                    float(item["confidence"])
                    for item in items
                    if item.get(key) and isinstance(item.get("confidence"), (int, float))
                    and math.isfinite(float(item["confidence"]))
                ]
                return max(0.0, min(1.0, max(confidences))) if confidences else 1.0

            ocr_score = evidence_score(frame["ocr_evidence"], "text", ocr_match)
            object_score = evidence_score(frame["object_evidence"], "label", object_match)

            combined_score = (
                0.6 * semantic_score
                + 0.2 * ocr_score
                + 0.2 * object_score
            )

            frame["ocr_texts"] = sorted(frame["ocr_texts"])
            frame["object_labels"] = sorted(
                frame["object_labels"]
            )

            frame["ocr_match"] = ocr_match
            frame["object_match"] = object_match
            frame["verified"] = bool(ocr_score or object_score)
            frame["status"] = "confirmed" if frame["verified"] else "uncertain"
            frame["combined_score"] = combined_score

            results.append(frame)

        results.sort(
            key=lambda frame: frame["combined_score"],
            reverse=True
        )

        return results[:limit]

    finally:
        connection.close()
