import { dirname, extname, join, posix, sep } from "node:path"
import { compileFailure, compileProblems, importsOf, loadable, problemsFrom, sdkNames, writtenAs } from "./compile"
import { expect, test, tests } from "./expect"
import { describeModule, exportName, fn, invoke, isView, isWork, nameAll, specOf } from "./functions"
import { hooks, locate, onlyViews, type Params, pure } from "./hooks"
import { lockdown } from "./lockdown"
import { builtinModules, mkdirSync, writeFileSync } from "./natives"
import { pageComponents, pageParts, pages, pageTester } from "./pages"
import { cleanPath, resolveEntry, resolveImport } from "./paths"
import { publicParts } from "./public"
import { s } from "./schema"
import { metaOfService, serviceParts } from "./service"
import { Settings } from "./settings"
import { components, Databases, declaresViews, isBag, jsxRuntime, views, widgetTester } from "./views"
import { fetchShim, work } from "./work"
import {
  type Channel,
  clip,
  Failure,
  failure,
  type Message,
  type Outcome,
  type Place,
  type Request,
  type WireError,
} from "./wire"

const PAGES = "popcan/pages"
const WIDGETS = "popcan/widgets"
const PUBLIC = "popcan/public"
const SERVICE = "popcan/service"
const SDK = new Set([
  "popcan",
  PUBLIC,
  SERVICE,
  "popcan/test",
  WIDGETS,
  PAGES,
  "popcan/jsx-runtime",
  "popcan/jsx-dev-runtime",
])
const FIT = "fit"
const DEVICE_GLOBALS = ["withApp", "switchTo", "atomic"]
const MAX_NAME = 200
const MAX_CHECK_NAME = 80
const MAX_TESTS = 500
const MAX_PLACES = 3
const MAX_TEXT = 2000
const HOST_FILE = ".popcan/host.js"
const NPM_FILE = ".popcan/npm.js"
const MAX_NPM = 4 << 20
const NPM_NAME = /^(@[a-z0-9~-][a-z0-9._~-]*\/)?[a-z0-9~-][a-z0-9._~-]*$/
const INDEX = ["index.tsx", "index.ts"]
const BUILTIN = new Set(["bun", ...builtinModules.map((m) => m.replace(/^node:/, ""))])
const WRITES = new Set(["db.exec", "db.batch"])

type Done = Omit<Extract<Message, { kind: "done" }>, "kind">
type Exports = Record<string, unknown>

export class Session {
  readonly #wire: Channel
  readonly #req: Request
  readonly #root: string
  #views: string[] = []
  #index: string | undefined
  #databases = new Databases(() => undefined)
  #settings = new Settings(() => undefined)
  #reached: { step?: string; checkpoint?: string } = {}
  #calls = 0
  #lines = 0
  readonly #npm: ReadonlySet<string>

  constructor(wire: Channel, req: Request, root: string) {
    this.#wire = wire
    this.#req = req
    this.#root = root
    this.#npm = packages(req)
  }

  async run(): Promise<Done> {
    const entry = this.#prepare()
    this.#clock()
    await this.#install()
    const exports = this.#own(await this.#load(entry))
    const name = this.#req.fn ?? ""
    switch (this.#req.op) {
      case "describe": {
        const all = await this.#all(exports)
        return this.#json({
          ...describeModule(all),
          databases: this.#databases.all,
          settings: this.#settings.all,
        }) as Done
      }
      case "call": {
        const all = Object.hasOwn(exports, name) && !this.#module ? this.#placed(exports) : await this.#all(exports)
        if (Object.hasOwn(all, name) && isView(all[name])) onlyViews()
        return { value: this.#json(await invoke(all, name, this.#req.params ?? "")) }
      }
      default:
        if (this.#index === undefined) this.#placed(exports)
        else await this.#all(this.#own(await this.#load(this.#index)))
        return { outcomes: await this.#tests() }
    }
  }

  get #module(): boolean {
    return this.#req.layout === "module"
  }

  /** A service's default export is its meta. A module's index exports its widget as default; it is called by its kind. */
  #own(exports: Exports): Exports {
    const service = metaOfService(exports)
    if (service !== undefined) return service
    const kind = (specOf(exports.default)?.view as { kind?: string } | undefined)?.kind
    if (!this.#module || kind === undefined) return exports
    const { default: main, ...rest } = exports
    if (Object.hasOwn(rest, kind)) throw failure("script", `two exports are named ${kind}`)
    return { ...rest, [kind]: main }
  }

  #placed(all: Exports): Exports {
    nameAll(all)
    locate(this.#req.slug)
    return all
  }

  async #all(exports: Exports): Promise<Exports> {
    const all = await this.#withViews(exports)
    nameAll(all)
    const named = new Map<string, Params | undefined>()
    for (const v of Object.values(all)) {
      const view = specOf(v)?.view as { kind?: string; name?: string; params?: Params } | undefined
      if (view?.kind !== "page") continue
      const route = view.name ?? (exportName(v) ?? "").replace(/^page_/, "")
      if (named.has(route)) throw failure("script", `two pages are named ${clip(route, MAX_NAME)}`)
      named.set(route, view.params)
    }
    locate(this.#req.slug, named)
    return all
  }

  async #load(file: string): Promise<Exports> {
    return (await import(join(this.#root, writtenAs(file))).catch((e: unknown) => {
      throw e instanceof AggregateError || (e as Error)?.name === "BuildMessage"
        ? compileFailure(file, problemsFrom(file, e))
        : e
    })) as Exports
  }

  /** The exports of the entry with the views of the files beside it. */
  async #withViews(exports: Exports): Promise<Exports> {
    const out: Exports = { ...exports }
    for (const file of this.#views) {
      for (const [name, v] of Object.entries(await this.#load(file))) {
        const base = posix.basename(file, extname(file)).replaceAll(/\W/g, "_")
        const as = name !== "default" ? name : extname(file) === ".mdx" ? `page_${base}` : base
        if (!(isView(v) || isWork(v)) || out[as] === v) continue
        if (Object.hasOwn(out, as)) throw failure("script", `two exports are named ${clip(as, MAX_NAME)}`)
        out[as] = v
      }
    }
    return out
  }

  #prepare(): string {
    const { files, limits } = this.#req
    const names = Object.keys(files)
    if (names.length > limits.files) throw failure("tooLarge", "too many files")
    for (const name of names) {
      cleanPath(name)
      if (Buffer.byteLength(files[name] ?? "") > limits.sourceBytes) throw failure("tooLarge", "file too large")
    }
    const has = (name: string): boolean => Object.hasOwn(files, name)
    const entry = resolveEntry(this.#req.entry ?? "", has)
    const seen = new Set([entry])
    if (this.#module && this.#req.op === "test") this.#index = INDEX.find((n) => n !== entry && has(n))
    if (this.#index !== undefined) seen.add(this.#index)
    if (this.#req.op !== "test" || this.#index !== undefined) {
      const dir = dirname(entry) === "." ? "" : `${dirname(entry)}/`
      this.#views = names
        .filter(
          (n) => n !== entry && n.startsWith(dir) && declaresViews(n.slice(dir.length), files[n] ?? "", this.#module),
        )
        .toSorted()
      for (const name of this.#views) seen.add(name)
    }
    for (const name of seen) {
      const src = files[name] ?? ""
      const problems = compileProblems(name, src)
      if (problems.length > 0) throw compileFailure(name, problems)
      for (const spec of importsOf(name, src)) {
        if (!SDK.has(spec) && !this.#npm.has(spec)) seen.add(resolveImport(spec, name, has))
      }
    }
    for (const name of seen) this.#write(writtenAs(name), loadable(name, files[name] ?? ""))
    return entry
  }

  #write(name: string, src: string): void {
    const path = join(this.#root, name)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, src)
  }

  #clock(): void {
    const { now, rand } = this.#req
    const read = (): number => (now ? (this.#wire.ask({ kind: "now" }).number ?? 0) : 0)
    globalThis.Date = new Proxy(Date, {
      construct: (target, args, self) => Reflect.construct(target, args.length === 0 ? [read()] : args, self) as object,
      apply: (target) => new target(read()).toString(),
      get: (target, key) => (key === "now" ? read : Reflect.get(target, key)),
    })
    Math.random = () => (rand ? (this.#wire.ask({ kind: "rand" }).number ?? 0) : 0)
  }

  async #install(): Promise<void> {
    const sdk: Exports = { fn, s, test, expect }
    sdk.log = (...args: unknown[]) => this.#log("info", args)
    sdk.warn = (...args: unknown[]) => this.#log("warn", args)
    const checkpoint = (name: unknown, opts?: unknown): unknown => this.#checkpoint(name, opts, false)
    checkpoint.soft = (name: unknown, opts?: unknown): unknown => this.#checkpoint(name, opts, true)
    const globals: Exports = { step: this.#stepper(), checkpoint, assert: this.#assert.bind(this) }
    const { [FIT]: fit, ...modules } = await this.#modules()
    this.#databases = new Databases(() => modules.db as never)
    this.#settings = new Settings(() => modules.settings)
    const primary = (): unknown => this.#databases.primary()
    const context = (params: Record<string, unknown>): Record<string, unknown> => ({
      db: primary() ?? modules.db,
      config: isBag(params.config) ? params.config : {},
    })
    Object.assign(
      sdk,
      views(() => modules.db, primary),
      pages(() => modules.db, primary),
      work(context),
      hooks,
      components,
      {
        testPage: pageTester(() => fit),
        defineDatabase: this.#databases.define,
        defineSettings: this.#settings.define,
        testWidget: widgetTester(() => fit),
      },
    )
    for (const key of DEVICE_GLOBALS) {
      const f = modules.devices?.[key]
      if (f !== undefined) globals[key] = f
    }
    for (const name of Object.values(this.#req.files).flatMap(sdkNames)) {
      if (/^[\w$]+$/.test(name)) sdk[name] ??= undefined
    }
    Object.assign(sdk, modules, globals)
    Object.assign(globalThis, globals)
    const service = { ...sdk, ...serviceParts(sdk.source as Parameters<typeof serviceParts>[0]) }
    const pageServer = { ...publicParts(modules), defineDatabase: this.#databases.define }
    Bun.plugin({
      name: "popcan",
      setup(build) {
        for (const name of SDK) {
          const all =
            name === PAGES
              ? { ...sdk, ...pageParts(components) }
              : name === WIDGETS
                ? { ...sdk, ...pageComponents }
                : name === PUBLIC
                  ? pageServer
                  : name === SERVICE
                    ? service
                    : sdk
          const exports = name.startsWith("popcan/jsx-") ? jsxRuntime : { ...all, default: all }
          build.module(name, () => ({ loader: "object", exports }))
        }
      },
    })
    this.#packages()
    const http = modules.http?.fetch as ((url: string, opts?: unknown) => unknown) | undefined
    lockdown(
      (level, args) => this.#log(level, args),
      fetchShim(() => http),
    )
  }

  /** Each import of the lock reads its namespace from the bundle, which is first loaded when the code imports it, after lockdown. */
  #packages(): void {
    if (this.#npm.size === 0) return
    this.#write(NPM_FILE, this.#req.npm?.code ?? "")
    const file = join(this.#root, NPM_FILE)
    let all: Promise<Record<string, Exports>> | undefined
    const load = (): Promise<Record<string, Exports>> =>
      (all ??= import(file).then((m: { default?: Record<string, Exports> }) => m.default ?? {}))
    const names = this.#npm
    Bun.plugin({
      name: "popcan-npm",
      setup(build) {
        for (const name of names) {
          build.module(name, async () => {
            const exports = (await load())[name]
            if (exports === undefined) throw failure("notFound", `the bundle has no ${clip(name, MAX_NAME)}`)
            return { loader: "object", exports }
          })
        }
      },
    })
  }

  async #modules(): Promise<Record<string, Exports>> {
    const out: Record<string, Exports> = {}
    for (const [module, names] of Object.entries(this.#req.modules ?? {})) {
      out[module] = Object.fromEntries(
        names.map((name) => [name, (...args: unknown[]) => this.#host(module, name, args)]),
      )
    }
    const js = Object.entries(this.#req.js ?? {})
    if (js.length > 0) {
      const body = js.map(([module, fns]) => {
        const entries = Object.entries(fns).map(([name, src]) => `${JSON.stringify(name)}: (${src})`)
        return `${JSON.stringify(module)}: { ${entries.join(",\n")} }`
      })
      this.#write(HOST_FILE, `export default { ${body.join(",\n")} }\n`)
      const trusted = (await import(join(this.#root, HOST_FILE))) as {
        default: Record<string, Record<string, () => unknown>>
      }
      for (const [module, fns] of Object.entries(trusted.default)) {
        const target = (out[module] ??= {})
        for (const [name, f] of Object.entries(fns)) target[name] = f.bind(target)
      }
    }
    return out
  }

  #spend(what: string): void {
    if (this.#req.op === "describe") throw failure("describe", what)
    this.#calls++
    if (this.#calls > this.#req.limits.hostCalls) throw failure("tooLarge", "host calls")
  }

  #json(v: unknown): unknown {
    const text = JSON.stringify(v)
    if (text === undefined) return null
    if (Buffer.byteLength(text) > this.#req.limits.valueBytes) throw failure("tooLarge", "value too large")
    return JSON.parse(text) as unknown
  }

  #host(module: string, name: string, args: unknown[]): unknown {
    if (pure() && (module === "http" || WRITES.has(`${module}.${name}`)))
      throw failure("capability", `a render only reads; ${module}.${name} belongs in a source or an action`)
    this.#spend(`${module}.${name}`)
    return this.#wire.ask({ kind: "host", module, fn: name, args: args.map((a) => this.#json(a)) }).value ?? null
  }

  #log(level: "info" | "warn", args: unknown[]): void {
    if (this.#req.op === "describe" || this.#lines >= this.#req.limits.logLines) return
    this.#lines++
    this.#wire.send({ kind: "log", level, text: clip(args.map(shown).join(" "), MAX_TEXT) })
  }

  #places(stack: string, most: number): Place[] {
    const root = this.#root + sep
    const out: Place[] = []
    for (const row of stack.split("\n")) {
      const at = row.indexOf(root)
      const [, path, line] = at < 0 ? [] : (/^(.+?):(\d+):\d+\)?$/.exec(row.slice(at + root.length)) ?? [])
      const file = path?.replace(/\.mdx\.tsx$/, ".mdx")
      if (file !== undefined && Object.hasOwn(this.#req.files, file)) out.push({ file, line: Number(line) })
      if (out.length === most) break
    }
    return out
  }

  #where(): Place {
    return this.#places(new Error("where").stack ?? "", 1)[0] ?? { file: "", line: 0 }
  }

  #checkpoint(name: unknown, opts: unknown, soft: boolean): unknown {
    this.#spend("checkpoint")
    if (!this.#req.run) throw failure("script", "checkpoints are not available here")
    const at = this.#where()
    const m: Message = {
      kind: "checkpoint",
      name: clip(String(name), MAX_CHECK_NAME),
      soft,
      opts: this.#json(opts),
      ...at,
    }
    const passed = this.#wire.ask(m).value ?? null
    if (passed !== null) this.#reached.checkpoint = clip(String(name), MAX_CHECK_NAME)
    return passed
  }

  #assert(name: unknown, ok: unknown, data?: unknown): void {
    if (ok) return
    const check = { name: clip(String(name), MAX_CHECK_NAME), kind: "assert", ...this.#where() }
    const observed = JSON.stringify(data)
    const text = `scripthost: checkpoint ${JSON.stringify(check.name)} failed: assert at ${check.file}:${check.line}`
    const extra = observed === undefined || observed === "null" || observed.length > 4096 ? {} : { observed: data }
    throw new Failure({ text, kinds: ["checkpoint", "script"], check: { ...check, ...extra } })
  }

  #stepper(): (name: unknown, f?: () => unknown) => unknown {
    let depth = 0
    const end = (label: string, failed: boolean, v?: unknown): void => {
      if (!this.#req.run) return
      let value: unknown
      try {
        value = failed ? undefined : this.#json(v)
      } catch {
        value = undefined
      }
      this.#wire.send({ kind: "stepEnd", label, value, failed })
    }
    return (name, f) => {
      const label = clip(String(name), MAX_NAME)
      if (this.#req.op !== "describe") {
        this.#wire.send({ kind: "step", label })
        this.#reached.step = label
      }
      if (typeof f !== "function") return undefined
      if (this.#req.op === "describe") throw failure("describe", "step")
      const top = depth === 0
      if (top && this.#req.run) {
        const plan = this.#wire.ask({ kind: "stepBegin", label })
        if (plan.skip) return plan.value ?? null
      }
      depth++
      const settle = (failed: boolean, v?: unknown): void => {
        depth--
        if (top) end(label, failed, v)
      }
      let r: unknown
      try {
        r = f()
      } catch (e) {
        settle(true)
        throw e
      }
      if (typeof (r as PromiseLike<unknown> | null)?.then !== "function") {
        settle(false, r)
        return r
      }
      return (async () => {
        try {
          const v = await r
          settle(false, v)
          return v
        } catch (e) {
          settle(true)
          throw e
        }
      })()
    }
  }

  async #tests(): Promise<Outcome[]> {
    const out: Outcome[] = []
    for (const t of tests.slice(0, MAX_TESTS)) {
      const start = Date.now()
      let error: string | undefined
      let where: Partial<Outcome> = {}
      this.#reached = {}
      try {
        await t.run({})
      } catch (e) {
        error = clip(errorOf(e).text, MAX_TEXT)
        where = { at: this.#places(stackOf(e), MAX_PLACES), ...this.#reached }
      }
      const millis = Math.trunc(Date.now() - start)
      out.push({ name: clip(t.name, MAX_NAME), ok: error === undefined, error, millis, ...where })
    }
    return out
  }
}

function packages(req: Request): ReadonlySet<string> {
  const npm = req.npm
  if (npm === undefined) return new Set()
  if (!Array.isArray(npm.imports) || typeof npm.code !== "string" || Buffer.byteLength(npm.code) > MAX_NPM)
    throw failure("tooLarge", "packages")
  const names = new Set(npm.imports)
  for (const name of names) {
    if (
      typeof name !== "string" ||
      name.length > 214 ||
      !NPM_NAME.test(name) ||
      SDK.has(name) ||
      name.startsWith("popcan")
    )
      throw failure("badPath", "package name")
    if (BUILTIN.has(name)) throw failure("badPath", `${name} is a module of Node or Bun, not a package`)
  }
  return names
}

function shown(v: unknown): string {
  if (typeof v === "object" && v !== null && !(v instanceof Error)) {
    try {
      return JSON.stringify(v) ?? "undefined"
    } catch {
      return "[object]"
    }
  }
  return String(v)
}

function stackOf(e: unknown): string {
  try {
    const stack: unknown = (e as Error | null)?.stack
    return typeof stack === "string" ? stack : ""
  } catch {
    return ""
  }
}

export function errorOf(e: unknown): WireError {
  if (e instanceof Failure) return e.wire
  if (e instanceof RangeError && /call stack/i.test(e.message)) return failure("tooLarge", "call stack").wire
  if (e instanceof Error && /out of memory/i.test(e.message)) return failure("tooLarge", "memory").wire
  let text: string
  try {
    text = String((e as { message?: unknown } | null)?.message ?? e)
  } catch {
    text = "unknown error"
  }
  if (/^export '.+' not found in '/.test(text)) text += "; re-export a type with: export type { ... } from"
  return failure("script", clip(text, MAX_TEXT)).wire
}
