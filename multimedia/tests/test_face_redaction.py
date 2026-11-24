"""Deterministic tests; fake detector avoids relying on real-image detection."""
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from processing import face_redaction


class FakeDetector:
    def __init__(self, faces=(), error=None):
        self.faces = faces
        self.error = error

    def detectMultiScale(self, *args, **kwargs):
        if self.error is not None:
            raise self.error
        return self.faces


class FaceRedactionTests(unittest.TestCase):
    def setUp(self):
        # High-frequency pattern makes blur observable.
        rng = np.random.default_rng(123)
        self.image = rng.integers(0, 256, (100, 120, 3), dtype=np.uint8)

    def run_with_faces(self, faces):
        with patch.object(face_redaction, "_create_detector", return_value=FakeDetector(faces)):
            return face_redaction.blur_faces(self.image)

    def test_no_faces_returns_independent_copy(self):
        result = self.run_with_faces([])
        self.assertTrue(np.array_equal(result, self.image))
        self.assertIsNot(result, self.image)

    def test_one_face_blurred_and_background_preserved(self):
        original = self.image.copy()
        result = self.run_with_faces([(12, 15, 40, 40)])
        self.assertEqual(result.shape, original.shape)
        self.assertEqual(result.dtype, np.uint8)
        self.assertFalse(np.array_equal(result[15:55, 12:52], original[15:55, 12:52]))
        self.assertTrue(np.array_equal(result[:10], original[:10]))
        self.assertTrue(np.array_equal(self.image, original))

    def test_multiple_faces_blurred(self):
        original = self.image.copy()
        result = self.run_with_faces([(5, 5, 30, 30), (70, 45, 35, 35)])
        self.assertFalse(np.array_equal(result[5:35, 5:35], original[5:35, 5:35]))
        self.assertFalse(np.array_equal(result[45:80, 70:105], original[45:80, 70:105]))
        self.assertTrue(np.array_equal(result[0, 110], original[0, 110]))

    def test_detection_failure_raises_closed_error(self):
        with patch.object(face_redaction, "_create_detector", return_value=FakeDetector(error=RuntimeError("detector failure"))):
            with self.assertRaises(face_redaction.FaceRedactionError):
                face_redaction.blur_faces(self.image)

    def test_detector_load_failure_raises(self):
        with patch.object(face_redaction, "_create_detector", side_effect=face_redaction.FaceRedactionError("model missing")):
            with self.assertRaises(face_redaction.FaceRedactionError):
                face_redaction.blur_faces(self.image)

    def test_bad_rectangle_raises(self):
        with self.assertRaises(face_redaction.FaceRedactionError):
            self.run_with_faces([(100, 95, 40, 40)])

    def test_invalid_input_rejected(self):
        with self.assertRaises(face_redaction.FaceRedactionError):
            face_redaction.blur_faces(np.zeros((10, 10), dtype=np.uint8))

    def test_real_cascade_loads(self):
        detector = face_redaction._create_detector()
        self.assertFalse(detector.empty())


if __name__ == "__main__":
    unittest.main()
