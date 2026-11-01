
import unittest

from dataclasses import dataclass

from app.ai.scene_narrator import (
    build_scene_description,
)


@dataclass
class TestObject:
    label: str
    confidence: float


class SceneNarratorTests(unittest.TestCase):

    def test_objects_and_text(self):
        objects = [
            TestObject("cell phone", 0.934),
            TestObject("person", 0.885),
            TestObject("bed", 0.481),
        ]

        result = build_scene_description(
            objects,
            "hello",
        )

        self.assertEqual(
            result,
            "The camera appears to show "
            "a cell phone and a person. "
            "Visible text reads: hello.",
        )

    def test_low_confidence_excluded(self):
        objects = [
            TestObject("bed", 0.40),
        ]

        result = build_scene_description(
            objects,
            "",
        )

        self.assertNotIn("bed", result)

    def test_repeated_labels(self):
        objects = [
            TestObject("person", 0.91),
            TestObject("person", 0.82),
        ]

        result = build_scene_description(
            objects,
            "",
        )

        self.assertEqual(
            result,
            "The camera appears to show a person.",
        )

    def test_text_only(self):
        result = build_scene_description(
            [],
            "BIBLIOTHÈQUE\nENTRÉE PRINCIPALE",
        )

        self.assertIn(
            "BIBLIOTHÈQUE ENTRÉE PRINCIPALE",
            result,
        )

    def test_no_reliable_evidence(self):
        result = build_scene_description(
            [],
            "",
        )

        self.assertIn(
            "couldn't confidently identify",
            result,
        )


if __name__ == "__main__":
    unittest.main()
