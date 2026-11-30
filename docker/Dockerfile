# Release image of Rover Data Explorer: the server, the CLI and the built web UI. Build from the
# repository root (./run.sh does it): docker build -f docker/Dockerfile -t rde:local .
# For another CPU: docker buildx build --platform linux/arm64 -f docker/Dockerfile ... (the Rust
# stage cross compiles on the build machine, but the runtime stage runs apt-get and ldconfig for
# the target CPU, so building for a foreign CPU needs QEMU/binfmt on the host). Every pinned
# version is recorded in docker/VERSIONS.md ("Release image" and "Dev images"); change both
# together. The build needs the network; the image needs none at runtime.

# ---- web: the built frontend (static files, the same for every CPU) ----
# Node 26.13.1, same pin as docker/dev/node.Dockerfile (multi arch index digest).
FROM --platform=$BUILDPLATFORM node:26.13.1-bookworm-slim@sha256:0042e17d232a87a2cd485be1da7900fca4d10a4ad11b29e9285da1d2e54798c9 AS web

# pnpm, pinned. Node 25 and later ship no corepack, so it comes from the npm registry.
ARG PNPM_VERSION=12.23.0
RUN npm install -g "pnpm@${PNPM_VERSION}" && npm cache clean --force

WORKDIR /src/frontend
# Dependencies first, so source changes do not reinstall them.
COPY frontend/package.json frontend/pnpm-lock.yaml ./
RUN --mount=type=cache,target=/pnpm-store \
    pnpm_config_store_dir=/pnpm-store pnpm install --frozen-lockfile
COPY frontend/ ./
RUN pnpm build

# ---- build: rde-server, rde and libduckdb for TARGETARCH ----
# Rust 1.100.0, same pin as docker/dev/rust.Dockerfile. Runs on the build machine; for another
# TARGETARCH it cross compiles with the GNU cross toolchain.
FROM --platform=$BUILDPLATFORM rust:1.100.0-bookworm@sha256:75d26c23c24cc6ea1cdabf0714a6bff8fd7bf3248716043fd7ae86dac7f41b94 AS build

ARG BUILDARCH
ARG TARGETARCH
# Official prebuilt libduckdb of DuckDB v2.0.1 (crate duckdb 1.20001.0 uses this version). DuckDB
# is never compiled. The release ships duckdb-shared-libs-linux-<arch>.tar.gz; sha256 is checked.
ARG DUCKDB_VERSION=2.0.1
ARG DUCKDB_SHA256_AMD64=e25502612fed533a243b61f23a2a574daad030e7e88906222a5f0ab30d06769e
ARG DUCKDB_SHA256_ARM64=811e8b4d0226f5e531f583aadc798070ffb33b350e3823be563a2ebeb2c68593

# Cross toolchain, only when the target CPU differs from the build machine's.
RUN set -eu; \
    if [ "${TARGETARCH}" != "${BUILDARCH}" ]; then \
      case "${TARGETARCH}" in \
        arm64) pkg=aarch64-linux-gnu ;; \
        amd64) pkg=x86-64-linux-gnu ;; \
        *) echo "unsupported TARGETARCH: ${TARGETARCH}" >&2; exit 1 ;; \
      esac; \
      apt-get update; \
      apt-get install -y --no-install-recommends "gcc-${pkg}" "g++-${pkg}"; \
      rm -rf /var/lib/apt/lists/*; \
    fi

# libduckdb for the target CPU (the .so to link against and to ship).
RUN set -eu; \
    case "${TARGETARCH}" in \
      amd64) sha="${DUCKDB_SHA256_AMD64}" ;; \
      arm64) sha="${DUCKDB_SHA256_ARM64}" ;; \
      *) echo "unsupported TARGETARCH: ${TARGETARCH}" >&2; exit 1 ;; \
    esac; \
    asset="duckdb-shared-libs-linux-${TARGETARCH}.tar.gz"; \
    curl -fsSL -o "/tmp/${asset}" \
      "https://github.com/duckdb/duckdb/releases/download/v${DUCKDB_VERSION}/${asset}"; \
    echo "${sha}  /tmp/${asset}" | sha256sum -c -; \
    mkdir -p /opt/duckdb/lib /opt/duckdb/include /tmp/duckdb; \
    tar -xzf "/tmp/${asset}" -C /tmp/duckdb; \
    mv /tmp/duckdb/libduckdb.so /opt/duckdb/lib/; \
    mv /tmp/duckdb/*.h /opt/duckdb/include/; \
    rm -rf /tmp/duckdb "/tmp/${asset}"

# libduckdb-sys links against these (dynamic linking).
ENV DUCKDB_LIB_DIR=/opt/duckdb/lib \
    DUCKDB_INCLUDE_DIR=/opt/duckdb/include \
    LD_LIBRARY_PATH=/opt/duckdb/lib

WORKDIR /src/backend
COPY backend/ ./
# Release build for the target triple. For a foreign CPU the Rust target is added and cargo and
# cc-rs get the cross compiler and linker. The binaries are copied to /out because the cache
# mounted target dir is not part of the image. --locked: Cargo.lock decides the dependency versions.
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/usr/local/cargo/git \
    --mount=type=cache,target=/cargo-target,id=rde-release-target-${TARGETARCH} \
    set -eu; \
    case "${TARGETARCH}" in \
      amd64) triple=x86_64-unknown-linux-gnu; gnu=x86_64-linux-gnu ;; \
      arm64) triple=aarch64-unknown-linux-gnu; gnu=aarch64-linux-gnu ;; \
    esac; \
    upper="$(echo "${triple}" | tr 'a-z-' 'A-Z_')"; \
    lower="$(echo "${triple}" | tr '-' '_')"; \
    if [ "${TARGETARCH}" != "${BUILDARCH}" ]; then \
      rustup target add "${triple}"; \
      export "CC_${lower}=${gnu}-gcc" "CXX_${lower}=${gnu}-g++" \
             "CARGO_TARGET_${upper}_LINKER=${gnu}-gcc"; \
    fi; \
    export CARGO_TARGET_DIR=/cargo-target; \
    cargo build --release --locked --target "${triple}" -p rde-server -p rde-cli; \
    mkdir -p /out; \
    cp "/cargo-target/${triple}/release/rde-server" "/cargo-target/${triple}/release/rde" /out/; \
    cp /opt/duckdb/lib/libduckdb.so /out/

# ---- runtime: Debian 12.15 slim, the same glibc as the Rust image ----
FROM debian:12.15-slim@sha256:e67eeead736ff7bbe258ef088bff683635c561b1fcfefad0806c1df4ab49ce0e AS runtime

# libstdc++6 is needed by libduckdb; ca-certificates is there for tools that call https.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates libstdc++6 \
 && rm -rf /var/lib/apt/lists/*

# Mount points and a place to write for any uid: /data (read only mount, empty here), /cache
# (world writable with the sticky bit, so the default user and the compose uid can both write; the
# compose file mounts the host cache folder over it). The server and DuckDB write temporary files
# to the working directory and look at HOME, and the root directory is not writable for them.
RUN mkdir -p /data /cache && chmod 1777 /cache

COPY --from=build /out/rde-server /out/rde /usr/local/bin/
COPY --from=build /out/libduckdb.so /usr/local/lib/libduckdb.so
RUN ldconfig

COPY --from=web /src/frontend/dist /usr/share/rde/web
COPY schemas/ /usr/share/rde/schemas/
COPY templates/ /usr/share/rde/templates/
# The synthetic sample session of the tutorial (fixtures/sample/README.md is not copied).
COPY fixtures/sample/*.tar.xz /usr/share/rde/sample/
COPY docker/rde.toml /etc/rde/rde.toml

# The commit the image was built from; ./run.sh compares it with HEAD to decide on a rebuild.
ARG GIT_REV=unknown
LABEL rde.git_rev="${GIT_REV}"

# Settings of the server inside the container (docs/configuration.md). The compose file sets the
# same values and RDE_PROFILE.
ENV RDE_DATA_DIR=/data \
    RDE_CACHE_DIR=/cache \
    RDE_BIND=0.0.0.0:8080 \
    RDE_CONFIG=/etc/rde/rde.toml \
    RDE_STATIC_DIR=/usr/share/rde/web

# HOME and WORKDIR are /tmp (world writable), because an arbitrary uid has no home directory.
ENV HOME=/tmp
WORKDIR /tmp

# The compose file runs the container as the calling user (RDE_UID:RDE_GID); this is the default
# for plain `docker run`. Plain `docker run` without a mount keeps the cache inside the container
# (lost with it); mount a folder at /cache or use --tmpfs /cache to choose.
USER 65534:65534

EXPOSE 8080

# bash and grep are in the image, curl is not: ask /api/v1/health over /dev/tcp.
HEALTHCHECK --interval=10s --timeout=3s --start-period=5s --retries=3 \
  CMD ["bash", "-c", "exec 3<>/dev/tcp/127.0.0.1/8080 && printf 'GET /api/v1/health HTTP/1.0\\r\\n\\r\\n' >&3 && grep -q '\"status\":\"ok\"' <&3"]

CMD ["rde-server"]
