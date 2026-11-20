"""No PostgreSQL or JPEG writes: storage is mocked."""
import sys
import unittest
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from processing.frame_pipeline import FramePipeline


class FramePipelineTests(unittest.TestCase):
    def setUp(self):
        self.pipeline = FramePipeline()
        self.when = datetime(2026, 11, 19, tzinfo=timezone.utc)
        # High-contrast, sharp patterns (Laplacian variance >> 100).
        self.a = np.zeros((128, 128, 3), dtype=np.uint8)
        self.a[((np.indices((128, 128)).sum(axis=0) // 16) % 2) == 0] = 255
        self.b = 255 - self.a

    @patch('processing.frame_pipeline.store_frame', return_value=(1, 'storage/frames/a.jpg'))
    def test_first_frame_stored_and_duplicate_skipped(self, save):
        first = self.pipeline.process_and_store('s1', self.when, self.a)
        duplicate = self.pipeline.process_and_store('s1', self.when, self.a.copy())
        self.assertTrue(first['stored'])
        self.assertFalse(duplicate['stored'])
        self.assertEqual(duplicate['reason'], 'not_novel')
        save.assert_called_once()

    @patch('processing.frame_pipeline.store_frame', side_effect=[(1, 'a.jpg'), (2, 'b.jpg')])
    def test_changed_frame_stored(self, save):
        self.pipeline.process_and_store('s1', self.when, self.a)
        result = self.pipeline.process_and_store('s1', self.when, self.b)
        self.assertTrue(result['stored'])
        self.assertEqual(save.call_count, 2)

    @patch('processing.frame_pipeline.store_frame', side_effect=[(1, 'a.jpg'), (2, 'a2.jpg')])
    def test_sessions_independent(self, save):
        self.assertTrue(self.pipeline.process_and_store('s1', self.when, self.a)['stored'])
        self.assertTrue(self.pipeline.process_and_store('s2', self.when, self.a)['stored'])
        self.assertEqual(save.call_count, 2)

    @patch('processing.frame_pipeline.store_frame')
    def test_blurry_rejected(self, save):
        blank = np.zeros((128, 128, 3), dtype=np.uint8)
        result = self.pipeline.process_and_store('s1', self.when, blank)
        self.assertEqual(result['reason'], 'blurry')
        save.assert_not_called()

    @patch('processing.frame_pipeline.store_frame', side_effect=[RuntimeError('db down'), (1, 'a.jpg')])
    def test_failed_write_does_not_advance_history(self, save):
        with self.assertRaisesRegex(RuntimeError, 'db down'):
            self.pipeline.process_and_store('s1', self.when, self.a)
        self.assertTrue(self.pipeline.process_and_store('s1', self.when, self.a)['stored'])
        self.assertEqual(save.call_count, 2)

    @patch('processing.frame_pipeline.store_frame', side_effect=[(1, 'a.jpg'), (2, 'a2.jpg')])
    def test_forget_session(self, save):
        self.pipeline.process_and_store('s1', self.when, self.a)
        self.pipeline.forget_session('s1')
        self.assertTrue(self.pipeline.process_and_store('s1', self.when, self.a)['stored'])


if __name__ == '__main__':
    unittest.main()
