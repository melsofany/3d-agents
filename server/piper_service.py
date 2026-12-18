"""Piper speech worker: the model is loaded once and stays loaded.

Reads one JSON request per line on stdin, writes framed PCM to stdout:
  [4-byte big-endian length][payload]   payload = raw 16-bit mono PCM
  length 0 marks the end of one request.
The first frame is JSON metadata with the sample rate, written at startup.
"""
import json
import struct
import sys

try:
    from piper_tts import PiperVoice
except ImportError:                     # older wheels expose the old name
    from piper import PiperVoice


def write_frame(payload: bytes) -> None:
    sys.stdout.buffer.write(struct.pack(">I", len(payload)))
    sys.stdout.buffer.write(payload)
    sys.stdout.buffer.flush()


def main() -> None:
    model = sys.argv[1]
    voice = PiperVoice.load(model)
    write_frame(json.dumps({"sample_rate": voice.config.sample_rate}).encode("utf-8"))
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            text = str(json.loads(line).get("text", "")).strip()
        except Exception:
            text = ""
        if text:
            for chunk in voice.synthesize(text):
                audio = getattr(chunk, "audio_int16_bytes", None)
                if audio:
                    write_frame(audio)
        write_frame(b"")          # end of this request


if __name__ == "__main__":
    main()
