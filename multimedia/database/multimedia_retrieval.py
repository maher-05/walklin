
import math
import re

from database.database_operations import get_connection


_QUERY_STOPWORDS = {
    "a", "an", "the", "my", "i", "me", "it", "there", "is", "are",
    "was", "were", "did", "do", "does", "you", "can", "see", "saw",
    "where", "what", "which", "find", "locate", "show", "look", "for",
    "please", "have", "has", "had", "in", "on", "at", "of", "to",
    "from", "that", "this", "object", "objects", "thing", "things",
    "read", "text", "tell", "me", "earlier", "previously", "before",
    "yesterday", "ago", "last", "time", "seen", "scene",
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
    "garbage": "trash", "bin": "trash", "trashcan": "trash",
    "wastebasket": "trash", "dustbin": "trash", "rubbish": "trash",
    "poubelle": "trash", "corbeille": "trash",
}

_TEXT_QUERY = re.compile(r"\b(?:written|text|number|label|say|read|ecrit|ecriture|texte|numero|lis|lire|mots?)\b")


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
                    o.bbox_x1 AS ocr_x1,
                    o.bbox_y1 AS ocr_y1,
                    o.bbox_x2 AS ocr_x2,
                    o.bbox_y2 AS ocr_y2,
                    obj.label,
                    obj.confidence AS object_confidence,
                    obj.bbox_x1 AS object_x1,
                    obj.bbox_y1 AS object_y1,
                    obj.bbox_x2 AS object_x2,
                    obj.bbox_y2 AS object_y2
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
                    "associated_ocr_texts": set(),
                }

            if row[5]:
                frames[frame_id]["ocr_texts"].add(row[5])
                frames[frame_id]["ocr_evidence"].append(
                    {"text": row[5], "confidence": row[6], "bbox": [row[7], row[8], row[9], row[10]] if all(value is not None for value in row[7:11]) else None}
                )

            if row[11]:
                frames[frame_id]["object_labels"].add(row[11])
                frames[frame_id]["object_evidence"].append(
                    {"label": row[11], "confidence": row[12], "bbox": [row[13], row[14], row[15], row[16]] if all(value is not None for value in row[13:17]) else None}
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
                ocr_words.update(normalize_query_terms(text))

            object_words = set()
            for label in frame["object_labels"]:
                object_words.update(normalize_query_terms(label))

            text_query = bool(_TEXT_QUERY.search(query_text.casefold()))
            # Generic historical object questions have no content term after
            # boilerplate removal; any persisted detector evidence can answer
            # that question. Specific object questions still require a label
            # match. Text-only questions can use OCR evidence without YOLO.
            ocr_match = bool(words & ocr_words) or (text_query and not words and bool(ocr_words))
            object_match = bool(words & object_words) if words else (bool(object_words) and not text_query)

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
            for ocr in frame["ocr_evidence"]:
                ocr_box = ocr.get("bbox")
                if not isinstance(ocr_box, list) or len(ocr_box) != 4:
                    continue
                for obj in frame["object_evidence"]:
                    obj_box = obj.get("bbox")
                    if isinstance(obj_box, list) and len(obj_box) == 4 and _boxes_overlap(ocr_box, obj_box):
                        frame["associated_ocr_texts"].add(str(ocr["text"]))
            frame["associated_ocr_texts"] = sorted(frame["associated_ocr_texts"])

            frame["ocr_match"] = ocr_match
            frame["object_match"] = object_match
            frame["verified"] = bool(ocr_score or object_score)
            frame["status"] = "confirmed" if frame["verified"] else "uncertain"
            frame["supporting_ocr_texts"] = sorted(frame["ocr_texts"]) if ocr_match else []
            frame["supporting_object_labels"] = sorted(frame["object_labels"]) if object_match else []
            frame["combined_score"] = combined_score

            results.append(frame)

        results.sort(
            key=lambda frame: frame["combined_score"],
            reverse=True
        )

        return results[:limit]

    finally:
        connection.close()


def _boxes_overlap(first: list[object], second: list[object]) -> bool:
    try:
        ax1, ay1, ax2, ay2 = (float(value) for value in first)
        bx1, by1, bx2, by2 = (float(value) for value in second)
    except (TypeError, ValueError):
        return False
    intersection = max(0.0, min(ax2, bx2) - max(ax1, bx1)) * max(0.0, min(ay2, by2) - max(ay1, by1))
    first_area = max(0.0, ax2 - ax1) * max(0.0, ay2 - ay1)
    second_area = max(0.0, bx2 - bx1) * max(0.0, by2 - by1)
    union = first_area + second_area - intersection
    return union > 0 and intersection / union >= 0.05
