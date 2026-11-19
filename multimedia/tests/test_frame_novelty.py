"""Isolated tests; no database or frame files are touched."""
import sys
import unittest
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from processing.frame_novelty import is_novel_frame, novelty_score


class FrameNoveltyTests(unittest.TestCase):
    def setUp(self):
        self.black = np.zeros((120, 160, 3), dtype=np.uint8)
        self.white = np.full((120, 160, 3), 255, dtype=np.uint8)

    def test_first_frame_is_accepted(self):
        self.assertEqual(is_novel_frame(self.black, None), (True, 1.0))

    def test_identical_frame_is_rejected(self):
        accepted, score = is_novel_frame(self.black, self.black.copy())
        self.assertFalse(accepted)
        self.assertEqual(score, 0.0)

    def test_changed_frame_is_accepted(self):
        accepted, score = is_novel_frame(self.white, self.black)
        self.assertTrue(accepted)
        self.assertGreater(score, 0.9)

    def test_invalid_image_rejected(self):
        with self.assertRaises(ValueError):
            novelty_score(np.zeros((10, 10), dtype=np.uint8), self.black)

    def test_invalid_threshold_rejected(self):
        with self.assertRaises(ValueError):
            is_novel_frame(self.white, self.black, threshold=1.5)


if __name__ == "__main__":
    unittest.main()
