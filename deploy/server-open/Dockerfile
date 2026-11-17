# syntax=docker/dockerfile:1
# Open Self-Hosted Server Edition (@hzc/server): BYOK APIs + .hzpack Asset Packs + Skills + MCP Agent.
# Build from repository root:
#   docker build -f deploy/server-open/Dockerfile -t haizhu-infinity-canvas-open:latest .
FROM --platform=$BUILDPLATFORM node:22-slim AS build
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH
RUN corepack enable
WORKDIR /app
COPY . .
ENV ELECTRON_SKIP_BINARY_DOWNLOAD=1
RUN pnpm install --frozen-lockfile --filter @hzc/core --filter @hzc/server --filter @hzc/web \
 && pnpm --filter @hzc/core build \
 && pnpm --filter @hzc/web build \
 && pnpm --filter @hzc/server build

FROM node:22-slim
LABEL org.opencontainers.image.title="Haizhu Infinity Canvas (Open Server)" \
      org.opencontainers.image.description="Open self-hosted infinite canvas & creative studio (BYOK + Asset Packs + Skills + MCP)" \
      org.opencontainers.image.source="https://github.com/HaizhuAI/HaizhuInfinityCanvas"
WORKDIR /app
RUN useradd -m -u 10001 hzc && mkdir -p /data && chown hzc /data
COPY --from=build /app/apps/server/dist ./server
COPY --from=build /app/apps/web/dist ./web
COPY --from=build /app/THIRD_PARTY_NOTICES.md ./THIRD_PARTY_NOTICES.md
ENV HZC_DATA_DIR=/data HZC_WEB_DIR=/app/web HZC_HOST=0.0.0.0 PORT=8787 NODE_ENV=production
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*
USER hzc
VOLUME /data
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8787)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server/index.mjs"]
