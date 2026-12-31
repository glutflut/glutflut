# Elements server + web app in one image (basemap and videos come from the
# host, see docs/deploy.md).
# Build from the repo root:  podman build -f deploy/Dockerfile -t elements .
# For ARM (aarch64) hosts, on an x86 machine without emulation:
#   podman build --platform linux/arm64 -f deploy/Dockerfile -t elements:arm64 .
# The build stages run on the build machine (the server is cross-compiled for
# arm64); the runtime stage runs no commands, its CA certificates and user
# come from the builder.

# Set by BuildKit and podman; Docker's legacy builder (no buildx) needs
# --build-arg BUILDPLATFORM=linux/amd64 (deploy/ship.sh passes it).
ARG BUILDPLATFORM

# ---- server ----
FROM --platform=$BUILDPLATFORM docker.io/library/rust:1-slim AS server
ARG TARGETARCH
RUN apt-get update && apt-get install -y --no-install-recommends perl make pkg-config ca-certificates \
      $([ "$TARGETARCH" = arm64 ] && echo gcc-aarch64-linux-gnu libc6-dev-arm64-cross) \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --system --no-create-home elements
ENV CARGO_TARGET_AARCH64_UNKNOWN_LINUX_GNU_LINKER=aarch64-linux-gnu-gcc \
    CC_aarch64_unknown_linux_gnu=aarch64-linux-gnu-gcc \
    AR_aarch64_unknown_linux_gnu=aarch64-linux-gnu-ar
WORKDIR /app
# Builds the server for the target into /elements-server.
RUN printf '%s\n' '#!/bin/sh -e' \
      'if [ "$TARGETARCH" = arm64 ]; then' \
      '  t=aarch64-unknown-linux-gnu; rustup target add $t' \
      '  cargo build --release --target $t -p elements-server --bin elements-server' \
      '  cp target/$t/release/elements-server /elements-server' \
      'else' \
      '  cargo build --release -p elements-server --bin elements-server' \
      '  cp target/release/elements-server /elements-server' \
      'fi' > /usr/local/bin/build-server && chmod +x /usr/local/bin/build-server
# The dependencies in a layer of their own, with empty crates in our place: only
# a changed manifest or lock file builds them again, not every change to our code.
COPY Cargo.toml Cargo.lock ./
COPY crates/server/Cargo.toml crates/server/
COPY crates/shared/Cargo.toml crates/shared/
RUN mkdir crates/server/src crates/shared/src && touch crates/shared/src/lib.rs \
    && echo 'fn main() {}' > crates/server/src/main.rs \
    && TARGETARCH=$TARGETARCH build-server
COPY crates ./crates
# Newer than the empty ones, whatever the files' own dates (cargo goes by them).
RUN touch crates/server/src/main.rs crates/shared/src/lib.rs && TARGETARCH=$TARGETARCH build-server

# ---- web (plain files) ----
FROM --platform=$BUILDPLATFORM docker.io/library/node:22-slim AS web
WORKDIR /web
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY web ./
# Shown in the web app, e.g. --build-arg ELEMENTS_VERSION="$(git describe --always) $(date -u +%F)".
ARG ELEMENTS_VERSION=dev
ENV ELEMENTS_VERSION=$ELEMENTS_VERSION
RUN npm run build

# ---- runtime (no RUN, so no emulation for another architecture) ----
FROM docker.io/library/debian:trixie-slim
COPY --from=server /etc/ssl/certs /etc/ssl/certs
COPY --from=server /usr/share/ca-certificates /usr/share/ca-certificates
COPY --from=server /etc/passwd /etc/group /etc/
COPY --from=server /elements-server /usr/local/bin/elements-server
COPY --from=web /web/dist /srv/web
# Game rules (docs/configuration.md), plus an instance's own sets from
# rules.local/ if there (not in git); single values with ELEMENTS_RULES_OVERRIDE.
COPY rules rules.loca[l] /srv/rules/
USER elements
ARG ELEMENTS_VERSION=dev
ENV ELEMENTS_VERSION=$ELEMENTS_VERSION \
    ELEMENTS_WEB_BIND=0.0.0.0:5080 \
    ELEMENTS_WEB_DIR=/srv/web \
    ELEMENTS_STATIC_DIR=/srv/static \
    ELEMENTS_RULES=/srv/rules/default.toml
EXPOSE 5080
ENTRYPOINT ["elements-server"]
