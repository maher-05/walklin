from __future__ import annotations

from collections import Counter


FRENCH_LABELS = {
    "cup": "tasse", "laptop": "ordinateur portable", "person": "personne",
    "backpack": "sac à dos", "notebook": "carnet", "book": "livre",
    "bottle": "bouteille", "chair": "chaise", "table": "table",
    "phone": "téléphone", "keyboard": "clavier", "mouse": "souris",
    "monitor": "écran",
    # Raw YOLO/COCO class names, so French summaries stay French.
    "cell phone": "téléphone", "tv": "écran", "dining table": "table",
}

# Words a user says -> COCO class names the detector actually emits.
# Without this, "Is there a phone?" could never match YOLO's "cell phone".
DETECTOR_ALIASES = {
    "phone": {"phone", "cell phone"},
    "monitor": {"monitor", "tv"},
    "table": {"table", "dining table"},
}


def matches_label(asked: str, detected: object) -> bool:
    return str(detected) in DETECTOR_ALIASES.get(asked, {asked})


def summary(detections: list[dict], language: str) -> tuple[str, str]:
    """Return only a count-based statement supported by YOLO evidence."""
    confident = [item for item in detections if float(item["confidence"]) >= 0.5]
    if not detections:
        return (
            ("Je ne détecte aucun objet." if language == "fr" else "I cannot detect any objects."),
            "no_detections",
        )
    if not confident:
        return (
            ("Je détecte des objets, mais avec une confiance trop faible." if language == "fr" else "I detected objects, but with low confidence."),
            "low_confidence",
        )
    counts = Counter(str(item["label"]) for item in confident)
    names = []
    for label, count in counts.items():
        name = FRENCH_LABELS.get(label, label) if language == "fr" else label
        names.append(f"{count} {name}" if count > 1 else name)
    joined = ", ".join(names)
    return (
        (f"Je peux détecter : {joined}." if language == "fr" else f"I can detect: {joined}."),
        "detections",
    )
