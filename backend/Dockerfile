# Build context is the monorepo root so `npm ci` uses the single root lockfile.
FROM node:24-alpine AS builder
WORKDIR /app

COPY package.json package-lock.json ./
COPY backend/package.json ./backend/
COPY frontend/package.json ./frontend/
RUN npm ci --workspace=backend --include-workspace-root=false --no-audit --no-fund

COPY backend/prisma ./backend/prisma/
COPY backend/tsconfig.json backend/tsconfig.build.json ./backend/
COPY backend/src ./backend/src/
RUN npx --workspace=backend prisma generate && npm --workspace=backend run build

FROM node:24-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production

# Make the empty workdir owned by non-root `node`, then install production deps
# and the pinned Prisma CLI directly from the root lockfile without a `chown -R` layer.
RUN chown node:node /app
COPY --chown=node:node package.json package-lock.json ./
COPY --chown=node:node backend/package.json ./backend/
COPY --chown=node:node backend/prisma ./backend/prisma/
COPY --chown=node:node frontend/package.json ./frontend/

USER node
RUN npm ci --workspace=backend --omit=dev --include-workspace-root=false --no-audit --no-fund \
  && npm install --no-save --no-audit --no-fund prisma@6.16.2 \
  && ./node_modules/.bin/prisma generate --schema=backend/prisma/schema.prisma \
  && npm cache clean --force \
  && rm -rf /home/node/.npm

COPY --from=builder --chown=node:node /app/backend/dist ./backend/dist

WORKDIR /app/backend
EXPOSE 4000
CMD ["sh", "-c", "/app/node_modules/.bin/prisma migrate deploy --schema=./prisma/schema.prisma && node dist/server.js"]
