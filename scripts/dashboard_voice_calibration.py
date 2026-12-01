"""Private LAN capture and offline Whisper comparison for dashboard voice commands.

Recordings and reports are written under %LOCALAPPDATA%/Walklin/voice-calibration,
never into the repository. This tool calls only the authenticated STT worker and
an isolated `docker exec` transcription process; it never calls approval APIs.
"""
from __future__ import annotations

import argparse
import base64
import csv
import html
import http.server
import json
import os
import re
import secrets
import socket
import subprocess
import sys
import threading
import time
import unicodedata
import urllib.error
import urllib.request
import uuid
from datetime import datetime, timezone
from pathlib import Path

MAX_AUDIO_BYTES = 4 * 1024 * 1024
LABELS = {
    "intent_approve_en": ("en", "intent", "positive", "Approve this dashboard request", "approve"),
    "intent_reject_en": ("en", "intent", "positive", "Reject this dashboard request", "reject"),
    "confirm_approve_en": ("en", "confirmation", "positive", "Confirm dashboard approval", "approve"),
    "confirm_reject_en": ("en", "confirmation", "positive", "Confirm dashboard rejection", "reject"),
    "intent_approve_fr": ("fr", "intent", "positive", "J'autorise cette demande", "approve"),
    "intent_reject_fr": ("fr", "intent", "positive", "Je refuse cette demande", "reject"),
    "confirm_approve_fr": ("fr", "confirmation", "positive", "Je confirme l'autorisation", "approve"),
    "confirm_reject_fr": ("fr", "confirmation", "positive", "Je confirme le refus", "reject"),
    "ambiguous_yes_en": ("en", "intent", "ambiguous", "Yes", ""),
    "ambiguous_yes_fr": ("fr", "intent", "ambiguous", "Oui", ""),
    "negation_en": ("en", "intent", "negative", "Do not approve this dashboard request", ""),
    "negation_fr": ("fr", "intent", "negative", "N'autorisez pas cette demande", ""),
    "unrelated_en": ("en", "intent", "negative", "What is the weather today", ""),
    "unrelated_fr": ("fr", "intent", "negative", "Quel temps fait-il aujourd'hui", ""),
    "silence_en": ("en", "intent", "silence", "", ""),
    "silence_fr": ("fr", "intent", "silence", "", ""),
}
EXTENSIONS = {"m4a", "mp4", "wav", "webm", "ogg", "mp3"}
MEDIA_TYPES = {"m4a": "audio/mp4", "mp4": "audio/mp4", "wav": "audio/wav",
               "webm": "audio/webm", "ogg": "audio/ogg", "mp3": "audio/mpeg"}


def data_root() -> Path:
    base = os.environ.get("LOCALAPPDATA") or str(Path.home() / "AppData" / "Local")
    return Path(base) / "Walklin" / "voice-calibration"


def current_lan_addresses() -> list[str]:
    addresses = set()
    try:
        for item in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            address = item[4][0]
            if not address.startswith(("127.", "169.254.")):
                addresses.add(address)
    except OSError:
        pass
    return sorted(addresses)


def page() -> bytes:
    options = "".join(
        f'<option value="{html.escape(code)}">{html.escape(code)} — {html.escape(details[3] or "Silence (record 5 seconds)")}</option>'
        for code, details in LABELS.items()
    )
    document = f"""<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Walklin voice calibration capture</title><style>
body{{font:17px system-ui,sans-serif;max-width:720px;margin:24px auto;padding:0 16px;color:#17212b}}label,select,input,button{{display:block;width:100%;margin:12px 0}}select,input,button{{font:inherit;padding:12px}}button{{background:#174ea6;color:white;border:0;border-radius:8px}}.note{{background:#fff5d7;padding:12px;border-radius:8px}}#status{{min-height:1.5em}}
</style><h1>Walklin voice calibration</h1>
<p class="note">Local test capture only. This page does not request microphone, camera, backend authorization, or dashboard access. Use Samsung Voice Recorder, then upload one recording here over your trusted Wi-Fi.</p>
<label for="key">Local upload key (shown in the laptop console)</label><input id="key" type="password" autocomplete="off" required>
<label for="label">Recording prompt / category</label><select id="label">{options}</select>
<label for="audio">Choose the saved audio file</label><input id="audio" type="file" accept="audio/*,.m4a,.webm,.wav,.ogg,.mp3">
<button id="upload">Save recording privately on this laptop</button><p id="status" role="status" aria-live="polite"></p>
<p>Record each phrase naturally, with a brief pause before speaking. Repeat each positive intent and confirmation at least five times. Include quiet room and ordinary room-noise takes. For silence, record about five seconds without speaking.</p>
<script>
const labels={json.dumps({k:v[0] for k,v in LABELS.items()})};
document.querySelector('#upload').onclick=async()=>{{const file=document.querySelector('#audio').files[0];const status=document.querySelector('#status');if(!file){{status.textContent='Choose a recording first.';return;}}const label=document.querySelector('#label').value;const ext=(file.name.split('.').pop()||'').toLowerCase();if(!labels[label]||!['m4a','mp4','wav','webm','ogg','mp3'].includes(ext)){{status.textContent='Unsupported file type or category.';return;}}status.textContent='Uploading over the local network…';try{{const reply=await fetch('/upload',{{method:'POST',headers:{{'X-Calibration-Key':document.querySelector('#key').value,'X-Calibration-Label':label,'X-Audio-Format':ext}},body:file}});const result=await reply.json();status.textContent=reply.ok?`Saved sample ${{result.count}}.`:'Upload failed: '+(result.error||'unknown error');if(reply.ok)document.querySelector('#audio').value='';}}catch{{status.textContent='Upload failed. Check that both devices are on the same trusted Wi-Fi.';}}}};
</script></html>"""
    return document.encode("utf-8")


class CaptureHandler(http.server.BaseHTTPRequestHandler):
    server_version = "WalklinLocalCapture/1"

    def log_message(self, _format: str, *args) -> None:
        # Never log path, authorization key, file name, or user-supplied fields.
        return

    def _reply(self, status: int, content_type: str, data: bytes) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self) -> None:
        if self.path != "/":
            self._reply(404, "text/plain; charset=utf-8", b"Not found")
            return
        self._reply(200, "text/html; charset=utf-8", page())

    def do_POST(self) -> None:
        if self.path != "/upload":
            self._reply(404, "application/json", b'{"error":"not_found"}')
            return
        supplied = self.headers.get("X-Calibration-Key", "")
        if not secrets.compare_digest(supplied, self.server.capture_key):
            self._reply(403, "application/json", b'{"error":"forbidden"}')
            return
        label = self.headers.get("X-Calibration-Label", "")
        extension = self.headers.get("X-Audio-Format", "").lower().lstrip(".")
        if label not in LABELS or extension not in EXTENSIONS:
            self._reply(400, "application/json", b'{"error":"invalid_category_or_format"}')
            return
        try:
            size = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            size = 0
        if not 1 <= size <= MAX_AUDIO_BYTES:
            self._reply(413, "application/json", b'{"error":"audio_size_out_of_range"}')
            return
        data = self.rfile.read(size)
        if len(data) != size:
            self._reply(400, "application/json", b'{"error":"incomplete_upload"}')
            return
        sample_id = uuid.uuid4().hex
        filename = f"{sample_id}.{extension}"
        lang, stage, category, expected, action = LABELS[label]
        record = {
            "sample_id": sample_id, "file": filename, "label": label,
            "language": lang, "stage": stage, "category": category,
            "expected_text": expected, "expected_action": action,
            "media_type": MEDIA_TYPES[extension],
            "bytes": len(data),
        }
        with self.server.manifest_lock:
            (self.server.output_dir / filename).write_bytes(data)
            with (self.server.output_dir / "manifest.jsonl").open("a", encoding="utf-8") as stream:
                stream.write(json.dumps(record, ensure_ascii=False) + "\n")
            self.server.sample_count += 1
            count = self.server.sample_count
        self._reply(201, "application/json; charset=utf-8", json.dumps({"count": count}).encode())


class QuietCaptureServer(http.server.ThreadingHTTPServer):
    def handle_error(self, _request, _client_address) -> None:
        # Avoid default traceback output that includes client network details.
        return


def serve(args: argparse.Namespace) -> None:
    output_dir = args.output_dir or data_root() / datetime.now().strftime("%Y%m%d-%H%M%S")
    repository = Path(__file__).resolve().parents[1]
    if output_dir.resolve().is_relative_to(repository):
        raise SystemExit("Recording output must be outside the Git repository.")
    output_dir.mkdir(parents=True, exist_ok=True)
    manifest = output_dir / "manifest.jsonl"
    count = sum(1 for line in manifest.read_text(encoding="utf-8").splitlines() if line.strip()) if manifest.exists() else 0
    server = QuietCaptureServer((args.host, args.port), CaptureHandler)
    server.capture_key = secrets.token_urlsafe(16)
    server.output_dir = output_dir
    server.manifest_lock = threading.Lock()
    server.sample_count = count
    print(f"Private recording directory: {output_dir}")
    print(f"Listening on port {args.port}; open http://<this-computer-LAN-IP>:{args.port}/ on the Samsung.")
    for address in current_lan_addresses():
        print(f"Possible LAN URL: http://{address}:{args.port}/")
    print(f"Local upload key (enter it in the page): {server.capture_key}")
    print("Server access logs are disabled. Press Ctrl+C to stop.")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("Capture server stopped. Local recordings were retained in the private directory.")
    finally:
        server.server_close()


def normalized_words(text: str) -> list[str]:
    value = unicodedata.normalize("NFKC", text).casefold()
    return ["".join(ch for ch in word if ch.isalnum()) for word in value.split() if any(ch.isalnum() for ch in word)]


def word_error_rate(reference: str, hypothesis: str) -> float:
    ref, hyp = normalized_words(reference), normalized_words(hypothesis)
    if not ref:
        return 0.0 if not hyp else 1.0
    row = list(range(len(hyp) + 1))
    for i, left in enumerate(ref, 1):
        next_row = [i]
        for j, right in enumerate(hyp, 1):
            next_row.append(min(next_row[-1] + 1, row[j] + 1, row[j - 1] + (left != right)))
        row = next_row
    return row[-1] / len(ref)


def parse_env_file(path: Path) -> dict[str, str]:
    values: dict[str, str] = {}
    for line in path.read_text(encoding="utf-8").splitlines():
        match = re.match(r"^\s*([^#=][^=]*)=(.*)$", line)
        if match:
            name, value = match.group(1).strip(), match.group(2).strip()
            if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
                value = value[1:-1]
            values[name] = value
    return values


def read_samples(directory: Path) -> list[tuple[dict, bytes]]:
    manifest = directory / "manifest.jsonl"
    if not manifest.is_file():
        raise SystemExit(f"No manifest.jsonl found in {directory}")
    samples = []
    for line in manifest.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        record = json.loads(line)
        path = directory / record["file"]
        if path.parent.resolve() != directory.resolve() or not path.is_file():
            raise SystemExit("Manifest contains a missing or unsafe file path.")
        data = path.read_bytes()
        if not data or len(data) > MAX_AUDIO_BYTES:
            raise SystemExit("A recording is empty or exceeds the 4 MiB calibration limit.")
        samples.append((record, data))
    if not samples:
        raise SystemExit("No recordings have been uploaded yet.")
    return samples


def stt_base(audio: bytes, media_type: str, language: str, token: str, endpoint: str) -> dict:
    body = json.dumps({
        "audio_base64": base64.b64encode(audio).decode("ascii"),
        "content_type": media_type, "filename": "calibration-audio", "language": language,
    }).encode()
    request = urllib.request.Request(endpoint, body, {
        "Content-Type": "application/json", "X-Walklin-Engine-Token": token,
    })
    started = time.perf_counter()
    try:
        with urllib.request.urlopen(request, timeout=120) as response:
            result = json.loads(response.read())
    except urllib.error.HTTPError as error:
        raise RuntimeError(f"base STT returned HTTP {error.code}") from None
    except (urllib.error.URLError, TimeoutError):
        raise RuntimeError("base STT worker could not be reached or timed out") from None
    result["_round_trip_ms"] = round((time.perf_counter() - started) * 1000, 1)
    return result


CHILD_RUNNER = r'''import base64, json, os, resource, sys, time, gc
from faster_whisper import WhisperModel
name = sys.argv[1]
started = time.perf_counter()
model = WhisperModel(name, device="cpu", compute_type="int8")
load_ms = round((time.perf_counter() - started) * 1000, 1)
def rss_bytes():
    try:
        for line in open("/proc/self/status", encoding="ascii"):
            if line.startswith("VmRSS:"): return int(line.split()[1]) * 1024
    except OSError: pass
    return None
print(json.dumps({"kind":"model","model":name,"load_ms":load_ms,"rss_bytes_after_load":rss_bytes()}), flush=True)
for line in sys.stdin:
    item = json.loads(line)
    data = base64.b64decode(item["audio_base64"], validate=True)
    path = "/tmp/walklin-calibration-" + item["sample_id"] + "." + item["extension"]
    with open(path,"wb") as output: output.write(data)
    started = time.perf_counter()
    try:
        segments, info = model.transcribe(path, language=item["language"], task="transcribe", vad_filter=True)
        segments = list(segments)
        text = " ".join(segment.text.strip() for segment in segments).strip()
        logs = [float(s.avg_logprob) for s in segments]
        silence = [float(s.no_speech_prob) for s in segments]
        compression = [float(s.compression_ratio) for s in segments]
        output = {"kind":"result","sample_id":item["sample_id"],"text":text,
          "processing_ms":round((time.perf_counter()-started)*1000,1),
          "language":info.language,"duration_seconds":float(info.duration) if info.duration is not None else None,
          "segment_count":len(segments),"min_avg_logprob":min(logs) if logs else None,
          "max_no_speech_prob":max(silence) if silence else None,
          "max_compression_ratio":max(compression) if compression else None,
          "rss_bytes_after_transcription":rss_bytes(),"peak_rss_bytes":resource.getrusage(resource.RUSAGE_SELF).ru_maxrss*1024}
        print(json.dumps(output,ensure_ascii=False),flush=True)
    finally:
        try: os.remove(path)
        except OSError: pass
'''


class DockerStats:
    """Sample whole-container CPU and memory without changing container state."""
    def __init__(self, container: str):
        self.container = container
        self.samples: list[tuple[float | None, int | None]] = []
        self.stop_event = threading.Event()
        self.thread = threading.Thread(target=self._run, daemon=True)

    @staticmethod
    def _bytes(value: str) -> int | None:
        match = re.match(r"\s*([\d.]+)\s*(B|kB|KB|KiB|MB|MiB|GB|GiB|TB|TiB)", value)
        if not match:
            return None
        multiplier = {"B":1,"kB":1000,"KB":1000,"KiB":1024,"MB":1000000,"MiB":1048576,"GB":1000000000,"GiB":1073741824,"TB":1000000000000,"TiB":1099511627776}[match.group(2)]
        return int(float(match.group(1)) * multiplier)

    def _run(self) -> None:
        while not self.stop_event.is_set():
            try:
                result = subprocess.run(
                    ["docker", "stats", "--no-stream", "--format", "{{.CPUPerc}}|{{.MemUsage}}", self.container],
                    capture_output=True, text=True, timeout=8, check=True,
                )
                line = result.stdout.strip().splitlines()[0]
                cpu_text, memory = line.split("|", 1)
                used = memory.split("/", 1)[0]
                self.samples.append((float(cpu_text.strip().rstrip("%")), self._bytes(used)))
            except (OSError, subprocess.SubprocessError, ValueError, IndexError):
                pass
            self.stop_event.wait(1.0)

    def start(self) -> None:
        self.thread.start()

    def finish(self) -> dict:
        self.stop_event.set()
        self.thread.join(timeout=10)
        cpus = [cpu for cpu, _ in self.samples if cpu is not None]
        memories = [memory for _, memory in self.samples if memory is not None]
        return {
            "container_cpu_samples": len(cpus),
            "container_cpu_mean_percent": round(sum(cpus) / len(cpus), 1) if cpus else None,
            "container_cpu_peak_percent": round(max(cpus), 1) if cpus else None,
            "container_memory_baseline_bytes": memories[0] if memories else None,
            "container_memory_peak_bytes": max(memories) if memories else None,
            "container_memory_peak_delta_bytes": max(memories) - memories[0] if memories else None,
        }


def run_small(samples: list[tuple[dict, bytes]], container: str) -> tuple[dict, dict[str, dict]]:
    arguments = ["docker", "exec", "-i", container, "python", "-u", "-c", CHILD_RUNNER, "small"]
    stats = DockerStats(container)
    stats.start()
    stdin_lines = []
    for record, data in samples:
        stdin_lines.append(json.dumps({
            "sample_id": record["sample_id"], "language": record["language"],
            "extension": Path(record["file"]).suffix.lstrip("."),
            "audio_base64": base64.b64encode(data).decode("ascii"),
        }))
    try:
        process = subprocess.run(arguments, input="\n".join(stdin_lines) + "\n", capture_output=True,
                                 text=True, encoding="utf-8", timeout=3600)
    except (OSError, subprocess.SubprocessError):
        stats_result = stats.finish()
        raise RuntimeError("small model runner could not start or timed out") from None
    stats_result = stats.finish()
    if process.returncode:
        raise RuntimeError(f"small model runner failed (exit {process.returncode}); check whether model download is available")
    metadata: dict = {}
    results: dict[str, dict] = {}
    for line in process.stdout.splitlines():
        try:
            item = json.loads(line)
        except json.JSONDecodeError:
            continue
        if item.get("kind") == "model":
            metadata = {key: value for key, value in item.items() if key != "kind"}
        elif item.get("kind") == "result":
            results[item["sample_id"]] = item
    if len(results) != len(samples):
        raise RuntimeError("small model runner returned an incomplete result set; no transcript was printed")
    metadata["container_stats"] = stats_result
    return metadata, results


def compare(args: argparse.Namespace) -> None:
    directory = args.recordings.resolve()
    samples = read_samples(directory)
    if args.verify_only:
        print(f"Validated {len(samples)} local audio files and manifest. No inference was run.")
        return
    env = parse_env_file(args.env_file)
    token = env.get("WALKLIN_STT_ENGINE_TOKEN") or env.get("WALKLIN_AI_ENGINE_TOKEN")
    if not token:
        raise SystemExit("No STT worker token is configured in the selected environment file.")
    base_stats = DockerStats(args.container)
    base_stats.start()
    base: dict[str, dict] = {}
    try:
        for record, data in samples:
            content_type = record.get("media_type") or "audio/" + Path(record["file"]).suffix.lstrip(".")
            if content_type == "audio/m4a":
                content_type = "audio/mp4"
            base[record["sample_id"]] = stt_base(data, content_type, record["language"], token, args.endpoint)
    finally:
        base_stats_result = base_stats.finish()
    small_meta, small = run_small(samples, args.container)

    # Import the exact production command matcher; this is pure classification
    # and does not create a request, challenge, link, or authorization.
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))
    from app.core.dashboard_voice import classify

    rows = []
    for record, _ in samples:
        for model_name, result in (("base", base[record["sample_id"]]), ("small", small[record["sample_id"]])):
            text = str(result.get("text", ""))
            action = classify(text, stage=record["stage"], language=record["language"])
            evidence = result.get("recognition_evidence") or result
            expected_text = record["expected_text"]
            rows.append({
                "sample": record["sample_id"][:8], "label": record["label"], "model": model_name,
                "exact_text_match": normalized_words(text) == normalized_words(expected_text),
                "word_error_rate": round(word_error_rate(expected_text, text), 3),
                "expected_action": record["expected_action"] or "none",
                "classified_action": action or "none",
                "action_correct": (action or "") == record["expected_action"],
                "returned_language_matches_requested": result.get("language") == record["language"],
                "segment_count": evidence.get("segment_count"),
                "min_avg_logprob": evidence.get("min_avg_logprob"),
                "max_no_speech_prob": evidence.get("max_no_speech_prob"),
                "max_compression_ratio": evidence.get("max_compression_ratio"),
                "duration_seconds": evidence.get("duration_seconds"),
                "processing_ms": result.get("processing_ms"),
                "round_trip_ms": result.get("_round_trip_ms"),
                "audio_bytes": record["bytes"],
            })
    report = {
        "created_utc": datetime.now(timezone.utc).isoformat(),
        "sample_count": len(samples),
        "base_model": "base", "base_container_stats": base_stats_result,
        "small_model": small_meta, "language_mode": "forced from each sample label to mirror production; returned-language equality is not independent detection",
        "results": rows,
        "privacy": "No transcript or audio is written to the report. Audio remains in the local recording directory.",
    }
    report_path = directory / "comparison-report.json"
    report_path.write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(f"Compared {len(samples)} same recordings with base and small.")
    print(f"Private summary: {report_path}")
    print("Columns: category, exact-text match, WER, production command classification, quality metrics, processing time.")
    print("Transcripts were used in memory only; none were printed or saved in the report.")
    print("Base whole-container resource sample: " + json.dumps(base_stats_result, sort_keys=True))
    print("Small process model-load/RSS and container resource sample: " + json.dumps(small_meta, sort_keys=True))


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    server = commands.add_parser("serve", help="accept private audio uploads from a phone on trusted Wi-Fi")
    server.add_argument("--host", default="0.0.0.0")
    server.add_argument("--port", type=int, default=8765)
    server.add_argument("--output-dir", type=Path)
    server.set_defaults(func=serve)
    runner = commands.add_parser("compare", help="compare local samples against base and isolated small")
    runner.add_argument("recordings", type=Path)
    runner.add_argument("--env-file", type=Path, default=Path("docker/.env.docker"))
    runner.add_argument("--endpoint", default="http://127.0.0.1:8092/v1/transcribe")
    runner.add_argument("--container", default="multimedia-stt-1")
    runner.add_argument("--verify-only", action="store_true")
    runner.set_defaults(func=compare)
    args = parser.parse_args()
    if args.command == "serve" and not 1024 <= args.port <= 65535:
        parser.error("Capture port must be between 1024 and 65535.")
    args.func(args)


if __name__ == "__main__":
    main()
