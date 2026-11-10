
from typing import Protocol, Sequence


class DetectedItem(Protocol):
    """Properties required from an object detection."""

    label: str
    confidence: float


def build_scene_description(
    objects: Sequence[DetectedItem],
    combined_text: str,
    minimum_confidence: float = 0.60,
    max_objects: int = 3,
    max_text_chars: int = 160,
) -> str:
    """
    Build a short, evidence-based description.

    Does not invent object positions, distances,
    movement, or navigation safety information.
    """

    # Keep the strongest prediction for each label.
    selected: dict[str, float] = {}

    for obj in objects:
        label = obj.label.strip().lower()

        if not label:
            continue

        if obj.confidence < minimum_confidence:
            continue

        previous = selected.get(label, 0.0)

        if obj.confidence > previous:
            selected[label] = obj.confidence

    # Strongest detections first.
    sorted_objects = sorted(
        selected.items(),
        key=lambda item: (-item[1], item[0]),
    )

    labels = [
        label
        for label, _ in sorted_objects[:max_objects]
    ]

    def add_article(label: str) -> str:
        article = (
            "an"
            if label[0] in "aeiou"
            else "a"
        )

        return f"{article} {label}"

    object_names = [
        add_article(label)
        for label in labels
    ]

    parts: list[str] = []

    if object_names:
        if len(object_names) == 1:
            object_phrase = object_names[0]

        elif len(object_names) == 2:
            object_phrase = " and ".join(
                object_names
            )

        else:
            object_phrase = (
                ", ".join(object_names[:-1])
                + ", and "
                + object_names[-1]
            )

        parts.append(
            "The camera appears to show "
            + object_phrase
            + "."
        )

    # Turn multiline OCR into speech-friendly text.
    readable_text = " ".join(
        combined_text.split()
    )

    if readable_text:
        if len(readable_text) > max_text_chars:
            excerpt = readable_text[
                :max_text_chars
            ].rsplit(" ", 1)[0].rstrip()

            if not excerpt:
                excerpt = readable_text[
                    :max_text_chars
                ]

            parts.append(
                f"Visible text begins: {excerpt}... "
                "There is more text to read."
            )

        else:
            parts.append(
                "Visible text reads: "
                + readable_text
                + "."
            )

    if not parts:
        return (
            "I couldn't confidently identify "
            "any objects or readable text "
            "in this frame."
        )

    return " ".join(parts)
