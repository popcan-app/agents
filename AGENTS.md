# Agent guide

Read [docs/RULES.md](docs/RULES.md) first: the rules of every popcan-app repository, synced from formula. Then [docs/PLAN.md](docs/PLAN.md) and [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). [docs/DECISIONS.md](docs/DECISIONS.md) records what was decided and why; [docs/QUESTIONS.md](docs/QUESTIONS.md) lists what the maintainer still has to decide, each with a recommended answer.

agents is the runtime Popcan's skills run in: a runner that executes one skill session in Bun, a supervisor that runs many of them side by side, and the image `ghcr.io/popcan-app/agents` with both. The tags `shell-*` of the same package are another image, a shell for external agents. It never decides what a script may do: the Popcan server holds the capabilities, the limits and the host functions, and trusts nothing that comes out of here. Its only user is `popcan`, which starts the image and vendors the two bundles for its tests.

Status: the runner (protocol 2, which still takes protocol 1 requests), the supervisor, the image, their tests and the workflows exist. The image workflow publishes `ghcr.io/popcan-app/agents` on every push to main. The supervisor also bundles vetted npm packages the server fetched, without a network, and the runner imports them only from that bundle (DECISIONS 14). Packages are always on; `npm`, `npx`, `pnpm`, `pnpx` and `yarn` in the image are shims that hand over to Bun or refuse (DECISIONS 15). A second image from `images/shell` gives external agents a shell with Bun and `tsc` beside their draft (DECISIONS 16, 20). Agent CLIs do not run here. Run `make check` before considering a change done.

## Layout

- `packages/runner`: one session: compile, describe, call, test, lint, checks, analyze; `src/testing` drives it in tests
- `packages/supervisor`: many sessions over one pair of streams, their folders, memory cap and Landlock, and bundle sessions for packages (`src/bundle.ts`), which also split and build shared pages (`src/split.ts`, DECISIONS 21); `src/testing` holds the client the tests use and a runner without the script-level locks
- `cmd/hold`, `internal/hold`, `internal/watch`: the Go program of the shell image that keeps commands from taking disk space unseen and watches the free space
- `images/shell`: the image with a shell for external agents, apart from the agents image and never used for sessions (DECISIONS 16), with `image.it.ts`, Bun's settings and its licence texts
- `images/agents`: the Dockerfile, `image.it.ts` (attacks against the built image) and the licence texts the image carries
- `scripts/licences.ts`, `scripts/licences-shell.ts`: collect those texts; `check-fast.sh`, `siblings-refs.sh` and `check-cla.sh` are written by `formula sync`
- `docs/`: repository documents; both packages have their own `README.md`

TypeScript scope `@popcan/`; image `ghcr.io/popcan-app/agents`.

## Commands

- `make check`: the gate (format, lint, types, tests, build, `formula check`), for TypeScript and Go; the tests of Go's Linux files run in CI only when this machine is not Linux
- `make it`: builds both images for this machine and runs sessions and attacks against it; needs Docker
- `make image`, `make shell-image`: only build an image (`TAG`, `SHELL_TAG`, `PLATFORM`)
- `make licences`: collects the licence texts again after a bump of Bun, Go or Alpine
- `make check-fast`, `make fmt`

## Rules for this repository

- Untrusted input (SEC-2) is the skill's source and everything its code does, in `packages/runner`, a page's source, in `packages/supervisor/src/split.ts`, and every byte a runner writes, in `packages/supervisor`. The server's frames are trusted but still bounded.
- A change to a message, an operation or a limit of the protocol changes `popcan`'s `internal/scripthost/runner` in the same piece of work; an incompatible one raises `VERSION` in `packages/runner/src/wire.ts`.
- The bundles are vendored from a commit of this repository: two builds give the same bytes on every machine. Nothing that depends on the clock, a path or the platform may reach them, and Bun stays pinned to one version in `mise.toml`, `package.json` and both Dockerfiles.
- After a session's code starts, the runner uses no function it did not take before: files are read and written through `src/natives.ts`, and nothing new imports `node:fs` directly.
- A claim about isolation needs an attack in `image.it.ts` that runs without the script-level locks. What is open is listed in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), not left out.
- The agents image holds Bun, the libraries it links, the three bundles, the shim script and licence texts. No shell and no package manager but Bun: `npm`, `npx`, `pnpm`, `pnpx` and `yarn` are shims to Bun (DECISIONS 15).
- A bump of Bun changes the version and the digest together, runs `make licences` and `make it`, and updates `NOTICE`.
