"""Offline safety checks: no live DB connection and no real JPEG deletion."""
import contextlib
import importlib
import io
import sys
import types
import unittest
from pathlib import Path
from unittest.mock import patch

BASE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BASE))
# Local test runners may not have psycopg; the production project does.
try:
    import psycopg  # noqa: F401
except ImportError:
    sys.modules['psycopg'] = types.ModuleType('psycopg')

from database import production_retention as retention
from storage import frame_storage


class Cursor:
    def __init__(self):
        self.queries = []
        self.rows = [('storage/frames/test_frame.jpg', 1, 4),
                     ('storage/frames/expired.jpg', 2, 0),
                     ('../../escape.jpg', 1, 0)]
    def __enter__(self): return self
    def __exit__(self, *args): return False
    def execute(self, query, args=None):
        self.queries.append(query.strip())
    def fetchone(self): return ('walklin',)
    def fetchall(self): return self.rows


class Connection:
    def __init__(self): self.cursor_obj = Cursor(); self.closed = False
    def cursor(self): return self.cursor_obj
    def close(self): self.closed = True


class RetentionSafety(unittest.TestCase):
    def test_execute_disabled_by_default(self):
        with patch.dict('os.environ', {'WALKLIN_ENABLE_PRODUCTION_CLEANUP': 'NO'}):
            with patch.object(retention, 'get_connection') as connect:
                with self.assertRaisesRegex(RuntimeError, 'disabled'):
                    retention.execute(confirm=retention.CONFIRMATION)
                connect.assert_not_called()

    def test_safe_paths(self):
        self.assertIsNone(retention.safe_image('../../secret.jpg'))
        self.assertIsNone(retention.safe_image('storage/frames/image.png'))
        self.assertIsNone(retention.safe_image('C:/Windows/wrong.jpg'))
        self.assertIsNotNone(retention.safe_image('storage/frames/test.jpg'))

    def test_read_only_preview_respects_protection(self):
        con = Connection()
        out = io.StringIO()
        with patch.object(retention, 'get_connection', return_value=con):
            with contextlib.redirect_stdout(out):
                retention.preview()
        text = out.getvalue()
        self.assertIn('KEEP shared:', text)
        self.assertIn('CANDIDATE:', text)
        self.assertIn('BLOCKED path:', text)
        self.assertIn('expired=4', text)
        self.assertIn('READ-ONLY PREVIEW', text)
        self.assertIn('SET TRANSACTION READ ONLY', con.cursor_obj.queries)
        self.assertTrue(con.closed)
        self.assertFalse(any(q.startswith(('DELETE ', 'INSERT ', 'UPDATE ')) for q in con.cursor_obj.queries))

    def test_store_frame_lock_spans_image_and_db(self):
        from datetime import datetime, timezone
        import numpy as np
        events = []
        @contextlib.contextmanager
        def fake_lock():
            events.append('lock-enter')
            try: yield
            finally: events.append('lock-exit')
        def fake_save(*args):
            events.append('save-image')
            return 'storage/frames/new.jpg'
        def fake_db(**kwargs):
            events.append('db-commit')
            return 3, kwargs['image_path'], True
        with patch.object(frame_storage, 'frame_write_lock', fake_lock), \
             patch.object(frame_storage, 'save_image', fake_save), \
             patch.object(frame_storage, 'save_session_and_frame', fake_db):
            frame_storage.store_frame('session', datetime.now(timezone.utc),
                                      np.zeros((2, 2, 3), dtype=np.uint8), 100.0)
        self.assertEqual(events, ['lock-enter', 'save-image', 'db-commit', 'lock-exit'])


if __name__ == '__main__':
    unittest.main()
