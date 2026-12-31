# Ryot – fully self-contained local build Dockerfile
# Builds everything from source: sandbox (Rust), server/client (Bun+Turbo),
# compiler workers, and the final runtime image.
# No external staged artifacts, CI toolchain images, or telemetry.
#
# Usage: docker build -t ryot-local -f Dockerfile .

# ================================================================
# Stage 1: Builder – builds all artefacts using Bun, Turbo and Rust
# Uses rust:1.100.1-bookworm to get the correct rustc version
# required by the sandbox crate (Cargo.lock pins rustc >= 1.88).
# ================================================================
FROM rust:1.100.1-bookworm AS builder
WORKDIR /app

# Install Bun and system dependencies needed by Bun workspaces
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    python3 \
    build-essential \
    pkg-config \
    libssl-dev \
    && rm -rf /var/lib/apt/lists/*

# Install Bun (same version as CI)
RUN curl -fsSL https://bun.sh/install | bash -s "bun-v1.5.0" && \
    ln -sf /root/.bun/bin/bun /usr/local/bin/bun && \
    ln -sf /root/.bun/bin/bunx /usr/local/bin/bunx

# Copy the full source tree
COPY . .

# Install workspace dependencies
RUN bun install --frozen-lockfile

# Install platform-specific native bindings for the runtime
RUN bun add --save-dev @rolldown/binding-linux-arm64-gnu @rolldown/binding-linux-x64-gnu

# Build all workspace packages in dependency order (includes plugins, compiler, sandbox)
RUN bun turbo run build

# Build the server (production AOT) and the kernel client
RUN bun turbo run '@ryot-io/server#build' '@ryot-io/kernel-client#build'

# Re-install to ensure all transitive deps are resolved after build scripts may add packages
RUN bun install --frozen-lockfile

# Assemble the server runtime directory (home/dist, home/plugins, etc.)
RUN bun run --cwd apps/server assemble

# Stage build artefacts for the runtime image
RUN mkdir -p /tmp/stage/home/src && \
    cp -R apps/server/dist /tmp/stage/home/dist && \
    cp -R apps/server/plugins /tmp/stage/home/plugins && \
    cp apps/server/release-notes.json /tmp/stage/home/release-notes.json && \
    cp -R kernel/backend/src/drizzle /tmp/stage/home/src/drizzle && \
    cp -R kernel/client/dist /tmp/stage/home/client && \
    bun kernel/client/tooling/compress-assets.ts /tmp/stage/home/client/assets

# Build the compiler workers
RUN bash apps/compiler/stage.sh /tmp/stage

# Stage the sandbox binaries that the sandbox build produced
RUN mkdir -p /tmp/stage/sandbox && \
    cp -R kernel/sandbox/dist /tmp/stage/sandbox/dist && \
    cp kernel/sandbox/native/provision.sh /tmp/stage/sandbox/ && \
    mkdir -p /tmp/stage/compiler

# ================================================================
# Stage 2: Runtime image
# ================================================================
FROM oven/bun:1.5.0-debian AS runtime
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /home/ryot

# Telemetry disabled (empty strings per upstream)
ENV UMAMI_HOST_URL=""
ENV UMAMI_WEBSITE_ID=""

ENV NODE_ENV=production
ENV NODE_PATH=/home/ryot/node_modules

# Create required directories with correct ownership
RUN mkdir -p /home/ryot/logs /home/ryot/plugins /home/ryot/storage /home/ryot/tmp /home/ryot/work && \
    groupadd -g 1001 ryot-backend 2>/dev/null || true && \
    useradd -u 1001 -g 1001 -M -s /bin/bash ryot-backend 2>/dev/null || true && \
    chown -R ryot-backend:ryot-backend /home/ryot

# Provision the sandbox launcher, sidecar and snapshots (must run as root).
# provision.sh installs the launcher at /usr/local/libexec/ryot-sandbox-launcher
# (setuid) and the sidecar at /home/ryot/sandboxd, creates /run/ryot-sandboxd,
# and ensures ryot-backend (1001) / ryot-sandboxd (1002) users exist.
COPY --from=builder /tmp/stage/sandbox /tmp/ryot-sandboxd
RUN bash /tmp/ryot-sandboxd/provision.sh \
    /tmp/ryot-sandboxd/dist/ryot-sandbox-launcher \
    /tmp/ryot-sandboxd/dist/ryot-sandboxd \
    /tmp/ryot-sandboxd/dist/snapshots \
    && rm -rf /tmp/ryot-sandboxd \
    && chown -R ryot-backend:ryot-backend /home/ryot/logs /home/ryot/plugins /home/ryot/storage /home/ryot/tmp /home/ryot/work

USER 1001:1001

# Copy built artefacts from the builder
COPY --from=builder --chown=ryot-backend:ryot-backend /tmp/stage/home/dist        ./dist
COPY --from=builder --chown=ryot-backend:ryot-backend /tmp/stage/home/plugins      ./plugins
COPY --from=builder --chown=ryot-backend:ryot-backend /tmp/stage/home/release-notes.json ./
COPY --from=builder --chown=ryot-backend:ryot-backend /tmp/stage/home/src/drizzle   ./src/drizzle
COPY --from=builder --chown=ryot-backend:ryot-backend /tmp/stage/home/client        ./client
COPY --from=builder --chown=ryot-backend:ryot-backend /tmp/stage/compiler           ./compiler
COPY --from=builder --chown=ryot-backend:ryot-backend /app/node_modules          ./node_modules

CMD ["bun", "dist/main.js"]

# ================================================================
# Stage 3: Production image (adds compiler layer)
# ================================================================
FROM runtime AS production
USER 1001:1001
