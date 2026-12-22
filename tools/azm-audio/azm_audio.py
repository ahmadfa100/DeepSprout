"""Azm local audio service: speech-to-text (Faster Whisper) and text-to-speech (Piper).

Only DeepSprout.Web calls this service. It listens on 127.0.0.1, and when AZM_AUDIO_KEY is set every request
must carry the same value in the X-Azm-Audio-Key header. Audio is processed in memory and never written to disk.
All business logic stays in ASP.NET Core; this file only converts audio.

Start:   python -I tools/azm-audio/azm_audio.py
Settings (environment variables, all optional):
  AZM_AUDIO_PORT     8765
  AZM_AUDIO_KEY      shared secret (also set Azm:AudioKey for DeepSprout.Web)
  AZM_MODELS_DIR     %LOCALAPPDATA%/DeepSprout/models
  AZM_WHISPER        base.en          (folder under models/whisper)
  AZM_WHISPER_DEVICE cpu              (cpu keeps GPU memory free for Ollama)
  AZM_VOICE          en_US-lessac-medium   (default voice; a request may name another installed voice)
"""
import hmac
import io
import json
import os
import threading
import time
import wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import av
import numpy as np
from faster_whisper import WhisperModel
from piper import PiperVoice, SynthesisConfig

PORT = int(os.environ.get("AZM_AUDIO_PORT", "8765"))
KEY = os.environ.get("AZM_AUDIO_KEY", "")
MODELS = Path(os.environ.get("AZM_MODELS_DIR", Path(os.environ.get("LOCALAPPDATA", ".")) / "DeepSprout" / "models"))
WHISPER_NAME = os.environ.get("AZM_WHISPER", "base.en")
WHISPER_DEVICE = os.environ.get("AZM_WHISPER_DEVICE", "cpu")
VOICE_NAME = os.environ.get("AZM_VOICE", "en_US-lessac-medium")
MAX_AUDIO_BYTES = 3_000_000
MAX_AUDIO_SECONDS = 30
MAX_TEXT = 1600


# Every Piper voice installed under models/piper. A request may only choose one of these names.
INSTALLED = {path.stem: path for path in (MODELS / "piper").rglob("*.onnx")}
if VOICE_NAME not in INSTALLED:
    raise SystemExit(f"Piper voice {VOICE_NAME} not found under {MODELS / 'piper'}")


print(f"Loading Whisper {WHISPER_NAME} on {WHISPER_DEVICE} (int8)...", flush=True)
whisper = WhisperModel(str(MODELS / "whisper" / WHISPER_NAME), device=WHISPER_DEVICE,
                       compute_type="int8" if WHISPER_DEVICE == "cpu" else "int8_float16", cpu_threads=4)
print(f"Loading Piper voice {VOICE_NAME} ({len(INSTALLED)} installed)...", flush=True)
loaded = {VOICE_NAME: PiperVoice.load(INSTALLED[VOICE_NAME])}
# A slightly slower pace sounds calmer for Azm.
speech = SynthesisConfig(length_scale=1.08, noise_scale=0.6, noise_w_scale=0.8)
whisper_lock = threading.Lock()
voice_lock = threading.Lock()


def decode(audio: bytes) -> np.ndarray:
    """Decode any browser recording (WebM/Opus, Ogg, WAV, MP4) to 16 kHz mono float32 in memory.

    faster-whisper's own decoder passes an argument that the installed PyAV 19 no longer accepts,
    so the service decodes with PyAV directly."""
    resampler = av.AudioResampler(format="s16", layout="mono", rate=16000)
    chunks = []
    with av.open(io.BytesIO(audio), mode="r") as container:
        for frame in container.decode(audio=0):
            chunks.extend(part.to_ndarray() for part in resampler.resample(frame))
        chunks.extend(part.to_ndarray() for part in resampler.resample(None))
    if not chunks:
        raise ValueError("The recording contained no audio.")
    samples = np.concatenate(chunks, axis=1).flatten().astype(np.float32) / 32768.0
    if samples.size / 16000 > MAX_AUDIO_SECONDS + 1:
        raise ValueError("Recording is longer than 30 seconds.")
    # Quiet laptop microphones (peaks around 5% of full scale) are otherwise dropped by the voice-activity filter
    # as silence. Bring the loudest part up to about 90%, with at most 20x gain so pure noise is not amplified wildly.
    peak = float(np.max(np.abs(samples))) if samples.size else 0.0
    if 0.0 < peak < 0.5:
        samples = samples * min(20.0, 0.9 / peak)
    return samples


def transcribe(audio: bytes) -> dict:
    started = time.perf_counter()
    samples = decode(audio)
    with whisper_lock:
        segments, info = whisper.transcribe(samples, language="en", beam_size=1, vad_filter=True,
                                            condition_on_previous_text=False)
        text = " ".join(segment.text.strip() for segment in segments).strip()
    return {"text": text[:800], "audioSeconds": round(info.duration, 2),
            "processingSeconds": round(time.perf_counter() - started, 3)}


def speak(text: str, name: str | None = None) -> bytes:
    name = name if name in INSTALLED else VOICE_NAME
    buffer = io.BytesIO()
    with voice_lock:
        if name not in loaded:
            if len(loaded) >= 3:  # keep memory small: at most three voices in memory
                loaded.pop(next(key for key in loaded if key != VOICE_NAME))
            loaded[name] = PiperVoice.load(INSTALLED[name])
        with wave.open(buffer, "wb") as wav:
            loaded[name].synthesize_wav(text, wav, syn_config=speech)
    return buffer.getvalue()


class Handler(BaseHTTPRequestHandler):
    server_version = "AzmAudio"
    sys_version = ""

    def log_message(self, fmt, *args):  # no request logging: transcripts and text are private
        pass

    def authorized(self) -> bool:
        if self.client_address[0] not in ("127.0.0.1", "::1"):
            return False
        # Browsers always send Origin on cross-site requests. DeepSprout.Web never does, so a web page
        # cannot use this local service even though it listens on this computer.
        if self.headers.get("Origin") is not None:
            return False
        return not KEY or hmac.compare_digest(self.headers.get("X-Azm-Audio-Key", ""), KEY)

    def reply(self, status: int, body: bytes, content_type: str = "application/json"):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def error(self, status: int, message: str):
        self.reply(status, json.dumps({"error": message}).encode())

    def read_body(self, limit: int) -> bytes | None:
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0 or length > limit:
            return None
        return self.rfile.read(length)

    def do_GET(self):
        if not self.authorized():
            return self.error(403, "Forbidden")
        if self.path == "/health":
            return self.reply(200, json.dumps({"ready": True, "whisper": WHISPER_NAME, "voice": VOICE_NAME,
                                               "voices": sorted(INSTALLED)}).encode())
        self.error(404, "Not found")

    def do_POST(self):
        if not self.authorized():
            return self.error(403, "Forbidden")
        try:
            if self.path == "/transcribe":
                audio = self.read_body(MAX_AUDIO_BYTES)
                if audio is None:
                    return self.error(413, "Send a recording under 3 MB.")
                return self.reply(200, json.dumps(transcribe(audio)).encode())
            if self.path == "/speak":
                body = self.read_body(12_000)
                request = json.loads(body or b"{}") if body else {}
                text = (request.get("text") or "").strip()
                if not text or len(text) > MAX_TEXT:
                    return self.error(400, "Send 1-1600 characters of text.")
                return self.reply(200, speak(text, request.get("voice")), "audio/wav")
            self.error(404, "Not found")
        except ValueError as problem:
            self.error(400, str(problem))
        except Exception as problem:  # decoding failures from unusual recordings
            self.error(422, f"Audio could not be processed ({type(problem).__name__}).")


if __name__ == "__main__":
    # Warm both models once so the first real request is fast.
    speak("Hello.")
    server = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    print(f"Azm audio service ready on http://127.0.0.1:{PORT} (key {'required' if KEY else 'not set'})", flush=True)
    server.serve_forever()
