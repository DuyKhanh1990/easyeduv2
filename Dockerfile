# -------- Stage 1: Build --------
FROM node:20-alpine AS builder

WORKDIR /app

# Install build deps (needed for native modules like bufferutil during npm ci)
RUN apk add --no-cache python3 make g++

# Install all dependencies (including devDependencies for build)
COPY package*.json ./
# Same fix as runner stage: strip Replit-internal resolved URLs before npm ci.
# Replit has emitted both .local and .internal hosts in package-lock.json.
RUN sed -i -E 's#http://package-firewall\.replit\.(local|internal)/npm/#https://registry.npmjs.org/#g' package-lock.json && \
    npm ci --registry=https://registry.npmjs.org

# Copy source code
COPY . .

# Embed the image version in the frontend bundle.
ARG APP_VERSION=dev
ARG APP_DISPLAY_VERSION=dev
ENV VITE_APP_VERSION=$APP_VERSION
ENV VITE_DISPLAY_VERSION=$APP_DISPLAY_VERSION

# Build: Vite (frontend) + esbuild (backend → dist/index.cjs)
RUN npm run build


# -------- Stage 2: Production --------
FROM node:20-alpine AS runner

WORKDIR /app

ARG APP_VERSION=dev
ENV NODE_ENV=production
ENV PORT=5000
ENV APP_VERSION=$APP_VERSION

# Install only production + skip optional native modules (bufferutil, etc.).
# The backup/restore service invokes PostgreSQL clients; My Space uses ffmpeg
# only for background conversion of MKV attachments to iOS-compatible MP4.
COPY package*.json ./
# Replit's internal npm proxy rewrites resolved URLs in package-lock.json to
# package-firewall.replit.local or package-firewall.replit.internal — addresses
# that only exist inside Replit. Strip both forms so Harbor can run npm ci.
# Install JS dependencies before the larger OS packages to lower npm ci's disk peak.
RUN sed -i -E 's#http://package-firewall\.replit\.(local|internal)/npm/#https://registry.npmjs.org/#g' package-lock.json && \
    npm ci --omit=dev --omit=optional --registry=https://registry.npmjs.org && \
    npm cache clean --force && \
    apk add --no-cache postgresql16-client ffmpeg

# Copy built output from builder
COPY --from=builder /app/dist ./dist

# Copy migrations (used by startup migration logic)
COPY --from=builder /app/migrations ./migrations
COPY --from=builder /app/scripts ./scripts
COPY --from=builder /app/drizzle.config.ts ./drizzle.config.ts
COPY --from=builder /app/shared ./shared
COPY --from=builder /app/server/services/crypto.service.ts ./server/services/crypto.service.ts
COPY --from=builder /app/gateway/src/schema.ts ./gateway/src/schema.ts
COPY --from=builder /app/tsconfig.json ./tsconfig.json

# Run as non-root for security (k8s best practice)
RUN addgroup -S nodejs && adduser -S nodejs -G nodejs
USER nodejs

# Expose port
EXPOSE 5000

# Healthcheck for Kubernetes liveness/readiness probe
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD wget --no-verbose --tries=1 --spider http://localhost:5000/ || exit 1

# Start app
CMD ["node", "dist/index.cjs"]
