"""Downloads the Faster Whisper (base.en, small.en) and candidate Piper voices used by Azm into %LOCALAPPDATA%/DeepSprout/models."""
import os, time
from huggingface_hub import snapshot_download, hf_hub_download
root = os.path.join(os.environ.get("LOCALAPPDATA", "."), "DeepSprout", "models")
t=time.time()
for size in ["base.en", "small.en"]:
    p = snapshot_download(f"Systran/faster-whisper-{size}", local_dir=fr"{root}\whisper\{size}")
    print("whisper", size, p, round(time.time()-t,1), flush=True)
voices = [
  "en/en_US/lessac/medium/en_US-lessac-medium",
  "en/en_US/amy/medium/en_US-amy-medium",
  "en/en_US/hfc_male/medium/en_US-hfc_male-medium",
  "en/en_US/ryan/medium/en_US-ryan-medium",
  "en/en_GB/alan/medium/en_GB-alan-medium",
  "en/en_GB/northern_english_male/medium/en_GB-northern_english_male-medium",
]
for v in voices:
    for ext in [".onnx", ".onnx.json"]:
        try:
            hf_hub_download("rhasspy/piper-voices", v + ext, local_dir=fr"{root}\piper")
        except Exception as e:
            print("FAILED", v, ext, e, flush=True)
    print("piper", v, round(time.time()-t,1), flush=True)
print("DONE")
