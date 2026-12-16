# Decisions

Numbered and dated; a later decision supersedes an earlier one by number, never by silent edit (docs/RULES.md WORK-6).

## 1. One process per session, one container for all (2026-12-16)

Starting Bun takes about ten milliseconds, starting a container several hundred. A process per session gives a fresh realm and a memory cap; the container gives the wall to the server.

## 2. The server enforces, the runner helps (2026-12-16)

Capabilities, mutations, call counts and sizes are checked in the server. The same checks here save round trips and give better messages, and nothing depends on them.

## 3. Landlock through a second start (2026-12-16)

Landlock binds the calling thread and what it starts later, and Bun already has threads when a script could call it. So the supervisor starts itself, confines its main thread and replaces itself with the runner through `execve`. This costs about ten milliseconds per session. It uses `bun:ffi` and no other dependency.

A kernel without Landlock does not stop the supervisor: the server belongs to one owner, and some home servers run such kernels. It says what is missing on standard error instead. If the kernel has Landlock and the confinement fails, the session does not start.

The same step sets the stack limit to 8 MiB. Bun 1.4.3 crashes or fills the memory on sources nested without end when the limit it inherits is much larger, as under `make` on macOS or with some Docker defaults.

## 4. Bun without read permission (2026-12-16)

`chmod 0111` on Bun closes `/proc/<pid>` of every process in the image to the others at no cost, also where Landlock is missing. Bun 1.4.3 does not read its own file.

## 5. Closed modules are a second line (2026-12-16)

Bun refuses to replace its built-in modules, but they can be emptied before a script first imports them. That covers every route to the modules listed in `lockdown.ts` and costs a few milliseconds. `bun:jsc` and `node:sqlite` cannot be emptied for `import`, so they are not claimed.

## 6. An image from scratch (2026-12-16)

The image holds Bun, musl, libgcc, libstdc++, the bundles and licence texts. Without a shell there is nothing to start but Bun itself.

## 7. `--container` is said, not guessed (2026-12-16)

Counting and ending stray processes is right inside the image and a disaster on a desktop. The image's entry point asks for it; process numbers are no evidence, since `docker run --init` makes the supervisor the second process.
