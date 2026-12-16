# @popcan/supervisor

Runs many sessions over one pair of streams, each a process of its own. The build is a single file, `dist/supervisor.js`.

```sh
bun --smol supervisor.js [--container] [path to runner.js]
```

`runner.js` beside it is the default; the folder the runner lies in is readable to every script, so it must hold nothing else. `--container` is for the image: the supervisor then counts and ends every process it can see, so never use it outside a container.

## Frames

Nine bytes of head, big endian: the session (4), the type (1), the length (4), then at most 1 MiB of data.

| Type    | From the server                            | From the supervisor                  |
| ------- | ------------------------------------------ | ------------------------------------ |
| 0 open  | start a session; the data is its time zone |                                      |
| 1 data  | bytes for the runner                       | bytes from the runner                |
| 2 close | end the session now                        | it has ended; the data is the reason |

Reasons: `done` (exit code zero), `crash`, `memory`, `busy` (more than 32 sessions), `failed` (it could not start). Frames of other types and for sessions that are not open are ignored. A frame over the limit ends the supervisor and every session with code 1; a closed input ends them with code 0.

## What it guarantees

- Every session gets a new folder, removed when it ends, and an environment of five fixed names with nothing of the supervisor's.
- A session above 512 MiB of resident memory is killed within about 50 ms. With `--container` this counts the processes it started as well.
- Ending a session kills its process group; with `--container`, also every process that has no session left.
- A slow reader slows the sessions down; output is never collected without bound. A session that leaves more than 33 MiB of its input unread ends as `memory`.
- A session starts with a stack limit of 8 MiB, whatever the supervisor inherited.
- On Linux each session is put under Landlock before the runner starts (`src/landlock.ts`): its own folder to write, the runner, Bun and the system libraries to read, no TCP, no signals or abstract sockets to the outside. A session that cannot be confined on a kernel that offers Landlock does not start. Without Landlock, or below ABI 6, the supervisor writes one line on standard error and goes on.
- On Linux a system call filter (`src/seccomp.ts`) keeps a session from limiting or slowing other processes, watching folders and making shared memory.
- On macOS there is no confinement at all: it is for development.
