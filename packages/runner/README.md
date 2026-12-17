# @popcan/runner

Runs one session of one skill and exits. The build is a single file, `dist/runner.js`; start it with `bun --smol --no-macros --no-install --no-addons runner.js` in an empty folder it may write to, with `BUN_JSC_useTailCalls=0` (without it a recursion without end never overflows the stack) and a stack limit of about 8 MiB (with a much larger one, sources nested without end crash Bun). The supervisor does all of this.

## Protocol 1

Frames on standard input and output: four bytes of length, big endian, then JSON of at most 32 MiB. The types are in `src/wire.ts`.

The server sends one `Request`: the version, the operation, the skill's files, the limits and the names of the host functions. The runner answers with messages and ends with exactly one `done`, unless the script ended its process. `host`, `now`, `rand`, `checkpoint` and `stepBegin` wait for a `Reply`; `log`, `step` and `stepEnd` do not.

| Operation         | Runs the skill's code | `done` carries                   |
| ----------------- | --------------------- | -------------------------------- |
| `describe`        | its top level         | `meta`, `functions`, `databases` |
| `call`            | yes                   | `value`                          |
| `test`            | yes                   | `outcomes`                       |
| `lint`, `analyze` | no                    | `problems`                       |
| `checks`          | no                    | `checks`                         |

## Views and databases

`describe` and a `call` of a name the entry does not export also load `db`, `wallet`, `widgets`, `widgets/*` and `pages/*` (`.ts` or `.tsx`) beside the entry, when the file holds `defineDatabase`, `defineWallet`, `defineWidget` or `definePage` (`src/views.ts`), and every `pages/*.mdx`.

- `defineWidget` and `defineWallet` make functions with a `view` in their spec: the kind, the sizes and the id. A call gives `{ config }` with `clock` and `weather` when the server sends them, and answers a list: `{ size, definition, table? }` for every declared size, or the Wallet items.
- A `.tsx` file uses `popcan/jsx-runtime`, which knows the components of `popcan/widgets` and the skill's own. The result is plain JSON; an HTML element, words between tags and a part in the wrong place are refused. React does not exist here.
- `defineDatabase` is reported in `databases`. Its handle calls the host's `db.migrate` before its first statement.
- A view says what else it depends on with `dependsOn: { clock: "5m", weather: true }` and `ttl: "2h"`; `describe` reports the steps in minutes, and the defaults of `config`. A step of nothing and a place for the weather are refused, not left out. What the rest means is the server's to decide.
- `definePage` makes a view of the kind `page`. `pages/<name>.mdx` is turned into a module line for line (`src/mdx.ts`): the imports and exports it starts with, then Markdown, `{expressions}` and the parts of `popcan/pages`. Its view is named `page_<name>`. `load` reads the data, the text sees `data`, `config`, `clock` and `weather`. A value between the words is escaped, so data never becomes Markdown. HTML in a page, front matter and a file over 128 KiB are compile problems with their line. `src/pages.ts` turns the parts into the tree `{ title, icon, description, blocks }`.
- `testPage` gives the tree of a page to the host's `fit.page`, as `testWidget` does with widgets.
- `testWidget` calls the host module `fit` (`check`, `problems`), which the server offers in tests; without it the test fails. The module is never given to the skill.

## What it guarantees

- A failure is `done.err` with its kinds, or the number of the host error it came from, so the server gives back its own error and not a copy.
- The skill imports its own files by relative path and the SDK as `popcan`; any other import written in a file it uses is refused before anything runs.
- The clock and `Math.random` come from the server, and are fixed at zero when it offers none.
- Printing becomes log messages. `fetch` and workers are gone.
- Hostile sources (nested without end, huge, broken) give an error, never a crash without a `done`.
- The limits it checks (host calls, value size, log lines, files) only save a round trip. The server checks them again.

## Closed modules

Before a skill's code runs, `src/lockdown.ts` empties `bun:ffi`, `bun:sqlite`, `child_process`, `cluster`, `fs`, `module`, `v8`, `vm`, `wasi` and `worker_threads`, and most of `Bun` and `process`. Every route to them (a computed `import`, `require`, `eval`) finds the same empty objects.

This is not a sandbox. Bun refuses to let go of some parts: a computed `import` of `node:sqlite` or of a path, and `Bun.fetch` of a `file:` address, still reach files. Those are stopped by Landlock and the container, described in [docs/ARCHITECTURE.md](../../docs/ARCHITECTURE.md).
