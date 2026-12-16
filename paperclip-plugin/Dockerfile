# Paperclip + the Instinct bridge, in one image.
#
# Same service, same plan, no extra Render service and no paid disk: the bridge
# package is baked into the image next to Paperclip's own bundled plugins.
FROM node:22-bookworm-slim AS build
WORKDIR /build
COPY package.json tsconfig.json ./
COPY src ./src
RUN npm install --no-audit --no-fund && npm run build && npm prune --omit=dev

FROM ghcr.io/paperclipai/paperclip:latest
USER root
# Paperclip reads bundled plugins from /app/packages/plugins by default; keep
# the image's own catalog and add ours beside it.
COPY --from=build --chown=node:node /build /app/packages/plugins/instinct-bridge
USER node
ENV PAPERCLIP_BUNDLED_PLUGIN_ROOT=/app/packages/plugins
