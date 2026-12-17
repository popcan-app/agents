import { dirname, extname, join, posix, sep } from "node:path"
import { compileFailure, compileProblems, importsOf, loadable, problemsFrom, sdkNames, writtenAs } from "./compile"
import { expect, test, tests } from "./expect"
import { describeModule, fn, invoke, isView } from "./functions"
import { lockdown } from "./lockdown"
import { mkdirSync, writeFileSync } from "./natives"
import { pageParts, pages, pageTester } from "./pages"
import { cleanPath, resolveEntry, resolveImport } from "./paths"
import { s } from "./schema"
import { components, Databases, declaresViews, jsxRuntime, views, widgetTester } from "./views"
import { type Channel, clip, Failure, failure, type Message, type Outcome, type Request, type WireError } from "./wire"

const PAGES = "popcan/pages"
const SDK = new Set(["popcan", "popcan/test", "popcan/widgets", PAGES, "popcan/jsx-runtime", "popcan/jsx-dev-runtime"])
const FIT = "fit"
const DEVICE_GLOBALS = ["withApp", "switchTo", "atomic"]
const MAX_NAME = 200
const MAX_CHECK_NAME = 80
const MAX_TESTS = 500
const MAX_TEXT = 2000
const HOST_FILE = ".popcan/host.js"

type Done = Omit<Extract<Message, { kind: "done" }>, "kind">
type Exports = Record<string, unknown>

export class Session {
  readonly #wire: Channel
  readonly #req: Request
  readonly #root: string
  #views: string[] = []
  #databases = new Databases(() => undefined)
  #calls = 0
  #lines = 0

  constructor(wire: Channel, req: Request, root: string) {
    this.#wire = wire
    this.#req = req
    this.#root = root
  }

  async run(): Promise<Done> {
    const entry = this.#prepare()
    this.#clock()
    await this.#install()
    const exports = await this.#load(entry)
    const name = this.#req.fn ?? ""
    switch (this.#req.op) {
      case "describe": {
        const all = await this.#withViews(exports)
        return this.#json({ ...describeModule(all), databases: this.#databases.all }) as Done
      }
      case "call": {
        const all = Object.hasOwn(exports, name) ? exports : await this.#withViews(exports)
        return { value: this.#json(await invoke(all, name, this.#req.params ?? "")) }
      }
      default:
        return { outcomes: await this.#tests() }
    }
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
        if (!isView(v) || out[as] === v) continue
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
    if (this.#req.op !== "test") {
      const dir = dirname(entry) === "." ? "" : `${dirname(entry)}/`
      this.#views = names
        .filter((n) => n !== entry && n.startsWith(dir) && declaresViews(n.slice(dir.length), files[n] ?? ""))
        .toSorted()
      for (const name of this.#views) seen.add(name)
    }
    for (const name of seen) {
      const src = files[name] ?? ""
      const problems = compileProblems(name, src)
      if (problems.length > 0) throw compileFailure(name, problems)
      for (const spec of importsOf(name, src)) {
        if (!SDK.has(spec)) seen.add(resolveImport(spec, name, has))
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
    Object.assign(
      sdk,
      views(() => modules.db),
      pages(() => modules.db),
      components,
      {
        testPage: pageTester(() => fit),
        defineDatabase: this.#databases.define,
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
    Bun.plugin({
      name: "popcan",
      setup(build) {
        for (const name of SDK) {
          const all = name === PAGES ? { ...sdk, ...pageParts(components) } : sdk
          const exports = name.startsWith("popcan/jsx-") ? jsxRuntime : { ...all, default: all }
          build.module(name, () => ({ loader: "object", exports }))
        }
      },
    })
    lockdown((level, args) => this.#log(level, args))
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
    this.#spend(`${module}.${name}`)
    return this.#wire.ask({ kind: "host", module, fn: name, args: args.map((a) => this.#json(a)) }).value ?? null
  }

  #log(level: "info" | "warn", args: unknown[]): void {
    if (this.#req.op === "describe" || this.#lines >= this.#req.limits.logLines) return
    this.#lines++
    this.#wire.send({ kind: "log", level, text: clip(args.map(shown).join(" "), MAX_TEXT) })
  }

  #where(): { file: string; line: number } {
    const root = this.#root + sep
    for (const row of (new Error("where").stack ?? "").split("\n")) {
      const at = row.indexOf(root)
      const [, path, line] = at < 0 ? [] : (/^(.+?):(\d+):\d+\)?$/.exec(row.slice(at + root.length)) ?? [])
      const file = path?.replace(/\.mdx\.tsx$/, ".mdx")
      if (file !== undefined && Object.hasOwn(this.#req.files, file)) return { file, line: Number(line) }
    }
    return { file: "", line: 0 }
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
    return this.#wire.ask(m).value ?? null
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
      if (this.#req.op !== "describe") this.#wire.send({ kind: "step", label })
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
      try {
        await t.run({})
      } catch (e) {
        error = clip(errorOf(e).text, MAX_TEXT)
      }
      const millis = Math.trunc(Date.now() - start)
      out.push({ name: clip(t.name, MAX_NAME), ok: error === undefined, error, millis })
    }
    return out
  }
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
