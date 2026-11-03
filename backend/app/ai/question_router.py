"""Conservative, local question routing for Walklin.

Only route unmistakably simple OCR or object-list questions to fast models.
Ambiguous, interpretive, relational, and navigation questions use the VLM.
"""

import re
from typing import Literal

QuestionRoute = Literal["ocr", "objects", "vlm"]


_INTERPRETIVE = re.compile(
    r"\b(mean|means|meaning|translate|translation|explain|why|how|"
    r"interpret|interpreting|language|color|colour|where|which direction|"
    r"distance|safe|danger|warning|should|can i|may i|is it|what is happening)\b",
    re.IGNORECASE,
)

_TEXT = re.compile(
    r"\b(read|reading|written|text|word|words|letters|printed|"
    r"says|say|displayed|display|spells|spell|numbers?)\b",
    re.IGNORECASE,
)

_OBJECT_LIST = re.compile(
    r"\b(?:what|which|list|name|identify|detect|tell me)\b.*"
    r"\b(?:objects|items|things)\b|"
    r"\b(?:list|name|identify|detect)\s+(?:the\s+)?(?:visible\s+)?"
    r"(?:objects|items|things)\b",
    re.IGNORECASE,
)


def route_question(question: str) -> QuestionRoute:
    """Select a cheap route only when the request is explicit.

    This is a heuristic, not semantic understanding. Uncertain requests
    deliberately use the VLM rather than pretending to know the intent.
    """
    q = " ".join(question.lower().split())
    if not q or _INTERPRETIVE.search(q):
        return "vlm"

    if _TEXT.search(q):
        # Avoid 'What can you say about ...' -> OCR misclassification.
        if re.search(r"\bwhat (?:can|could) you say\b", q):
            return "vlm"
        return "ocr"

    if _OBJECT_LIST.search(q):
        return "objects"

    return "vlm"


def answer_from_ocr(combined_text: str, max_chars: int = 180) -> str:
    """Answer strictly from confidently recognized, combined OCR text."""
    clean = " ".join(combined_text.split())
    if not clean:
        return "I couldn't confidently read any text in this frame."

    if len(clean) > max_chars:
        # Don't cut mid-word if possible.
        excerpt = clean[:max_chars].rsplit(" ", 1)[0].rstrip()
        if not excerpt:
            excerpt = clean[:max_chars]
        return f"I can read: {excerpt}... There is more text."

    return f"I can read: {clean}."
