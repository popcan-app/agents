# Architecture

```text
popcan server ── stdin/stdout of one container ── supervisor ─┬─ runner (session 1)
  capabilities, limits,        frames                         ├─ runner (session 2)
  host functions                                              └─ …
```

`packages/runner` depends on `acorn` and `@sveltejs/acorn-typescript`. `packages/supervisor` depends on nothing; its tests use the runner's. The image is the only place both are put together.

## A session

1. The server opens a session and sends one request. The supervisor makes a folder, then starts itself with `--start`, which limits the stack to 8 MiB, puts the process under Landlock and a system call filter, and turns it into the runner with `execve`, so the process number stays the same and no thread is left outside the rules.
2. The runner checks the files and their imports, writes the ones in use into its folder, and installs the clock and the SDK.
3. It empties the closed modules, then imports the skill.
4. Host calls are synchronous for the script: the runner blocks on its input until the server answers.
5. After `done` the process exits. The supervisor kills what is left of its process group, removes the folder and closes the session.

## A bundle

Widget modules may use npm packages, which the server resolves, vets and fetches itself (Popcan's `internal/npmget`). It opens a bundle session (frame type 3) with the packages' files and the names the module imports. The supervisor starts it under the same stack limit, Landlock and system call filter as a runner, and it becomes `bundler.js` (`src/bundler.ts`), which writes the files into its folder and runs `Bun.build` once: one ES module, macros off, no install, no network. Nothing of a package runs here. It refuses a package that imports a closed module (the plan's list, the runner's closed modules and Bun's own), a native addon, WebAssembly over 2 MiB and a bundle over 4 MiB, and answers with the code. The runner gets that code with the names in `npm` and imports only those names from it, after the modules are closed (`src/session.ts`).

`lint`, `checks` and `analyze` parse the sources and never run them. Bun macros would run while a file is parsed, before the modules are closed, so they are off twice: in the transpiler of the runner and by `--no-macros`.

The supervisor holds at most 33 MiB of answers a runner has not read. A script that asks on without reading ends as out of memory instead of filling the container.

## A shared page

A page for visitors is one React file with server functions, `packages/supervisor/testdata/booking.tsx` for one. A bundle session with `op: "page"` cuts it in two without running it (`src/split.ts`, `src/scope.ts`) and bundles the browser half with the React files that came along. The browser half starts at the component and takes only the declarations that lead from it; a server function on the way becomes a call by its name. The server half starts at the exported server functions and databases, stays source, and runs in the runner like a skill, with `server`, `s`, `bookings`, `defineDatabase`, `ai`, `kv`, `mail`, `sms` and `notify` from `popcan/public` (`packages/runner/src/public.ts`).

- Nothing is taken out of a finished bundle: what the component does not lead to is never written into the browser half. A name the scope analysis misses would be missing in the page, not sent with it.
- Refused with its line: a use of anything that leads to `popcan/public` in the component, a literal object of which the component reads only some members, re-exports, imports of other files, `import()`, `require`, code and `let` at the top of the file, React in a server function.
- `meta.packages` pins npm packages for the browser half. The session answers which ones it needs until exactly these came along, and refuses a package that takes a file from outside the tree. Nothing of a package runs while the page is built, and the server half has none.
- What the component uses itself is sent. A value both halves use is listed in `shared`, so that the owner can be told.

`src/split.test.ts` puts a mark into every place only the server has and looks for it in the page. `src/pagepackages.test.ts` holds the attacks by packages.

## The shell image

`images/shell` is a second image and shares nothing with a session. Popcan starts it beside an external agent's own container, with a copy of the agent's draft in `/workspace`, no sign-in, and a way out to the package registry only. It is Alpine with Bun, bash, ripgrep, GNU tar and the pinned `tsc`. The limits, the network and the copying are popcan's (`internal/agentcli/host`); the image only fixes what is inside: user 1000, the shims, Bun's settings in `/etc/popcan`, which that user cannot change, and `hold`, which popcan puts before every command so that nothing takes disk space faster than it can write (DECISIONS 18, 20). The same program watches the free space as the container's main process. `python` and `python3` only say that Bun is there instead.

## Who is trusted

The server trusts nothing from here. It checks capabilities, mutations, the number of host calls and every size itself, and stops a session that takes too long by closing it. A script that takes over its own runner can send any message it likes and gains nothing: the SDK already lets it send the same ones.

Inside, the supervisor trusts the server's frames and treats a runner's output as opaque bytes.

## Walls

| Wall                                                              | Stops                                                                                                      | Tested by                                            |
| ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| Container: no network, read-only root, no capabilities, no mounts | reaching the server, the host, the phones                                                                  | flags are the server's; `image.it.ts` runs with them |
| Landlock                                                          | other sessions' files, `/proc`, signals (ABI 6), TCP (ABI 4)                                               | `image.it.ts`, `supervisor.test.ts` on Linux         |
| System call filter (seccomp)                                      | limits, priority and processors of other processes, watching `/tmp`, shared memory that outlives a session | `image.it.ts`, `supervisor.test.ts` on Linux         |
| Bun is mode 0111 and owned by root                                | memory, pipes, environment and maps of other processes, also without Landlock                              | `image.it.ts` with Landlock blocked                  |
| Closed modules                                                    | accidental and simple use of files, processes, native code                                                 | `session.test.ts`                                    |

The kernel marks a process whose program its user cannot read as not dumpable, and then refuses `/proc/<pid>/mem`, `fd`, `environ` and the rest to processes of the same user. This matters because the supervisor's standard output is the link to the server: without it, a script could write frames in the name of any session.

The attacks run with `packages/supervisor/src/testing/bare.js`, a runner that keeps every Bun API, so they test the kernel's walls and not the closed modules.

## What is not isolated

- Every session runs as user 65532. A user per session would need privileges the container does not have.
- Without Landlock: files in `/tmp` of other sessions are open to read and write, and any process can be ended, the supervisor included when it is not process 1 of the container. If the supervisor is process 1 (a container without `--init`), the kernel drops signals it has no handler for, `SIGKILL` from inside among them.
- Landlock ABI 1 to 5: files are closed, signals are not.
- Landlock does not cover `chmod` and `stat`. A script that knows the random name of another session's folder could lock it; it cannot list the names.
- On a kernel without seccomp filters, and under emulation, the system call filter is missing without a word.
- CPU, `/tmp`, process numbers and the memory of the whole container are shared. The only limit per session is resident memory, checked every 50 ms, so a fast script can go over it for a moment, and 32 sessions at their limit need more than the container is usually given.
- Timing between sessions is visible. Skills must not be given secrets that other skills may not learn by timing.
- The closed modules can be passed: `node:sqlite`, a computed `import` of a path and `Bun.fetch` of a `file:` address still reach files the kernel lets the session read.

## Limits

32 sessions, 512 MiB of resident memory each, 1 MiB per frame, 32 MiB per message. The rest comes with the request.
