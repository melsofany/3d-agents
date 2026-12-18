# One image, two runtimes: Node serves the app, python speaks with Piper.
# Build context is server/ (Render's Root Directory), so every COPY here is
# relative to this folder and the model is fetched during the build.
FROM node:20-slim

RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 python3-pip \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# the speech layer changes rarely: install it before the app code
RUN pip3 install --no-cache-dir --break-system-packages piper-tts==1.9.1

# the voice lives in the image (61 MB) instead of being fetched per request
RUN mkdir -p /app/voices \
 && python3 -c "import urllib.request; \
base='https://huggingface.co/rhasspy/piper-voices/resolve/main/ar/ar_JO/kareem/medium/ar_JO-kareem-medium.onnx'; \
[urllib.request.urlretrieve(base + suffix, '/app/voices/ar_JO-kareem-medium.onnx' + suffix) for suffix in ('', '.json')]"

COPY . /app

ENV PORT=10000 \
    AUDIO_MODE=piper \
    PIPER_MODEL=/app/voices/ar_JO-kareem-medium.onnx \
    PIPER_MAX_QUEUE=3 \
    PIPER_RECYCLE_MB=400

CMD ["node", "node-server.js"]
