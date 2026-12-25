# @popcan/supervisor

Runs many sessions over one pair of streams, each a process of its own. The build is `dist/supervisor.js` and, beside it, `dist/bundler.js` for bundle sessions.

```sh
bun --smol supervisor.js [--container] [path to runner.js]
```

`runner.js` beside it is the default; the folder the runner lies in is readable to every script, so it must hold nothing else. `--container` is for the image: the supervisor then counts and ends every process it can see, so never use it outside a container.

## Frames

Nine bytes of head, big endian: the session (4), the type (1), the length (4), then at most 1 MiB of data.

| Type     | From the server                            | From the supervisor                  |
| -------- | ------------------------------------------ | ------------------------------------ |
| 0 open   | start a session; the data is its time zone |                                      |
| 1 data   | bytes for the runner                       | bytes from the runner                |
| 2 close  | end the session now                        | it has ended; the data is the reason |
| 3 bundle | start a bundle session (below)             |                                      |

Reasons: `done` (exit code zero), `crash`, `memory`, `busy` (more than 32 sessions), `failed` (it could not start). Frames of other types and for sessions that are not open are ignored. A frame over the limit ends the supervisor and every session with code 1; a closed input ends them with code 0.

## Bundle sessions

A bundle session runs the supervisor's own bundler (`src/bundle.ts`, `dist/bundler.js`) instead of the runner, in a folder of its own and under the same walls. Its data is one frame of the runner's form (four bytes of length, then JSON of at most 32 MiB): `{ version: 1, op: "bundle", imports, files }`, where `imports` are 1 to 40 package names and `files` maps `node_modules/<name>/<path>` to the file in base64 (at most 20,000 files, 24 MiB in all, no package inside another). The answer is one `done`, with `value.code` or `err` (`invalid` for a refusal).

- `Bun.build` makes one ES module whose default export maps each import to its namespace, for Bun, with whitespace and syntax minified and `process.env.NODE_ENV` set to `production`. The same request gives the same bytes in any folder.
- Macros are off (`--no-macros`, and Bun refuses them in `node_modules` anyway); `--no-install` and `--no-addons` as for a runner. Nothing of a package runs.
- Refused: an import that names a module of Node or Bun itself (`events`, `buffer`, `ws`, `bun` and the rest of `builtinModules`), since a pin of one could never load; an import of `fs`, `child_process`, `net`, `tls`, `dgram`, `worker_threads`, `vm`, `cluster`, `module`, `v8`, `wasi` (with `node:` and subpaths), `bun` and `bun:*`; any other import that is not a file of the tree or a module of Node; a `.node` file; a `.wasm` file over 2 MiB (smaller ones become bytes inside the bundle); a result that is more than one file or over 4 MiB. `tsconfig.json`, `jsconfig.json`, `bunfig.toml` and `.npmrc` of a package are left out.

### Pages

`{ version: 1, op: "page", source, packages, files }` splits one React file (at most 512 KiB) and builds its browser half. `files` holds `react`, `react-dom` and `scheduler` as above; their development and server files may be left out, since no page is built from them. `packages` maps the packages that came along to their versions and has to equal `meta.packages` of the page; when it does not, nothing is bundled, `browser` is empty and the caller asks again with the files of what the answer's `packages` names. The answer's value:

| Field       | What it is                                                                                       |
| ----------- | ------------------------------------------------------------------------------------------------ |
| `browser`   | an ES module for the browser that draws into `#root` and calls `POST call/<name>` with the input |
| `server`    | the source of the server half, for the runner as `index.ts`, on the lines of the page            |
| `meta`      | `meta`, which must be written out                                                                |
| `functions` | the names a visitor can call                                                                     |
| `bookings`  | the options of each `bookings()` the server half uses                                            |
| `packages`  | what `meta.packages` pins                                                                        |
| `shared`    | the names of values both halves hold                                                             |

A failed call of a server function rejects with a `CallError`, whose `code` is `input`, `often`, `day`, `later` or `failed`. A server out of reach is `later`, and anything else the page did not expect `failed`.

`browser` carries no licence texts: whoever serves it adds those of the packages it sent. A refusal starts with `page:` and the line and column. What decides is in docs/ARCHITECTURE.md.

## Shims

`dist/shim.js` (`src/shim.ts`) stands in for `npm`, `npx`, `pnpm`, `pnpx` and `yarn` in the image, where each is a one-line script `#!/usr/local/bin/bun /usr/local/lib/agents/shim.js`. Bun is the only package manager: common commands become Bun's (`npm i <name>` is `bun add`, `npm install` is `bun install`, `npm uninstall` is `bun remove`, `npm run X` and `yarn X` are `bun run X`, `npm test` is `bun test`, `npx`, `pnpx` and `yarn dlx` are `bunx`), and anything else exits with 1 and says to use Bun (DECISIONS 15).

## What it guarantees

- Every session gets a new folder, removed when it ends, and an environment of five fixed names with nothing of the supervisor's.
- A session above 512 MiB of resident memory is killed within about 50 ms. With `--container` this counts the processes it started as well, and kills what outlives a session. Nothing is looked at while no session is open: the checks stop after 20 in a row that found no process left over.
- Ending a session kills its process group; with `--container`, also every process that has no session left.
- A slow reader slows the sessions down; output is never collected without bound. A session that leaves more than 33 MiB of its input unread ends as `memory`.
- A session starts with a stack limit of 8 MiB, whatever the supervisor inherited.
- On Linux each session is put under Landlock before the runner starts (`src/landlock.ts`): its own folder to write, the runner, Bun and the system libraries to read, no TCP, no signals or abstract sockets to the outside. A session that cannot be confined on a kernel that offers Landlock does not start. Without Landlock, or below ABI 6, the supervisor writes one line on standard error and goes on.
- On Linux a system call filter (`src/seccomp.ts`) keeps a session from limiting or slowing other processes, watching folders and making shared memory.
- On macOS there is no confinement at all: it is for development.
