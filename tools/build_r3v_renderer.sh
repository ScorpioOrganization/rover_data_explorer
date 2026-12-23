#!/usr/bin/env bash
# Builds r3v-renderer's JS bindings (Rust to WebAssembly) for the 3D scene view and puts them into
# frontend/public/r3v/, which is committed: ./run.sh never compiles them.
#
# Usage: tools/build_r3v_renderer.sh --ref <commit> [--verify]
#        tools/build_r3v_renderer.sh <path to a r3v-renderer checkout> [--verify]
#        tools/build_r3v_renderer.sh --verify
#
#   --ref <commit>  clone github.com/igorosky/r3v-renderer at this commit inside the build container
#   <path>          build this checkout; it is mounted read only and never changed
#   --verify        recompute the hashes of the committed files and compare them with VERSION
#                   (no Docker); exit 1 on a mismatch. After a source it runs after the build.
#
# A build runs in Docker with the pinned toolchain below (docker/VERSIONS.md) and needs the
# network. The cargo registry and the target directory live in the throwaway container, so a build
# leaves no cache behind.
#
# The output is wasm-pack's `web` build: r3v_renderer.js is an ES module with `init` as its default
# export. VERSION records the r3v-renderer commit, the toolchain and the sha256 of the files.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
OUT_DIR="$ROOT/frontend/public/r3v"
FILES=(r3v_renderer.js r3v_renderer_bg.wasm)

REPOSITORY=https://github.com/igorosky/r3v-renderer
# Multi arch index digest of rust:1.98.1-slim.
RUST_IMAGE=rust:1.98.1-slim@sha256:4cd829461bd5c4d511c32e269da9cb8929223b666519d8004e35fc8d1d771ab7
WASM_PACK_VERSION=0.15.0
# sha256 of wasm-pack-v<version>-<arch>-unknown-linux-musl.tar.gz of the GitHub release.
WASM_PACK_SHA256_X86_64=c09f971ecaed9a2efc80fdcea7a00ef6b53c7fadc8c57d1f61b53a6aa66b668a
WASM_PACK_SHA256_AARCH64=e17ef0806381c3a0acb9c9ddad643a49facaa5a2ecf657a421d4d8f3357a24b7

usage() {
    echo "usage: $0 [--ref <commit> | <path to a r3v-renderer checkout>] [--verify]" >&2
    exit 2
}

ref=""
path=""
verify=0
while [ $# -gt 0 ]; do
    case "$1" in
        --ref) [ $# -ge 2 ] || usage; ref="$2"; shift 2 ;;
        --verify) verify=1; shift ;;
        -*) usage ;;
        *) [ -z "$path" ] || usage; path="$1"; shift ;;
    esac
done
if [ -n "$ref" ] && [ -n "$path" ]; then usage; fi
if [ -z "$ref$path" ] && [ "$verify" -eq 0 ]; then usage; fi

verify_files() {
    local file want got status=0
    for file in "${FILES[@]}"; do
        want="$(awk -v f="$file" '$2 == f { print $1 }' "$OUT_DIR/VERSION")"
        got="$(sha256sum "$OUT_DIR/$file" 2>/dev/null | cut -d' ' -f1)" || got=""
        if [ -z "$want" ] || [ "$got" != "$want" ]; then
            echo "$file: sha256 mismatch" >&2
            status=1
        fi
    done
    if [ "$status" -eq 0 ]; then echo "ok: ${#FILES[@]} files match VERSION"; fi
    return "$status"
}

build() {
    local commit="" source_args=()
    if [ -n "$path" ]; then
        local crate
        crate="$(realpath "$path")"
        if [ ! -f "$crate/Cargo.toml" ]; then
            echo "no r3v-renderer crate at $crate" >&2
            exit 1
        fi
        commit="$(git -C "$crate" rev-parse HEAD 2>/dev/null || echo unknown)"
        if [ -n "$(git -C "$crate" status --porcelain 2>/dev/null)" ]; then
            commit="$commit (with uncommitted changes)"
        fi
        source_args=(-v "$crate:/src:ro")
    fi

    mkdir -p "$OUT_DIR"
    # The script in single quotes runs in the container.
    # shellcheck disable=SC2016
    docker run --rm \
        "${source_args[@]+"${source_args[@]}"}" \
        -v "$OUT_DIR":/out \
        -e REF="$ref" -e COMMIT="$commit" -e REPOSITORY="$REPOSITORY" \
        -e WASM_PACK_VERSION="$WASM_PACK_VERSION" \
        -e WASM_PACK_SHA256_X86_64="$WASM_PACK_SHA256_X86_64" \
        -e WASM_PACK_SHA256_AARCH64="$WASM_PACK_SHA256_AARCH64" \
        -e HOST_UID="$(id -u)" -e HOST_GID="$(id -g)" \
        "$RUST_IMAGE" bash -euo pipefail -c '
        apt-get update -qq
        apt-get install -y -qq --no-install-recommends curl ca-certificates git >/dev/null
        rustup target add wasm32-unknown-unknown
        arch="$(uname -m)"
        sha="WASM_PACK_SHA256_${arch^^}"
        pack="wasm-pack-v${WASM_PACK_VERSION}-${arch}-unknown-linux-musl"
        curl -sSfL -o /tmp/wasm-pack.tar.gz \
            "https://github.com/wasm-bindgen/wasm-pack/releases/download/v${WASM_PACK_VERSION}/${pack}.tar.gz"
        echo "${!sha}  /tmp/wasm-pack.tar.gz" | sha256sum -c -
        tar -xzf /tmp/wasm-pack.tar.gz --strip-components=1 -C /usr/local/bin "${pack}/wasm-pack"
        mkdir /build
        if [ -n "$REF" ]; then
            git -C /build init -q
            git -C /build fetch -q --depth 1 "$REPOSITORY" "$REF"
            git -C /build checkout -q FETCH_HEAD
            COMMIT="$(git -C /build rev-parse HEAD)"
        else
            # The source is read only: build a copy, wasm-pack writes next to the manifest
            tar -C /src --exclude=./target --exclude=./pkg --exclude=./.git \
                --exclude=./tests/js/node_modules -cf - . | tar -C /build -xf -
        fi
        wasm-pack build --release --target web --no-typescript --no-pack \
            --out-name r3v_renderer --out-dir /tmp/pkg /build \
            -- --locked --no-default-features --features js
        cp /tmp/pkg/r3v_renderer.js /tmp/pkg/r3v_renderer_bg.wasm /out/
        {
            echo "r3v-renderer ${COMMIT}"
            echo "rustc: $(rustc --version), wasm-pack ${WASM_PACK_VERSION}"
            cd /out
            sha256sum r3v_renderer.js r3v_renderer_bg.wasm
        } >/tmp/VERSION
        cp /tmp/VERSION /out/VERSION
        chown "${HOST_UID}:${HOST_GID}" /out/r3v_renderer.js /out/r3v_renderer_bg.wasm /out/VERSION
    '
    echo "built into $OUT_DIR:"
    ls -l "$OUT_DIR"
}

if [ -n "$ref$path" ]; then build; fi
if [ "$verify" -eq 1 ]; then verify_files; fi
