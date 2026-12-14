# One image, two runtimes: Node serves the app, python speaks with Piper.
# The voice model is baked in, so a deploy never downloads it at request time.
FROM node:20-slim

RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 python3-pip \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# speech first: it is the slow layer to build and it changes rarely
RUN pip3 install --no-cache-dir --break-system-packages piper-tts==1.9.1

# the voice, kept in the image (63 MB) instead of fetched per request
RUN mkdir -p /app/voices \
 && python3 -c "import urllib.request; \
base='https://huggingface.co/rhasspy/piper-voices/resolve/main/ar/ar_JO/kareem/medium/ar_JO-kareem-medium.onnx'; \
[urllib.request.urlretrieve(base + suffix, '/app/voices/ar_JO-kareem-medium.onnx' + suffix) for suffix in ('', '.json')]"

COPY server /app/server

ENV PORT=10000 \
    AUDIO_MODE=piper \
    PIPER_MODEL=/app/voices/ar_JO-kareem-medium.onnx \
    PIPER_MAX_QUEUE=3 \
    PIPER_RAM_LIMIT_MB=430

WORKDIR /app/server
CMD ["node", "node-server.js"]
