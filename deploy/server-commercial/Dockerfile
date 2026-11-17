# syntax=docker/dockerfile:1
# Enterprise Commercial Closed Server Edition (@hzc/server-commercial)
# Build from repository root:
#   docker build -f deploy/server-commercial/Dockerfile -t haizhu-infinity-canvas-commercial:latest .
FROM --platform=$BUILDPLATFORM node:22-slim AS build
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH
RUN corepack enable
WORKDIR /app
COPY . .
ENV ELECTRON_SKIP_BINARY_DOWNLOAD=1
RUN pnpm install --frozen-lockfile --filter @hzc/core --filter @hzc/server --filter @hzc/server-commercial --filter @hzc/web \
 && pnpm --filter @hzc/core build \
 && pnpm --filter @hzc/web build \
 && pnpm --filter @hzc/server-commercial build

FROM node:22-slim
LABEL org.opencontainers.image.title="Haizhu Infinity Canvas (Commercial Enterprise Server)" \
      org.opencontainers.image.description="Closed multi-tenant AI creative studio with platform-managed APIs, credit billing & /admin console" \
      org.opencontainers.image.source="https://github.com/HaizhuAI/HaizhuInfinityCanvas"
WORKDIR /app
RUN useradd -m -u 10001 hzc && mkdir -p /data && chown hzc /data
COPY --from=build /app/apps/server-commercial/dist ./server
COPY --from=build /app/apps/web/dist ./web
COPY --from=build /app/THIRD_PARTY_NOTICES.md ./THIRD_PARTY_NOTICES.md
ENV HZC_DATA_DIR=/data HZC_WEB_DIR=/app/web HZC_HOST=0.0.0.0 PORT=8787 HZC_ACCOUNTS=1 NODE_ENV=production
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*
USER hzc
VOLUME /data
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8787)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server/index.mjs"]
