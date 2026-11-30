# Dev image for frontend work: Node and pnpm. Built by `./dev` on first use (service "node" in
# docker/compose.dev.yml). Every pinned version is recorded in docker/VERSIONS.md.

# Node 26.13.1 (LTS "Lithium"). The digest is the multi arch index.
FROM node:26.13.1-bookworm-slim@sha256:0042e17d232a87a2cd485be1da7900fca4d10a4ad11b29e9285da1d2e54798c9

# pnpm, pinned. Node 25 and later no longer ship corepack, so pnpm is installed from the npm
# registry (integrity of the tarball is verified by npm).
ARG PNPM_VERSION=12.23.0
RUN npm install -g "pnpm@${PNPM_VERSION}" && npm cache clean --force

# Mount points of the named pnpm store volume and of HOME. Mode 0777 so a new named volume is
# writable by whatever uid ./dev runs the container as.
RUN mkdir -p /pnpm-store /tmp/home && chmod 0777 /pnpm-store /tmp/home

WORKDIR /work
