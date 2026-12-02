"""Regressions found by the benchmark harness (benchmarks/walklin_bench.py)."""
from __future__ import annotations

import pytest

from app.api.questions import _asked_label, _intent
from app.perception.grounded import matches_label, summary


@pytest.mark.parametrize("question", [
    "What does the sign say?", "What does this say?", "What did it say?",
    "What does that label say?", "Read the sign", "Que dit le panneau ?",
])
def test_reading_questions_go_to_ocr(question: str) -> None:
    assert _intent(question) == "text"


@pytest.mark.parametrize("question", ["What do you see?", "Is there a stop sign?", "Is there a chair?"])
def test_scene_questions_do_not_go_to_ocr(question: str) -> None:
    assert _intent(question) != "text"


@pytest.mark.parametrize(("asked", "detected"), [
    ("phone", "cell phone"), ("monitor", "tv"), ("table", "dining table"), ("chair", "chair"),
])
def test_user_words_match_detector_classes(asked: str, detected: str) -> None:
    assert matches_label(asked, detected)


def test_aliases_do_not_over_match() -> None:
    assert not matches_label("phone", "remote")
    assert not matches_label("chair", "couch")


def test_people_counts_as_person() -> None:
    assert _asked_label("How many people are there?", "en") == "person"


def test_french_summary_translates_raw_detector_classes() -> None:
    answer, _ = summary([{"label": "cell phone", "confidence": 0.9}, {"label": "tv", "confidence": 0.8}], "fr")
    assert "téléphone" in answer and "écran" in answer
