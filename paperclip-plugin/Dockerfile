# Paperclip + the Instinct bridge in one image.
#
# Same service, same plan: the bridge package ships inside the image next to
# Paperclip's own bundled plugins, so nothing is installed at runtime and no
# extra disk is needed.
FROM node:22-bookworm-slim AS build
WORKDIR /build
COPY package.json tsconfig.json build-ui.mjs ./
COPY src ./src
COPY migrations ./migrations
RUN npm install --no-audit --no-fund \
 && npm run build \
 && node build-ui.mjs \
 && npm prune --omit=dev

FROM ghcr.io/paperclipai/paperclip:latest
USER root
COPY --from=build --chown=node:node /build /app/packages/plugins/instinct-bridge
USER node
ENV PAPERCLIP_BUNDLED_PLUGIN_ROOT=/app/packages/plugins
# Register the external adapter at boot: the host reads this store file.
COPY --chown=node:node adapter-plugins.json /paperclip/adapter-plugins.json
