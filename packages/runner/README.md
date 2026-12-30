# @popcan/runner

Runs one session of one skill and exits. The build is a single file, `dist/runner.js`; start it with `bun --smol --no-macros --no-install --no-addons runner.js` in an empty folder it may write to, with `BUN_JSC_useTailCalls=0` (without it a recursion without end never overflows the stack) and a stack limit of about 8 MiB (with a much larger one, sources nested without end crash Bun). The supervisor does all of this.

## Protocol 2

Frames on standard input and output: four bytes of length, big endian, then JSON of at most 32 MiB. The types are in `src/wire.ts`.

The server sends one `Request`: the version, the operation, the skill's files, the limits and the names of the host functions. Version 2 adds `slug` (whose files these are, for refs and links) and `layout` (`skill` or `module`) and the module parts below; the runner still takes version 1 requests, which simply leave both out. The runner answers with messages and ends with exactly one `done`, unless the script ended its process. `host`, `now`, `rand`, `checkpoint` and `stepBegin` wait for a `Reply`; `log`, `step` and `stepEnd` do not.

| Operation         | Runs the skill's code | `done` carries                               |
| ----------------- | --------------------- | -------------------------------------------- |
| `describe`        | its top level         | `meta`, `functions`, `databases`, `settings` |
| `call`            | yes                   | `value`                                      |
| `test`            | yes                   | `outcomes`                                   |
| `lint`, `analyze` | no                    | `problems`                                   |
| `checks`          | no                    | `checks`                                     |

## Views and databases

`describe` and a `call` of a name the entry does not export also load `db`, `settings`, `wallet`, `widgets`, `widgets/*` and `pages/*` (`.ts` or `.tsx`) beside the entry, when the file holds `defineDatabase`, `defineSettings`, `defineWallet`, `defineWidget`, `definePage`, `source(` or `action(` (`src/views.ts`), and every `pages/*.mdx`.

- `defineWidget` and `defineWallet` make functions with a `view` in their spec: the kind, the sizes and the id. A call gives `{ config }` with `clock` and `weather` when the server sends them, and answers a list: `{ size, definition, table? }` for every declared size, or the Wallet items.
- A `.tsx` file uses `popcan/jsx-runtime`, which knows the components of `popcan/widgets` and the skill's own. The result is plain JSON; an HTML element, words between tags and a part in the wrong place are refused. React does not exist here.
- `defineSettings` is reported in `settings` (`src/settings.ts`). `get` asks the host's `settings.get` and falls back to the default; `ref` is `{ __setting: name }`, which the server resolves in a declaration.
- `defineDatabase` is reported in `databases`. Its handle calls the host's `db.migrate` before its first statement.
- A view says what else it depends on with `dependsOn: { clock: "5m", weather: true }` and `ttl: "2h"`; `describe` reports the steps in minutes, and the defaults of `config`. A step of nothing and a place for the weather are refused, not left out. What the rest means is the server's to decide.
- `definePage` makes a view of the kind `page`. `pages/<name>.mdx` is turned into a module line for line (`src/mdx.ts`): the imports and exports it starts with, then Markdown, `{expressions}` and the parts of `popcan/pages`. Its view is named `page_<name>`. `load` reads the data, the text sees `data`, `config`, `clock` and `weather`. A value between the words is escaped, so data never becomes Markdown. HTML in a page, front matter and a file over 128 KiB are compile problems with their line. `src/pages.ts` turns the parts into the tree `{ title, icon, description, blocks }`.
- `testPage` gives the tree of a page to the host's `fit.page`, as `testWidget` does with widgets.
- A render may return a bare `<Face>` instead of a `<Widget>`; the title comes from `defineWidget({ title })`. `<Figure kind="curve" label="…" … />` and `<Draw shapes={[{ d, fill }]} />` are pictures, as children of `<Face>` or as its `picture` prop (see Widget modules below for their checks). `picture={{ icon: "ms:name" }}` is an icon.
- `testWidget` calls the host module `fit` (`check`, `problems`), which the server offers in tests; without it the test fails. The module is never given to the skill.

## Widget modules

With `layout: "module"` the files are one folder `widgets/<slug>/`, sent with paths relative to it and `index.tsx` as the entry. Everything comes from `popcan/widgets`, page parts included.

- The default export of `index.tsx` is called by its kind, `widget` (or `page`). A call always reads every other `.ts`, `.tsx` and `.mdx` file at the top of the folder or in `pages/` (test files aside) that declares views, a database, sources or actions, so links and actions resolve even when nothing imports them. Two pages with one route name (`name`, or the export name without `page_`) are refused. `lint` with this layout adds the house style: the index has a default export, names are ASCII, almost no comments.
- `source({ every, around?, window?, retry?, hosts?, needs?, mutates? }, fn)` is a function with `source` in its spec: `every` is one of `10m`, `15m`, `30m`, `hourly`, `2h`, `6h`, `daily`, `weekly` (reported with its minutes), `around: "HH:MM"` only with `daily` or `weekly`, `window: "service"` instead of `around`, `retry` is `transient` (the default) or `none`. A call gives `{ config }`; `fn({ db, config })` answers the data, at most 256 KiB. When to call it and where the data goes is the server's.
- `action({ mutates, pays?, hosts?, needs? }, fn)` has `action` in its spec; `mutates` is required, `pays` adds the risk `pays`. A call gives `{ config, input }` and runs `fn({ db, config }, input)`.
- `meta.hosts` is the one list of hosts the owner approves. `hosts` on a source or an action may only narrow it (each must be in `meta.hosts`, or describe fails); without its own list a source or an action may reach all of `meta.hosts`. Describe reports the hosts it may reach in `source.hosts` or `action.hosts`, and adds `"net"` to its needs when that list is not empty. Both always need `"db"`.
- `fetch` exists in sources, actions, services (below) and the server functions of shared pages (`popcan/public`) only: one call of the host's `http.fetch(url, { method, headers, body })`, whose answer becomes a `Response`. Everywhere else it fails, as before.
- Hooks work inside a render or a page's `load` only: `useSource(src)` gives `{ data, updatedAt, stale, error }` from `params.sources[<source>]`; `useRows(db?, sql, args?)` and `useRow` read rows as objects; `useConfig`, `useClock` and `useWeather` give what the view received (the last two need `dependsOn`); `useState(key, initial)` gives a value the server keeps and its setter (below); `useAction(fn)` gives the ref.
- `useState(key, initial)` works in widgets and pages, not in the Wallet. The key is a letter and up to 31 letters, digits, `-` and `_`; a value is `true` or `false`, a number up to 1e15, or up to 64 letters, digits, `.`, `-` and `_`; at most 16 keys, each with one initial value in every size. The value is `params.state[key]` when it has the type of the initial one, else the initial one. The setter only makes the text of a tap: `set(next)` gives `state:<key>=<json>`, `set.toggle()` of a flag `state:<key>?toggle`, `set.step(by = 1, { min, max })` of a number `state:<key>?step=<by>&min=<min>&max=<max>`. A view that called `useState` adds `state`, the initial values by key, to its answer (to every size of a widget, beside `blocks` of a page), so the server knows what to keep and drops the rest. `lint` warns about a setter called as a statement and about a `useState` a render may skip.
- When the request names a `slug`, an action or a `fn` in a prop becomes its ref `<slug>#<name>`, and `onTap` becomes `action`. Without a slug, props are left as they were in protocol 1 (a function in a prop is dropped) and `useAction` fails. A `<Face>` has no tap of its own: put it on a `<Button>` or a `<Row>`. `openPage(name, params?)` gives `open:page:<slug>/<name>?k=v`: at most 8 params, keys `[a-z][A-Za-z0-9_]*`, values `[A-Za-z0-9._-]{1,64}`, sorted, only to a page and params the module declares, and only where the pages are known (a widget or page of a module or skill whose view files were read); elsewhere it fails. The server parses every tap again.
- `<Figure kind label …/>` becomes the picture `{ kind: "figure", figure, label, … }`; `label` is required. `<Draw label? shapes={[{ d, fill?, stroke?, width? }]} />` becomes `{ kind: "draw", shapes, label? }` as in the label kit: 1 to 16 shapes, at most 4096 characters of path data in all, each path starting with a move, `fill` and `stroke` from the face tones `accent`, `mid`, `soft`, `ink`, `pill`, `width` 0.5 to 32 on the 256 grid. `picture={{ icon: "ms:x" }}` becomes kind `icon`.
- `definePage({ name, params, render })`: `name` may stand for the title; `params` is `{ key: ["a", "b"] | "text" }`, reported in the view with the name. A call gives `params.params`, checked against them, and render receives them as `params`. `<Capture mode="document" | "qr" | "photo" onResult={action} label? />` is the block `{ type: "capture", mode, action, label? }`, at most one per page; `onResult` must be an `action()` of the module, never a text, and needs the slug.
- While a render or a page's `load` runs, `http` and the database's `exec` and `batch` are refused before they reach the server. A `call` of a view keeps the session read-only to its end, so work a render leaves running (a promise, a timer, an action it calls) cannot fetch or write after it returns. In the `test` op only the synchronous part is guarded; the server's view sessions give a read-only `db` anyway. `analyze` reads sources, actions and the specs of views (with their render) like `fn`, and a bare `fetch` as `http.fetch`, so needs, mutations and hosts are checked for them too. `lint` reports `fetch` (unless the file binds its own `fetch`) and `http.*` in a render or `load`, written inline or given by name, as errors, and `exec`, `batch` or `run` on a database handle (`db`, `…Db`, `…_db`) as warnings.

## Services

`popcan/service` is the SDK with three parts more (`src/service.ts`), for the files of `services/<name>/`:

- `defineService({ title, description, hosts?, app?, apps?, repair?, check? })` is the default export of `index.ts`. It becomes the `meta` that `describe` reports, with `service: { check? }`; a `meta` beside it is refused. `check` is `{ tool, input? }`, a call the server may make by itself.
- `tool({ description, input, output, needs?, mutates?, risk?, timeoutMs? }, fn)` is a function with `tool: true` in its spec; the description, `input` and `output` are required. It always needs `"db"`.
- `schedule({ every, ... }, fn)` is a `source` that answers nothing.
- `fetch` works in both, and takes `key` beside the usual options: it goes to the host as it is and names a secret, never holds one. Unknown options are refused by name.

## Packages

A request may carry `npm: { imports, code }`: the names a module's lock lets it import and the bundle the supervisor made of them (at most 4 MiB). An import of exactly one of those names reads its namespace from the bundle; the bundle is written to `.popcan/npm.js` and loaded the first time the code imports a package, after the modules are closed, so a package's own code meets the same closed modules as the skill's. Other bare names stay refused, and a name the bundle lacks fails with its name. A name of a module of Node or Bun (`events`, `buffer`, `ws`, `bun` and the rest of `builtinModules`) is refused as `badPath`: Bun keeps its own, so such a pin could never load. Without `npm` nothing changes.

## What it guarantees

- A failure is `done.err` with its kinds, or the number of the host error it came from, so the server gives back its own error and not a copy.
- The skill imports its own files by relative path, the SDK as `popcan` and the packages named in `npm.imports`; any other import written in a file it uses is refused before anything runs.
- The clock and `Math.random` come from the server, and are fixed at zero when it offers none.
- Printing becomes log messages. Workers are gone; `fetch` is the shim above where it exists and fails elsewhere.
- Hostile sources (nested without end, huge, broken) give an error, never a crash without a `done`.
- The limits it checks (host calls, value size, log lines, files) only save a round trip. The server checks them again.

## Closed modules

Before a skill's code runs, `src/lockdown.ts` empties `bun:ffi`, `bun:sqlite`, `child_process`, `cluster`, `fs`, `module`, `v8`, `vm`, `wasi` and `worker_threads`, and most of `Bun` and `process`. Every route to them (a computed `import`, `require`, `eval`) finds the same empty objects.

This is not a sandbox. Bun refuses to let go of some parts: a computed `import` of `node:sqlite` or of a path, and `Bun.fetch` of a `file:` address, still reach files. Those are stopped by Landlock and the container, described in [docs/ARCHITECTURE.md](../../docs/ARCHITECTURE.md).
