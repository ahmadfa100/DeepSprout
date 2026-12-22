"""Speech-to-text benchmark on real recordings: word error rate and speed for the installed Whisper models.

Usage (each .wav/.webm/.ogg/.mp3 in FOLDER needs a .txt with the exact words spoken, same file name):
    python -I tools/azm-bench/bench_speech.py FOLDER [base.en small.en]
    python -I tools/azm-bench/bench_speech.py --practices      # the nine Listening practice WAVs (synthetic macOS voice)

Runs on CPU int8, the same settings as tools/azm-audio/azm_audio.py, so the numbers match what Azm uses.
"""
import json
import os
import re
import sys
import time
from pathlib import Path

import av
import numpy as np
from faster_whisper import WhisperModel

MODELS = Path(os.environ.get("AZM_MODELS_DIR", Path(os.environ.get("LOCALAPPDATA", ".")) / "DeepSprout" / "models"))
ROOT = Path(__file__).resolve().parents[2]


def words(text: str) -> list[str]:
    text = text.lower().replace("’", "'")
    text = re.sub(r"[^a-z0-9' ]+", " ", text)
    return [word.strip("'") for word in text.split() if word.strip("'")]


def wer(reference: list[str], hypothesis: list[str]) -> float:
    # Word-level Levenshtein distance divided by the reference length.
    previous = list(range(len(hypothesis) + 1))
    for i, ref in enumerate(reference, 1):
        current = [i]
        for j, hyp in enumerate(hypothesis, 1):
            current.append(min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (ref != hyp)))
        previous = current
    return previous[-1] / max(1, len(reference))


def decode(file: Path) -> np.ndarray:
    # The same decoder as the audio service (faster-whisper's own decoder breaks with PyAV 19).
    resampler = av.AudioResampler(format="s16", layout="mono", rate=16000)
    chunks = []
    with av.open(str(file), mode="r") as container:
        for frame in container.decode(audio=0):
            chunks.extend(part.to_ndarray() for part in resampler.resample(frame))
        chunks.extend(part.to_ndarray() for part in resampler.resample(None))
    return np.concatenate(chunks, axis=1).flatten().astype(np.float32) / 32768.0


def samples(folder: str) -> list[tuple[Path, str]]:
    if folder == "--practices":
        catalog = json.loads((ROOT / "src/DeepSprout.Web/App_Data/practices.json").read_text(encoding="utf-8"))
        audio = ROOT / "src/DeepSprout.Web/wwwroot/assets/practices"
        return [(audio / f"{item['id']}.wav", item["content"]) for item in catalog["definitions"]
                if item["practiceType"] == "listening" and (audio / f"{item['id']}.wav").exists()]
    pairs = []
    for file in sorted(Path(folder).iterdir()):
        if file.suffix.lower() in (".wav", ".webm", ".ogg", ".mp3", ".m4a") and file.with_suffix(".txt").exists():
            pairs.append((file, file.with_suffix(".txt").read_text(encoding="utf-8")))
    return pairs


def main() -> None:
    folder = sys.argv[1]
    names = sys.argv[2:] or ["base.en", "small.en"]
    items = samples(folder)
    print(f"{len(items)} recordings from {folder}")
    for name in names:
        model = WhisperModel(str(MODELS / "whisper" / name), device="cpu", compute_type="int8", cpu_threads=4)
        total_ref, total_err, audio_seconds, seconds = 0, 0.0, 0.0, 0.0
        for file, text in items:
            started = time.perf_counter()
            segments, info = model.transcribe(decode(file), language="en", beam_size=1, vad_filter=True, condition_on_previous_text=False)
            heard = " ".join(segment.text.strip() for segment in segments)
            elapsed = time.perf_counter() - started
            reference = words(text)
            error = wer(reference, words(heard))
            total_ref += len(reference)
            total_err += error * len(reference)
            audio_seconds += info.duration
            seconds += elapsed
            print(f"  {name:9} {file.name:34} {info.duration:5.1f}s audio  {elapsed:5.2f}s  WER {error:6.1%}")
        print(f"{name}: overall WER {total_err / max(1, total_ref):.1%} over {total_ref} words; "
              f"{audio_seconds:.0f}s of audio in {seconds:.1f}s ({audio_seconds / max(seconds, 0.01):.1f}x real time)\n")


if __name__ == "__main__":
    main()
