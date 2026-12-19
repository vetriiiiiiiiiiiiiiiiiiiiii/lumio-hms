# Lumio HMS API — production image. Build from the repository root:
#   docker build -f infrastructure/docker/api.Dockerfile -t lumio-hms-api .
# NOTE: not yet built in CI (no Docker on the Phase 1 dev machine). Verify in Phase 9.
FROM node:22-bookworm-slim AS build
WORKDIR /repo
RUN corepack enable
COPY . .
RUN pnpm install --frozen-lockfile \
 && pnpm turbo run build --filter=@lumio/api... \
 && pnpm deploy --filter=@lumio/api --prod /out \
 && cp -r prisma/migrations prisma/schema.prisma /out/

FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build /out /app
ENV NODE_ENV=production
USER node
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://127.0.0.1:4000/api/v1/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/main.js"]
