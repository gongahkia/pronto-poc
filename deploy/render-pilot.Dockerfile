# Private sleeping pilot only. The public demo continues to use render-web.Dockerfile.
FROM node:24.21.0-bookworm-slim AS deps
ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
RUN pnpm install --frozen-lockfile
FROM deps AS builder
COPY src ./src
COPY evals ./evals
COPY public ./public
COPY next.config.ts tsconfig.json postcss.config.mjs ./
RUN pnpm exec next build --webpack
FROM deps AS prod-deps
RUN pnpm prune --prod
FROM node:24.21.0-bookworm-slim AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV HOSTNAME=0.0.0.0
ENV PORT=10000
ENV PRONTO_DB_POOL_MAX=2
RUN apt-get update && apt-get install -y --no-install-recommends \
    tesseract-ocr tesseract-ocr-eng tesseract-ocr-chi-sim tesseract-ocr-tam \
    poppler-utils imagemagick libheif1 antiword fonts-dejavu-core \
 && rm -rf /var/lib/apt/lists/*
RUN groupadd --system --gid 1001 nodejs && useradd --system --uid 1001 --gid nodejs nextjs
COPY --from=prod-deps --chown=nextjs:nodejs /app/node_modules ./node_modules
COPY --chown=nextjs:nodejs package.json tsconfig.json ./
COPY --chown=nextjs:nodejs scripts ./scripts
COPY --chown=nextjs:nodejs src ./src
COPY --chown=nextjs:nodejs config ./config
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./web
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./web/.next/static
COPY --from=builder --chown=nextjs:nodejs /app/public ./web/public
USER nextjs
EXPOSE 10000
CMD ["node", "--max-old-space-size=48", "--conditions=react-server", "--import", "tsx", "scripts/pilot-web-runtime.ts"]
