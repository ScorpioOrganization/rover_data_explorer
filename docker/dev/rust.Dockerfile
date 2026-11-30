# Dev image for backend work: Rust toolchain, lint tools, shell tools and the prebuilt libduckdb.
# Built by `./dev` on first use (service "rust" in docker/compose.dev.yml). Every pinned version is
# recorded in docker/VERSIONS.md; change both together.

# Rust stable 1.100.0 (edition 2024 needs >= 1.85, the duckdb crate needs >= 1.88). The digest is
# the multi arch index, so amd64 and arm64 resolve from the same pin.
FROM rust:1.100.0-bookworm@sha256:75d26c23c24cc6ea1cdabf0714a6bff8fd7bf3248716043fd7ae86dac7f41b94

# Tools used by ./dev check and the fixture scripts: git, jq, zstd, xz, shellcheck, GNU time (the
# size measurement in M3), curl and unzip, pkg-config, python3 (plan checker).
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      git jq zstd xz-utils shellcheck time curl unzip pkg-config python3 \
 && rm -rf /var/lib/apt/lists/*

# rustfmt and clippy for ./dev check.
RUN rustup component add rustfmt clippy

# cargo-watch for the dev loop (compiled from source, so the version is pinned with --locked).
ARG CARGO_WATCH_VERSION=8.5.3
RUN cargo install --locked --version "${CARGO_WATCH_VERSION}" cargo-watch \
 && rm -rf /usr/local/cargo/registry /usr/local/cargo/git

# Official prebuilt libduckdb of DuckDB v2.0.1 (crate duckdb 1.20001.0 uses this version), chosen by
# TARGETARCH (set by buildx: amd64 or arm64). DuckDB is never compiled here. The release ships
# duckdb-shared-libs-linux-<arch>.tar.gz (libduckdb.so plus headers); sha256 below is checked.
ARG TARGETARCH
ARG DUCKDB_VERSION=2.0.1
ARG DUCKDB_SHA256_AMD64=e25502612fed533a243b61f23a2a574daad030e7e88906222a5f0ab30d06769e
ARG DUCKDB_SHA256_ARM64=811e8b4d0226f5e531f583aadc798070ffb33b350e3823be563a2ebeb2c68593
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

# actionlint, the linter of GitHub Actions workflows, run by ./dev check when .github/workflows
# exists. It is a static Go binary from the official release (actionlint_<version>_linux_<arch>.tar.gz);
# the sha256 of the archive is checked. It finds shellcheck (installed above) on PATH and so also
# lints every `run:` block of a workflow.
ARG ACTIONLINT_VERSION=1.7.12
ARG ACTIONLINT_SHA256_AMD64=8aca8db96f1b94770f1b0d72b6dddcb1ebb8123cb3712530b08cc387b349a3d8
ARG ACTIONLINT_SHA256_ARM64=325e971b6ba9bfa504672e29be93c24981eeb1c07576d730e9f7c8805afff0c6
RUN set -eu; \
    case "${TARGETARCH}" in \
      amd64) sha="${ACTIONLINT_SHA256_AMD64}" ;; \
      arm64) sha="${ACTIONLINT_SHA256_ARM64}" ;; \
      *) echo "unsupported TARGETARCH: ${TARGETARCH}" >&2; exit 1 ;; \
    esac; \
    asset="actionlint_${ACTIONLINT_VERSION}_linux_${TARGETARCH}.tar.gz"; \
    curl -fsSL -o "/tmp/${asset}" \
      "https://github.com/rhysd/actionlint/releases/download/v${ACTIONLINT_VERSION}/${asset}"; \
    echo "${sha}  /tmp/${asset}" | sha256sum -c -; \
    tar -xzf "/tmp/${asset}" -C /usr/local/bin actionlint; \
    rm -f "/tmp/${asset}"; \
    actionlint -version

# libduckdb-sys links against these (dynamic linking, no compilation of DuckDB).
ENV DUCKDB_LIB_DIR=/opt/duckdb/lib \
    DUCKDB_INCLUDE_DIR=/opt/duckdb/include \
    LD_LIBRARY_PATH=/opt/duckdb/lib

# Mount points of the named volumes and of HOME. Mode 0777 so a new named volume is writable by
# whatever uid ./dev runs the container as (docker copies the mode into an empty new volume).
RUN mkdir -p /cargo-target /cargo-home/registry /tmp/home \
 && chmod 0777 /cargo-target /cargo-home /cargo-home/registry /tmp/home

WORKDIR /work
