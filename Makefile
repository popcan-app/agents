BUN ?= bun
GO ?= go
FORMULA_DIR ?= ../formula

PLATFORM ?= linux/$(shell uname -m | sed 's/x86_64/amd64/;s/aarch64/arm64/')
TAG ?= popcan-agents:dev
SHELL_TAG ?= popcan-shell:dev

.PHONY: check check-fast install fmt-check lint typecheck test build cross vuln image shell-image it licences fmt holes-npm holes-image formula

check: fmt-check lint typecheck test build cross formula

check-fast: node_modules
	bash scripts/check-fast.sh

node_modules: package.json bun.lock $(wildcard packages/*/package.json apps/*/package.json)
	$(BUN) install --frozen-lockfile
	@touch node_modules

install: node_modules

fmt-check: node_modules
	$(BUN) run fmt:check
	golangci-lint fmt --diff ./...

lint: node_modules
	$(BUN) run lint
	GOOS=linux golangci-lint run ./...

typecheck: node_modules
	$(BUN) run typecheck

test: node_modules
	$(BUN) test
	$(GO) test -race ./...

build: node_modules
	$(BUN) run build

cross:
	GOOS=linux GOARCH=amd64 $(GO) vet ./...
	GOOS=linux GOARCH=arm64 $(GO) vet ./...

vuln:
	$(GO) mod verify
	govulncheck ./...

image:
	@df -h . | tail -1
	docker buildx build --platform $(PLATFORM) --load -f images/agents/Dockerfile -t $(TAG) .

shell-image:
	@df -h . | tail -1
	docker buildx build --platform $(PLATFORM) --load -f images/shell/Dockerfile -t $(SHELL_TAG) .

it: node_modules image shell-image
	IMAGE=$(TAG) $(BUN) run it
	SHELL_IMAGE=$(SHELL_TAG) $(BUN) run it:shell

licences: node_modules
	$(BUN) run licences

fmt: node_modules
	$(BUN) run fmt
	golangci-lint fmt ./...

holes-npm:
	osv-scanner scan source --lockfile bun.lock

holes-image:
	osv-scanner scan image $(or $(IMAGE),ghcr.io/popcan-app/agents:shell-main)

formula:
	@if command -v formula >/dev/null 2>&1; then formula check "$(CURDIR)"; \
	elif [ -f "$(FORMULA_DIR)/cmd/formula/main.go" ]; then mise exec -C "$(FORMULA_DIR)" -- go run ./cmd/formula check "$(CURDIR)"; \
	else echo "formula: not installed and no checkout at $(FORMULA_DIR); clone popcan-app/formula there or set FORMULA_DIR" >&2; exit 1; fi
