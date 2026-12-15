# syntax=docker/dockerfile:1
# The team board app (board/), deployed as its own Render service with its own
# Neon database. It shares the repo's lockfile but none of Pronto's code.
FROM node:24.21.0-bookworm-slim AS builder
ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
ENV NEXT_TELEMETRY_DISABLED=1
ENV NODE_OPTIONS=--max-old-space-size=1536
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
RUN pnpm install --frozen-lockfile
# Only the board app; no Pronto source, dotenv files or Git.
COPY board ./board
RUN pnpm exec next build board --webpack

FROM node:24.21.0-bookworm-slim AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV HOSTNAME=0.0.0.0
ENV PORT=10000
ENV NODE_OPTIONS=--max-old-space-size=200
RUN groupadd --system --gid 1001 nodejs \
 && useradd --system --uid 1001 --gid nodejs nextjs
# Standalone output mirrors the repo layout: the server lives in board/.
COPY --from=builder --chown=nextjs:nodejs /app/board/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/board/.next/static ./board/.next/static
# The copied root package.json says "type": "module", but Next writes the
# board's server.js and chunks as CommonJS. The nearest package.json wins.
RUN echo '{"type":"commonjs"}' > board/package.json
USER nextjs
EXPOSE 10000
CMD ["node", "board/server.js"]
