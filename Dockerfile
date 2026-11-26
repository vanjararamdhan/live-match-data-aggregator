# syntax=docker/dockerfile:1

# --- deps: production dependencies only --------------------------------------
FROM node:24-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts

# --- build: compile TypeScript with dev dependencies -------------------------
FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
COPY mocks ./mocks
RUN npm run build

# --- runtime: slim image, non-root, no build tools ---------------------------
FROM node:24-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app

# wget is used by the compose health checks.
RUN apk add --no-cache wget

COPY --from=deps  --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY --chown=node:node package.json ./

USER node
EXPOSE 3000
# Forwards signals so the app's own graceful shutdown runs.
ENTRYPOINT ["node", "--enable-source-maps"]
CMD ["dist/src/main.js"]
