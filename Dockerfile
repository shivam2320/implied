# syntax=docker/dockerfile:1

FROM node:24-alpine AS base
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
RUN apk add --no-cache openssl
RUN corepack enable
WORKDIR /app

FROM base AS prod-deps
COPY package.json pnpm-lock.yaml* ./
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --prod --frozen-lockfile --ignore-scripts
COPY prisma ./prisma
RUN pnpm prisma generate

FROM base AS dashboard-prod-deps
COPY dashboard/package.json dashboard/pnpm-lock.yaml ./dashboard/
RUN --mount=type=cache,id=pnpm-dashboard,target=/pnpm/store pnpm --dir dashboard install --prod --frozen-lockfile --ignore-scripts

FROM base AS build
COPY package.json pnpm-lock.yaml* ./
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile --ignore-scripts
COPY dashboard/package.json dashboard/pnpm-lock.yaml ./dashboard/
RUN --mount=type=cache,id=pnpm-dashboard,target=/pnpm/store pnpm --dir dashboard install --frozen-lockfile --ignore-scripts
COPY prisma ./prisma
RUN pnpm prisma generate
COPY . .
RUN pnpm build
RUN --mount=type=secret,id=NEXT_PUBLIC_API_KEY \
    if [ -f /run/secrets/NEXT_PUBLIC_API_KEY ]; then \
      export NEXT_PUBLIC_API_KEY="$(cat /run/secrets/NEXT_PUBLIC_API_KEY)"; \
    fi; \
    pnpm --dir dashboard build

FROM base AS runtime
ENV NODE_ENV=production
COPY --from=prod-deps --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY --chown=node:node package.json ./
COPY --chown=node:node prisma ./prisma
COPY --from=dashboard-prod-deps --chown=node:node /app/dashboard/node_modules ./dashboard/node_modules
COPY --from=build --chown=node:node /app/dashboard/.next ./dashboard/.next
COPY --from=build --chown=node:node /app/dashboard/package.json ./dashboard/package.json
COPY --from=build --chown=node:node /app/dashboard/next.config.mjs ./dashboard/next.config.mjs
USER node
EXPOSE 3000 4000
CMD ["node", "dist/src/server.js"]
