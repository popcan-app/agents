# syntax=docker/dockerfile:1
ARG BUN_IMAGE=docker.io/oven/bun:1.4.3-alpine@sha256:629e17411f1f129dbec3af78d5af9c9f2a937435c80349437206c6b0b7422373

FROM --platform=$BUILDPLATFORM ${BUN_IMAGE} AS bundles
WORKDIR /src
COPY package.json bun.lock bunfig.toml ./
COPY packages ./packages
RUN bun install --frozen-lockfile --ignore-scripts && bun run build \
 && install -D -m 0444 node_modules/acorn/LICENSE /licenses/acorn/LICENSE \
 && install -D -m 0444 node_modules/@sveltejs/acorn-typescript/LICENSE.md /licenses/acorn-typescript/LICENSE.md

FROM ${BUN_IMAGE} AS root
RUN set -eu; \
    apk upgrade --no-cache; \
    apk add --no-cache 'musl>=1.2.6-r5'; \
    mkdir -p /out/lib /out/usr/lib /out/usr/local/lib/agents /out/usr/share/doc/agents; \
    cp -P /lib/ld-musl-*.so.1 /out/lib/; \
    for f in /lib/libc.musl-*.so.1 /usr/lib/libc.musl-*.so.1; do \
      if [ -e "$f" ]; then cp -P "$f" "/out$f"; fi; \
    done; \
    cp -P /usr/lib/libgcc_s.so.1 /usr/lib/libstdc++.so.6* /out/usr/lib/; \
    install -D -m 0111 /usr/local/bin/bun /out/usr/local/bin/bun; \
    for t in npm npx pnpm pnpx yarn; do \
      printf '#!/usr/local/bin/bun /usr/local/lib/agents/shim.js\n' > "/out/usr/local/bin/$t"; \
      chmod 0555 "/out/usr/local/bin/$t"; \
    done; \
    install -d -m 1777 /out/tmp

FROM scratch
LABEL org.opencontainers.image.source=https://github.com/popcan-app/agents \
      org.opencontainers.image.licenses=Apache-2.0 \
      org.opencontainers.image.title="Popcan agents"
COPY --from=root /out/ /
COPY --chmod=0444 LICENSE NOTICE /usr/share/doc/agents/
COPY images/agents/licenses /usr/share/doc/agents/licenses
COPY --from=bundles /licenses /usr/share/doc/agents/licenses
COPY --from=bundles --chmod=0444 /src/packages/runner/dist/runner.js /src/packages/supervisor/dist/supervisor.js /src/packages/supervisor/dist/bundler.js /src/packages/supervisor/dist/shim.js /usr/local/lib/agents/
USER 65532:65532
WORKDIR /tmp
ENTRYPOINT ["/usr/local/bin/bun", "--smol", "/usr/local/lib/agents/supervisor.js", "--container"]
