# Azm audio service

Local speech for Azm: Faster Whisper (speech-to-text, CPU int8) and Piper (text-to-speech).
Only DeepSprout.Web calls it. It listens on 127.0.0.1, refuses browser requests (any `Origin` header) and,
when `AZM_AUDIO_KEY` is set, every request must carry the same key. Audio is processed in memory and never saved.

```
python -I tools/azm-audio/download_models.py      # once: Whisper base.en/small.en and six Piper voices
setx AZM_AUDIO_KEY "<random value>"                # once; the web app reads the same variable
python -I -W ignore tools/azm-audio/azm_audio.py   # start
```

Settings: `AZM_WHISPER` (base.en), `AZM_WHISPER_DEVICE` (cpu), `AZM_VOICE` (en_US-lessac-medium), `AZM_AUDIO_PORT` (8765).
Benchmarks: `tools/azm-bench/bench_audio.py`. Full notes: `docs/implementation/azm-ai-integration.md`.
