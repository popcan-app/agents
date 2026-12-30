# syntax=docker/dockerfile:1
ARG GO_IMAGE=docker.io/library/golang:1.27.5-alpine@sha256:8a75a689dd0c842764e6df05ff6d8a06fd2c2824f3668352f747bef28e6b39fa
ARG BUN_IMAGE=docker.io/oven/bun:1.4.3-alpine@sha256:629e17411f1f129dbec3af78d5af9c9f2a937435c80349437206c6b0b7422373

FROM ${GO_IMAGE} AS guard
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY cmd ./cmd
COPY internal ./internal
RUN CGO_ENABLED=0 go build -trimpath -ldflags='-s -w' -o /out/hold ./cmd/hold

FROM ${BUN_IMAGE} AS parts
WORKDIR /src
COPY package.json bun.lock bunfig.toml ./
COPY packages ./packages
RUN set -eu; \
    bun install --frozen-lockfile --ignore-scripts; \
    bun run --cwd packages/supervisor build; \
    mkdir -p /out/typescript; \
    cp -R node_modules/@typescript/typescript-linux-*/lib /out/typescript/; \
    cp node_modules/typescript/LICENSE node_modules/typescript/NOTICE.txt /out/typescript/

FROM ${BUN_IMAGE}
LABEL org.opencontainers.image.source=https://github.com/popcan-app/agents \
      org.opencontainers.image.licenses="Apache-2.0 AND MIT AND GPL-3.0-or-later AND GPL-2.0-only AND BSD-3-Clause" \
      org.opencontainers.image.title="Popcan agents' shell"
RUN mkdir -p /usr/local/lib/agents /usr/share/doc/agents/licenses /etc/popcan
COPY --from=parts /out/typescript /usr/local/lib/typescript
COPY --from=parts --chmod=0444 /src/packages/supervisor/dist/shim.js /usr/local/lib/agents/shim.js
COPY --chmod=0444 images/shell/bunfig.toml /etc/popcan/.bunfig.toml
COPY --from=guard --chmod=0711 /out/hold /usr/local/bin/hold
COPY --chmod=0555 images/shell/python /usr/local/bin/python
COPY --chmod=0555 images/shell/python /usr/local/bin/python3
COPY --chmod=0444 LICENSE NOTICE /usr/share/doc/agents/
COPY images/agents/licenses images/shell/licenses /usr/share/doc/agents/licenses/
RUN set -eu; \
    apk upgrade --no-cache; \
    apk add --no-cache bash ripgrep tar 'busybox>=1.37.0-r35' 'libcrypto3>=3.5.10-r0' 'musl>=1.2.6-r5' 'zlib>=1.4-r0'; \
    rm -f /usr/local/bin/docker-entrypoint.sh; \
    awk -F: '/^P:/{p=$2} /^V:/{v=$2} /^L:/{l=$2} /^U:/{u=substr($0,3)} /^c:/{c=$2} /^$/{print p, v, "|", l, "|", u, "| aports", c}' \
      /lib/apk/db/installed > /usr/share/doc/agents/packages.txt; \
    for t in npm npx pnpm pnpx yarn; do \
      printf '#!/usr/local/bin/bun /usr/local/lib/agents/shim.js\n' > "/usr/local/bin/$t"; \
      chmod 0555 "/usr/local/bin/$t"; \
    done; \
    ln -s /usr/local/lib/typescript/lib/tsc /usr/local/bin/tsc; \
    ln -s bun /usr/local/bin/node; \
    install -d -m 1777 /workspace; \
    install -d -o 1000 -g 1000 /home/bun/tmp
ENV XDG_CONFIG_HOME=/etc/popcan TMPDIR=/home/bun/tmp
USER 1000:1000
WORKDIR /workspace
ENTRYPOINT []
CMD ["bash"]
