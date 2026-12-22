"""Benchmark Piper voices and Faster Whisper sizes on this machine.

For each voice: synthesis latency and real-time factor, then round-trip intelligibility (Whisper transcribes the
synthesized speech; word error rate against the original text). Samples are saved for a human listening review.
Usage: python -I tools/azm-bench/bench_audio.py [output_dir]
"""
import io, os, re, sys, time, wave
import av
import numpy as np
from pathlib import Path
from faster_whisper import WhisperModel
from piper import PiperVoice, SynthesisConfig

MODELS = Path(os.environ.get("LOCALAPPDATA", ".")) / "DeepSprout" / "models"
OUT = Path(sys.argv[1]) if len(sys.argv) > 1 else Path("azm-voice-samples")
OUT.mkdir(parents=True, exist_ok=True)
SENTENCES = [
    "You have one practice and a short walk planned for today. Your weekly review is open whenever you're ready.",
    "I've prepared a lighter plan for next week. Nothing changes until you review and confirm it.",
]
config = SynthesisConfig(length_scale=1.08, noise_scale=0.6, noise_w_scale=0.8)

def decode(data):
    resampler = av.AudioResampler(format="s16", layout="mono", rate=16000)
    chunks = []
    with av.open(io.BytesIO(data), mode="r") as container:
        for frame in container.decode(audio=0):
            chunks.extend(p.to_ndarray() for p in resampler.resample(frame))
        chunks.extend(p.to_ndarray() for p in resampler.resample(None))
    return np.concatenate(chunks, axis=1).flatten().astype(np.float32) / 32768.0

def words(text): return re.sub(r"[^a-z' ]", " ", text.lower()).split()
def wer(ref, hyp):
    r, h = words(ref), words(hyp)
    d = [[0] * (len(h) + 1) for _ in range(len(r) + 1)]
    for i in range(len(r) + 1): d[i][0] = i
    for j in range(len(h) + 1): d[0][j] = j
    for i in range(1, len(r) + 1):
        for j in range(1, len(h) + 1):
            d[i][j] = min(d[i-1][j] + 1, d[i][j-1] + 1, d[i-1][j-1] + (r[i-1] != h[j-1]))
    return d[len(r)][len(h)] / max(1, len(r))

whispers = {}
for size in ["base.en", "small.en"]:
    t = time.perf_counter()
    whispers[size] = WhisperModel(str(MODELS / "whisper" / size), device="cpu", compute_type="int8", cpu_threads=4)
    print(f"whisper {size} load {time.perf_counter()-t:.2f}s")

print(f"\n{'voice':40} {'synth s':>8} {'audio s':>8} {'RTF':>6} {'WER base':>9} {'WER small':>10} {'stt base s':>11} {'stt small s':>12}")
for onnx in sorted((MODELS / "piper").rglob("*.onnx")):
    voice = PiperVoice.load(onnx)
    voice_name = onnx.stem
    synth = audio_len = 0.0
    errors = {"base.en": [], "small.en": []}
    stt = {"base.en": 0.0, "small.en": 0.0}
    for index, sentence in enumerate(SENTENCES):
        buffer = io.BytesIO()
        t = time.perf_counter()
        with wave.open(buffer, "wb") as wav:
            voice.synthesize_wav(sentence, wav, syn_config=config)
        synth += time.perf_counter() - t
        data = buffer.getvalue()
        with wave.open(io.BytesIO(data)) as wav:
            audio_len += wav.getnframes() / wav.getframerate()
        (OUT / f"{voice_name}-{index + 1}.wav").write_bytes(data)
        for size, model in whispers.items():
            t = time.perf_counter()
            segments, _ = model.transcribe(decode(data), language="en", beam_size=1, vad_filter=True)
            text = " ".join(s.text for s in segments)
            stt[size] += time.perf_counter() - t
            errors[size].append(wer(sentence, text))
    n = len(SENTENCES)
    print(f"{voice_name:40} {synth/n:8.2f} {audio_len/n:8.2f} {synth/audio_len:6.2f} "
          f"{sum(errors['base.en'])/n:9.3f} {sum(errors['small.en'])/n:10.3f} {stt['base.en']/n:11.2f} {stt['small.en']/n:12.2f}")
print(f"\nSamples saved in {OUT.resolve()}")
