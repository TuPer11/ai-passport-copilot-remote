"""Recognize a device WAV locally with the model included in this package."""

import json
import sys
import wave
from pathlib import Path

import numpy as np
import sherpa_onnx


SENSEVOICE_DIR = "sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17"


def build_recognizer(models):
    sense_dir = models / SENSEVOICE_DIR
    sense_model = sense_dir / "model.int8.onnx"
    if not (sense_model.is_file() and (sense_dir / "tokens.txt").is_file()):
        raise FileNotFoundError("SenseVoice model not found under " + str(sense_dir))
    recognizer = sherpa_onnx.OfflineRecognizer.from_sense_voice(
        model=str(sense_model),
        tokens=str(sense_dir / "tokens.txt"),
        num_threads=2,
        use_itn=True,
        language="auto",
    )
    return recognizer, "SenseVoice"


def main():
    models = Path(__file__).resolve().parent / "models"
    recognizer, name = build_recognizer(models)
    if sys.argv[1] == "--check":
        print(f"{name} model loaded")
        return

    with wave.open(sys.argv[1], "rb") as recording:
        if (recording.getframerate(), recording.getnchannels(), recording.getsampwidth()) != (16000, 1, 2):
            raise ValueError("Expected 16 kHz mono PCM16")
        samples = np.frombuffer(recording.readframes(recording.getnframes()), dtype="<i2").astype(np.float32)
    samples /= 32768.0
    samples -= samples.mean()
    peak = float(np.max(np.abs(samples)))
    if peak < 0.002:
        print(json.dumps({"text": ""}))
        return
    samples *= min(0.8 / peak, 8.0)
    stream = recognizer.create_stream()
    stream.accept_waveform(16000, samples)
    recognizer.decode_stream(stream)
    print(json.dumps({"text": stream.result.text}))


if __name__ == "__main__":
    main()
