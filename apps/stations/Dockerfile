FROM node:22-slim AS builder
WORKDIR /app

# Workspace layout mirrors the repo so npm workspace symlinks resolve at runtime.
COPY package.json package-lock.json ./
COPY libs/sdk/package.json ./libs/sdk/
COPY libs/shared/package.json ./libs/shared/
COPY libs/assembly-lines/package.json ./libs/assembly-lines/
COPY apps/stations/package.json ./apps/stations/
RUN npm ci --ignore-scripts --workspace=@re-cinq/lore-sdk --workspace=@re-cinq/lore-shared --workspace=@re-cinq/lore-assembly-lines --workspace=@re-cinq/lore-stations

# The SDK first: lore-shared imports its station helpers (@re-cinq/lore-sdk/station).
COPY libs/sdk/tsconfig.json libs/sdk/tsconfig.build.json ./libs/sdk/
COPY libs/sdk/src ./libs/sdk/src
RUN npm run build --workspace=@re-cinq/lore-sdk

COPY libs/shared/tsconfig.json ./libs/shared/
COPY libs/shared/src ./libs/shared/src
RUN npm run build --workspace=@re-cinq/lore-shared

COPY libs/assembly-lines/tsconfig.json ./libs/assembly-lines/
COPY libs/assembly-lines/src ./libs/assembly-lines/src
RUN npm run build --workspace=@re-cinq/lore-assembly-lines

# The stations themselves live in this package, one folder each.
COPY apps/stations/tsconfig.json ./apps/stations/
COPY apps/stations/src/ ./apps/stations/src/
RUN npm run build --workspace=@re-cinq/lore-stations

FROM node:22-slim
WORKDIR /app

ARG GIT_SHA=dev
ENV LORE_BUILD_SHA=$GIT_SHA
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates git \
  && rm -rf /var/lib/apt/lists/*

COPY --from=builder /app/node_modules ./node_modules
COPY scripts/lore-review-*.mjs ./scripts/
COPY --from=builder /app/libs/sdk/dist ./libs/sdk/dist
COPY --from=builder /app/libs/sdk/package.json ./libs/sdk/
COPY --from=builder /app/libs/assembly-lines/dist ./libs/assembly-lines/dist
COPY --from=builder /app/libs/assembly-lines/package.json ./libs/assembly-lines/
# The whole lib, not just dist + package.json: npm nests some of shared's runtime
# deps under libs/shared/node_modules instead of hoisting them (web-tree-sitter
# since #1862), and a copy of the root node_modules alone boots into
# ERR_MODULE_NOT_FOUND. The floor/lore-api images copy /app/libs for the same reason.
COPY --from=builder /app/libs/shared ./libs/shared
# The whole package for the same reason: npm nests a dependency under
# apps/stations/node_modules when the root holds another version of it
# (e.g. @re-cinq/floor-station, #2638).
COPY --from=builder /app/apps/stations ./apps/stations

# node:22-slim ships the `node` user at uid 1000 (matches the pod securityContext).
USER 1000

EXPOSE 8080
CMD ["node", "/app/apps/stations/dist/index.js"]
