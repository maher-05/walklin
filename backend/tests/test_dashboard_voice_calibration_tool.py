from __future__ import annotations

import json
import sys
import tempfile
import threading
from http.server import ThreadingHTTPServer
from pathlib import Path
from urllib.request import Request, urlopen

SCRIPTS = Path(__file__).resolve().parents[2] / "scripts"
sys.path.insert(0, str(SCRIPTS))
import dashboard_voice_calibration as calibration


def test_calibration_wer_is_normalized_and_silence_aware():
    assert calibration.word_error_rate("Approve this request!", "approve this request.") == 0
    assert calibration.word_error_rate("Approve this request", "approve the request") == 1 / 3
    assert calibration.word_error_rate("", "") == 0
    assert calibration.word_error_rate("", "noise") == 1


def test_capture_server_saves_labeled_audio_privately_without_logging_identifiers():
    with tempfile.TemporaryDirectory() as temporary:
        server = ThreadingHTTPServer(("127.0.0.1", 0), calibration.CaptureHandler)
        server.capture_key = "local-test-key"
        server.output_dir = Path(temporary)
        server.manifest_lock = threading.Lock()
        server.sample_count = 0
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            origin = f"http://127.0.0.1:{server.server_port}"
            with urlopen(origin + "/") as response:
                page = response.read().decode()
            assert "local-test-key" not in page
            assert "getUserMedia" not in page
            request = Request(origin + "/upload", data=b"private-test-audio", method="POST", headers={
                "X-Calibration-Key": "local-test-key",
                "X-Calibration-Label": "intent_approve_en",
                "X-Audio-Format": "m4a",
                "Content-Length": str(len(b"private-test-audio")),
            })
            with urlopen(request) as response:
                assert response.status == 201
                assert json.loads(response.read())["count"] == 1
            manifest = json.loads((Path(temporary) / "manifest.jsonl").read_text(encoding="utf-8"))
            assert manifest["expected_action"] == "approve"
            assert manifest["media_type"] == "audio/mp4"
            assert manifest["file"].endswith(".m4a")
            assert (Path(temporary) / manifest["file"]).read_bytes() == b"private-test-audio"
        finally:
            server.shutdown()
            thread.join(timeout=3)
            server.server_close()
