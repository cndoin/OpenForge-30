# syntax=docker/dockerfile:1
FROM node:24-slim AS deps
WORKDIR /app
COPY package.json ./
# --ignore-scripts is deliberately NOT used: better-sqlite3 needs its install
# script to place the prebuilt .node binary.
RUN npm install --no-audit --no-fund

FROM node:24-slim AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm run build

FROM node:24-slim AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV DATA_DIR=/data
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/.next ./.next
COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/next.config.mjs ./next.config.mjs
COPY --from=builder /app/public ./public
RUN mkdir -p /data && useradd -m appuser && chown -R appuser:appuser /app /data
USER appuser
EXPOSE 3023
VOLUME ["/data"]
CMD ["npx", "next", "start", "-p", "3023", "-H", "0.0.0.0"]
