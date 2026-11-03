"""Tests for fast, conservative Walklin question routing."""
import unittest

from app.ai.question_router import answer_from_ocr, route_question


class QuestionRouterTests(unittest.TestCase):
    def test_phone_text_question_uses_ocr(self):
        self.assertEqual(route_question("What word is displayed on the phone screen?"), "ocr")

    def test_read_sign_uses_ocr(self):
        self.assertEqual(route_question("Can you read the sign?"), "ocr")

    def test_meaning_requires_vlm(self):
        self.assertEqual(route_question("What does this sign mean?"), "vlm")

    def test_translation_requires_vlm(self):
        self.assertEqual(route_question("Translate the text please"), "vlm")

    def test_ambiguous_uses_vlm(self):
        self.assertEqual(route_question("What am I holding?"), "vlm")

    def test_object_list_uses_yolo(self):
        self.assertEqual(route_question("What objects can you see?"), "objects")

    def test_general_description_uses_vlm(self):
        self.assertEqual(route_question("Describe what is happening"), "vlm")

    def test_ocr_answer(self):
        self.assertEqual(answer_from_ocr("STOP"), "I can read: STOP.")

    def test_no_ocr_answer(self):
        self.assertIn("couldn't confidently", answer_from_ocr(""))

    def test_ocr_truncation(self):
        answer = answer_from_ocr("hello world here", max_chars=8)
        self.assertIn("There is more text", answer)

    def test_ocr_does_not_claim_text_location(self):
        self.assertNotIn("phone", answer_from_ocr("STOP"))


if __name__ == "__main__":
    unittest.main()
