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

## 8. A small system call filter next to Landlock (2026-12-16)

Landlock does not cover `prlimit`, `setpriority`, `sched_setaffinity`, `inotify` and System V shared memory. With them a script that reached native code could give the supervisor a processor time limit, which ends every session. The filter in `packages/supervisor/src/seccomp.ts` refuses these calls and allows the rest: a full allow list would break with every bump of Bun.

## 9. Macros, package installs and native addons are off (2026-12-16)

Bun runs `import … with { type: "macro" }` while it parses a file, with every module open. Checking a file must not run it, so macros are a compile error. Installs and addons have no use in a session.

## 10. Views are functions, and elements are data (2026-12-17)

A widget or a Wallet view is a marked function like the others, with a `view` in its spec, so the server approves, versions and calls it the way it does any function. The runner reads the files that declare views beside the entry, because a view that has to be exported by hand is forgotten.

JSX is only a notation: `popcan/jsx-runtime` turns elements into the widget's JSON and refuses HTML. The components hold no look and no text measures. Those belong to Popcan's kit, which is not under this repository's licence, so the server lends `testWidget` its measuring function for a test run.

Bun's import scan names React for every file with elements, whatever runtime the file asks for. Those names are dropped when the source does not write them itself.

## 11. A page is MDX read by a small compiler of our own (2026-12-17)

Popcan's pages are Markdown with a few parts and values, written by an agent. `src/mdx.ts` turns such a file into a module with elements, and from there it is checked, analyzed and run like a `.tsx` file. The result is data, as for widgets.

The MDX compiler and its Markdown parser are about sixty packages that make HTML elements, which is what a page must not have. Ours finds where an expression ends with the parser the runner already has, and leaves the Markdown itself to the panel. It keeps every line in its place, so problems and checkpoints name the author's line.

Code goes only at the top of a file. Exports between paragraphs are text: nobody needs them, and a rule without exceptions is easier to write for.

## 12. Widget modules in protocol 2 (2026-12-20)

A widget module is a folder with its widget, pages, database, sources and actions, written as React-shaped TSX. Sources and actions are marked functions like `fn`, with `source` or `action` in their spec, so the server schedules, approves and calls them the way it does any function; their return values and the clock of `every` are the server's. Hooks read only what the server sent with the call (`sources`, `state`, `clock`, `weather`) or the module's database, so a render stays a pure function of its input and the runner keeps no state between calls.

`fetch` comes back as a shim over the host's `http.fetch`, in sources and actions only, so every check stays in Go. While a render runs, `http` and database writes are refused in the runner too, and `analyze` reads a bare `fetch` as `http.fetch`, so a render that fetches fails the server's needs check before it runs.

Taps are text: refs `<slug>#<name>`, links `open:page:<slug>/<name>?k=v` with a closed alphabet, and `state:<key>=<json>`. The runner checks them for a better message; the server parses them again.

The protocol is version 2 and the runner still takes version 1, because nothing a version 1 request means has changed. A server that needs modules sends 2 and learns from an older image's refusal that it must pull a newer one. This deviates from the rule that a protocol change lands with `popcan`'s side in the same piece of work: the server side is its own track, and the old server keeps working with the new image meanwhile.

The house style of modules (one default export, ASCII names, almost no comments) is a set of `lint` warnings, since the image has no formatter.

## 13. Widget modules follow the kit and the owner's host list (2026-12-20)

Corrections to 12 after review, decided by the agent; the maintainer may revisit.

- **A view session stays read-only to its end.** 12 said a render is refused `http` and writes in the runner; that held only while the render's own synchronous code ran, and a promise or a timer it left behind could still fetch, write or call an action before `done`. A `call` of a view now keeps the whole session read-only. The `test` op guards only the synchronous part; the server's view sessions get a read-only `db` regardless, and stay the wall.
- **`meta.hosts` is the one approved list.** A source's or an action's `hosts` may only narrow it and describe refuses a host outside it; without its own list a source or an action may reach all of `meta.hosts`. Describe reports the effective list in `source.hosts` or `action.hosts` and adds `"net"` when it is not empty, so the plan's weather example passes the needs check as written. The server enforces the effective list per function.
- **Pictures follow the label kit.** `<Draw>` makes `{ kind: "draw", shapes: [{ d, fill?, stroke?, width? }], label? }` with the kit's caps (16 shapes, 4096 characters, width 0.5 to 32, face tones only), not the `paths`/`tone` shape of 12. `<Figure>` needs `label`, as the kit does.
- **A face has no tap of its own.** Neither the kit nor `widgetdef` has one, so `<Face onTap>` in a module is refused with a hint to put the tap on a `<Button>` or a `<Row>`. The plan's scan widget opens its page from a button. A whole-face tap needs the kit and `widgetdef` first, then the runner.
- **Refs need a slug.** Without a `slug` in the request, props keep their protocol 1 meaning (a function in a prop is dropped) and `useAction` and `<Capture>` fail; there is no `#name` ref, which the server would not parse.
- **Links only where pages are known.** `openPage` fails unless the session read the module's view files and knows its pages; two pages with one route name are refused.
- **Captures run an action of the module.** `<Capture onResult>` takes an `action()` export only, never a text.
- **Every file of a module that declares work is read.** In a module, any `.ts`, `.tsx` or `.mdx` file at the top or in `pages/` (test files aside) that declares a view, a database, a source or an action is read on describe and call.
- **The render lint is narrower and wider.** It skips a `fetch` the file binds itself, warns about writes only on database handles, and checks a `render` or `load` given by name. The plan's lint for actions that need UI but are not `openPage` belongs to the server's deep-link work, which knows what a tap needs.
- **No fuzzing tool here.** Seeded random tests over several seeds stand in for the runner's own checks; the untrusted parser of `open:page:` is the server's and is fuzzed there.

## 14. Vetted packages are bundled here, without a network (2026-12-20)

Amends 9, decided by the agent; the maintainer may revisit. 9 said installs have no use in a session. Widget modules may now use npm packages, off on the server until the owner turns them on, and still nothing is installed here.

- **The server fetches, the image bundles.** Resolving, the vet rules (exact pins, integrity, install scripts, native addons, licences, age, size) and every download are Popcan's (`internal/npmget`). The supervisor gets the files of the packages in a bundle session (frame type 3) and makes one ES module with `Bun.build`; a session has no network, no package manager and no install, as before.
- **A bundle session is the supervisor itself, not the runner.** The runner closes modules before it runs anything and must stay small; `Bun.build` needs the open Bun. The supervisor starts itself with `--start-bundle`, under the same stack limit, Landlock and system call filter as a runner, so the walls are the same for both.
- **Nothing of a package runs while it is bundled.** Macros are refused (Bun refuses them in `node_modules`, and `--no-macros` is set), and a bundle never executes what it reads. A package that imports a closed module (the plan's list, the runner's closed modules, `bun` and `bun:*`), a native addon or WebAssembly over 2 MiB is refused here, so the server hears why; smaller WebAssembly becomes bytes inside the bundle, because a session has nothing to read files with.
- **Imports come from the lock only.** The runner imports exactly the names the server sends in `npm.imports` from the bundle in `npm.code`, the first time the code imports one, after the modules are closed. Every other bare name is refused as before. The runner does not know the lock file itself: the server reads it and sends the names, as it sends the files.
- **Protocol.** `npm` is optional in a request, so the runner's protocol stays 2. A supervisor before this one ignores frame type 3, so the server must pin this image before it asks for bundles.

## 15. Packages are always on, Bun is the only package manager, and npm, npx, pnpm, pnpx and yarn are shims (2026-12-20)

Amends 14, after the maintainer's override D-20b of the widgets plan. 14 said packages are off on the server until the owner turns them on; the server now has no such switch and no approval per package, so a module may always pin packages. What this image does does not change: the server fetches and vets, a bundle session bundles without a network, the runner imports from the bundle only.

- **Shims.** `/usr/local/bin/npm`, `npx`, `pnpm`, `pnpx` and `yarn` are one-line scripts that start `bun /usr/local/lib/agents/shim.js` (`src/shim.ts`), because the image has no shell. Common commands become Bun's: `npm i`, `install` and `add` become `bun add` with names and `bun install` without, `ci` becomes `bun install --frozen-lockfile`, `uninstall`, `remove`, `rm` and `un` become `bun remove`, `run X` and `yarn X` become `bun run X`, `test` becomes `bun test`, and `npx`, `pnpx`, `npm exec`, `pnpm dlx` and `yarn dlx` become `bunx`. Anything else exits with 1 and says to use Bun. Nothing in a session reaches them (sessions start no programs, and there is no network to install from), so they are there for whatever runs tools in this image later.
- **A pin may not name a module of Node or Bun.** Bun keeps its own module for `events`, `buffer`, `ws`, `bun` and the rest of `builtinModules`, and its plugins cannot replace one, so such a pin could never load. The runner refuses such a name in `npm.imports` (`badPath`) and the bundler refuses it as an import; a package of the tree may still carry such a name, since only pins are imported.
- **A bundle request is read in one copy.** The bundle session keeps the chunks of its input and joins them once, so a request near the 32 MiB limit costs its size and not a copy per chunk.

## 16. A second image with a shell for external agents (2026-12-23)

The maintainer asked for a real shell for the agent CLIs Popcan runs, with a light Python. Popcan runs it in a container of its own beside the CLI's (popcan DECISIONS 223); this repository builds what is in it.

- **Not the agents image.** That one is the wall around skills and keeps no shell, no Python and no package manager. `images/shell` starts from the same pinned `oven/bun` Alpine image and adds bash, Python 3 (without ensurepip, IDLE and Tk, and no pip), ripgrep, GNU tar and TypeScript's own compiler from `bun.lock`. No git: the draft is kept by the server. About 170 MB unpacked and 67 MB to download.
- **Same package, tags `shell-*`.** `ghcr.io/popcan-app/agents:shell-main`, `shell-<commit>` and `shell-<version>` come from the same workflow with the same signature and attestation, and Popcan pins the digest. A package of its own would start private, and changing that is the maintainer's to do.
- **Bun's guards are in the image.** `/etc/popcan/.bunfig.toml`, found through `XDG_CONFIG_HOME`: exact versions, `ignoreScripts` (for `trustedDependencies` too), 7 days of release age as Popcan's `npmget`, no telemetry. `image.it.ts` proves the age and the scripts against a registry of its own. A command can still pass other options; what a module may use is decided on the server.
- **`tsc` is on the `PATH`,** so `tsc`, `bunx tsc` and `npx tsc` all run the pinned compiler. Without it `bunx tsc` would fetch the unrelated package `tsc`. `node` is Bun under that name, for programs that ask for it.
- **The shims of 15** are the same `shim.js`.

## 17. The shell's decision in popcan is 225 (2026-12-23)

Corrects 16, which names popcan DECISIONS 223: another change took that number first. Popcan pins the shell image by digest in `settings.ShellImage`.

## 18. `hold` starts what runs in the shell image (2026-12-24)

Amends 16. Popcan guards the host's disk with a watch that samples free space, and `fallocate` takes all of it between two samples: a review took 37 GiB of an ext4 disk in 13 ms (popcan DECISIONS, the entry of the same day).

- **`hold <command>`** installs a system call filter and runs the command at the lowest priority, so that the watch beside it always gets its turn. The filter refuses what takes blocks without writing them: `fallocate`, every `ioctl` of the `X` family (the same call by its XFS names, and extent size hints, with which one byte can take a gigabyte), `io_uring`, which has a `fallocate` of its own, and calls of another architecture. Programs see "not supported" and write as they would on a file system without it.
- **In the image and not in the engine.** A seccomp profile given to the engine replaces its default one, and Podman takes a path on the host where Docker takes the text. A filter a process gives itself works on both, needs no rights and holds for every child.
- **It cannot be caught before its filter.** Until then `hold` is a process of the commands' user that may do anything, and one they left behind could take it over with `ptrace` or `/proc/<pid>/mem`. Its interpreter is a copy of Python that can be run but not read, and the kernel closes such a process to others of the same user.
- **Bun's connections.** Bun 1.4.3 opens up to 64 at once and has no key in `bunfig.toml` for it (`networkConcurrency` was tried and does nothing; only the option `--network-concurrency` works), so Popcan's gateway gives a shell room for them instead.

## 19. What useState answers: three closed taps and the values a view keeps (2026-12-24, amends 12)

Decided by the agent; the maintainer may revisit. The server's side is popcan's decision on `state:` taps.

- **Three taps, all text.** `state:<key>=<json>` sets, `state:<key>?toggle` turns a flag over, `state:<key>?step=<by>&min=&max=` counts from the value the server has at that moment, so two quick presses count twice. 12 had only the first, with any JSON up to 1 KiB. A function as the next value is refused: it would be code.
- **Values are flags, numbers and short words** (64 of `[A-Za-z0-9._-]`), keys at most 32 characters. Every tap then fits the 128 printable characters the kit takes for an action, and a value has one spelling. Lists and free text belong in the module's database.
- **The initial value is required and gives the type.** A kept value of another type is ignored, so a new version that changes the type starts anew.
- **A view answers what it keeps** (`state`, only when it called `useState`), because the server cannot tell from the taps alone: a tab that is not drawn has none. A key a render leaves out is forgotten, so `useState` belongs at the top of a render, as in React; `lint` says so.
- **Still protocol 2.** No request changed its meaning and the new member comes only with a hook whose taps no server took yet.

## 20. No Python in the shell image, and `hold` is a Go program (2026-12-25, amends 16 and 18)

Decided by the maintainer: agents work with JavaScript and TypeScript through Bun. The packages that go with Python are about 38 MB of the unpacked image.

- **`python` and `python3` answer in one line** what to use instead and end with 127, as a command that is not there. Agents try them out of habit, and an answer saves them the search for another way to it.
- **One Go program guards the disk** (`cmd/hold`): `hold <command>` as in 18, with the same filter, and `hold --watch` for the watch over the free space, which Popcan used to bring along as a Python text. It is built in the image's own build with Go pinned by digest, links nothing and needs only `golang.org/x/sys`. A sync runs in a second process: the container ends when the last thread of its main process does, and a thread in a sync cannot be ended.
- **It can be run but not read** (mode 0711), so it needs no copy of an interpreter to be closed to the user's other processes before its filter holds.
- **It fails closed.** A Go program starts with several threads. When a command has used up the container's processes, `hold` may not start any more, and the watch ends when it cannot go on. Popcan then removes the shell and gives the next command a new one; what that command changed is lost.
- **`fuzz` stays off** in `formula.toml`: the program reads its own arguments and what the kernel writes, nothing an agent wrote.

## 21. A page is split by what goes in, in the bundler's own file (2026-12-25, amends 14)

Decided by the agent; the maintainer may revisit. A trial: popcan's side and the numbers are its DECISIONS 278, and nothing is served to visitors yet.

- **Reachability on the source, not tree shaking.** The browser half is written from the declarations the component leads to. A bundler that drops dead code decides the other way round and keeps what it cannot prove dead.
- **Strict where a leak is likely, with the line.** The component may not touch anything that leads to `popcan/public` but a server function. It may not read some members of a literal object, a list or a class, because visitors would get the others too. At the top of the file stand only imports, consts, functions, classes and types, so no statement can change a value behind the split.
- **Not covered:** a private value the component uses as a whole, or gets out of a call or a condition. It is sent; if the server uses it too, its name is in `shared`.
- **The bundler is a file of its own,** `bundler.js`. With the parser inside `supervisor.js` every session of a skill started 3 to 5 ms later, since each one starts from that file.
- **React comes with the request,** as packages do, and is only a dev dependency here, for the tests. The image does not grow by it.
- **No `schedule` yet.** `popcan/public` has `server`, `s`, `bookings` and `defineDatabase`; `bookings` asks the host for a module `calendar`, which no server offers yet.

## 22. Services are skills with other words (2026-12-25)

Decided by the agent; the maintainer may revisit. The server's side is popcan's DECISIONS 291.

- **`tool()` and `schedule()` are a function and a source under other names**, so a service has everything a skill has: tests, lints, checkpoints, the database. `tool: true` in a function's spec and `service` in the meta tell the server.
- **`tool()` is not `server()`.** One is for programs with a key, the other for visitors, and nothing becomes public because of a wrong import: neither module has the other's word.
- **A tool must say what it takes and answers.** Programs read both, and the server checks every answer against `output`.
- **The protocol stays at 2.** Only new fields came.

## 23. Pages for visitors get packages and what a page may do on the server (2026-12-25, amends 21)

Decided by the agent; the maintainer may revisit. The server's side is popcan's DECISIONS 300.

- **`popcan/public` offers only what the server lets a page do**: `ai` without pictures, `kv`, `mail.send`, `sms.send` and `notify`. `mail.search` is not even there, so a mistake shows as a missing function and not as a refusal at a visitor's call.
- **A function that sends needs no `risk` and no `mutates`.** Its needs say it, and the runner adds both.
- **Packages are pinned in `meta.packages`**, written out in the page's one file, and only its browser half may import them.
- **The session says which packages it needs** and is asked again with their files, since only the bundler reads the source. A page without packages is built in one session, as before.
- **The inputs of a finished page are looked at**: every file is the page's or one of a package. What a package takes from elsewhere would reach strangers.
- **A failed call has one of five words** and never more: `input`, `often`, `day`, `later`, `failed`.

## NEXT. Settings of a skill, and codes that leave over the network

Decided by the agent; the maintainer may revisit.

- **`defineSettings` only names the settings.** The server keeps the values and hands them out through `settings.get`, so code cannot write one. A server that has no such module gets the defaults.
- **A setting has the kind of its default**: a text, a number, a switch or a list of texts. `needed` says that nothing works without it.
- **`settings.ref` is a mark, not a value.** A declaration is read once and approved; the value may change every day.
- **`sends` in the lint is narrower than `sinks`.** A sign-in code must not reach `http.fetch`, while a token the site gave out itself has to, so names like `token` do not count there.
- **The protocol stays at 2.** Only new fields came.

## NEXT. A failed test says where it broke (2027-01-01)

Decided by the agent; the maintainer may revisit. The server's side is popcan's DECISIONS 584.

- **An outcome carries `at`, `step` and `checkpoint`**: at most three places in the skill's own files, innermost first, the last step and the last checkpoint that passed. Frames of the runner, of packages and of the server's own helpers are left out.
- **The protocol stays at 2.** Only new fields came, and a server that does not know them drops them.
