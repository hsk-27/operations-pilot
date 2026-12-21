FROM node:24-alpine AS builder
WORKDIR /app

COPY package*.json ./
COPY prisma ./prisma/
RUN npm install

COPY tsconfig.json tsconfig.build.json ./
COPY src ./src/
RUN npx prisma generate && npm run build

FROM node:24-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production

COPY package*.json ./
COPY prisma ./prisma/
RUN npm install --omit=dev && npm install --no-save prisma@6.16.2 && npx prisma generate

COPY --from=builder --chown=node:node /app/dist ./dist
RUN chown -R node:node /app

USER node
EXPOSE 4000
# Run pending Prisma migrations using the pinned local CLI before booting.
CMD ["sh", "-c", "./node_modules/.bin/prisma migrate deploy && node dist/server.js"]
