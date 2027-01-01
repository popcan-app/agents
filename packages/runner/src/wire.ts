import { readSync, writeSync } from "./natives"

export const VERSION = 2
export const MIN_VERSION = 1
export const MAX_FRAME = 32 << 20

export type Kind =
  | "compile"
  | "timeout"
  | "capability"
  | "notFound"
  | "script"
  | "tooLarge"
  | "panic"
  | "pending"
  | "badPath"
  | "describe"
  | "mutates"
  | "invalid"
  | "checkpoint"

export type Severity = "error" | "warning"

export type Problem = { file: string; line: number; column: number; severity: Severity; message: string }

export type CheckError = {
  name: string
  kind: string
  expected?: unknown
  observed?: unknown
  hint?: string
  ms?: number
  file?: string
  line?: number
}

export type WireError = {
  text: string
  kinds?: Kind[]
  host?: number
  compile?: { file: string; messages: string[]; problems: Problem[] }
  check?: CheckError
}

export type Limits = { hostCalls: number; valueBytes: number; sourceBytes: number; files: number; logLines: number }

export type LintSpec = {
  functions: { name: string; needs: string[] | null; mutates: boolean }[] | null
  modules: Record<string, Record<string, { need?: string; mutates?: boolean }>> | null
  hosts: string[] | null
  hostArgs: Record<string, number> | null
  packages: Record<string, { arg: number; need: string }> | null
  sources: string[] | null
  sinks: string[] | null
  /** Where a code of a source must not go, while a credential of another name may. */
  sends?: string[] | null
  actions: string[] | null
  strict?: string[] | null
  metaNeeds?: string[] | null
}

export type Request = {
  version: number
  op: "describe" | "call" | "test" | "lint" | "checks" | "analyze"
  files: Record<string, string>
  entry?: string
  fn?: string
  params?: string
  limits: Limits
  modules?: Record<string, string[]>
  js?: Record<string, Record<string, string>>
  now?: boolean
  rand?: boolean
  run?: boolean
  spec?: LintSpec
  slug?: string
  layout?: "skill" | "module"
  npm?: Packages
}

/** A module's vetted packages: the names its lock lets the code import, and the bundle the server made of them. */
export type Packages = { imports: string[]; code: string }

export type Reply = { value?: unknown; number?: number; skip?: boolean; err?: WireError }

export type Place = { file: string; line: number }

/** A failed test also says where in the skill's files it broke, innermost first, and the last step and passed checkpoint. */
export type Outcome = {
  name: string
  ok: boolean
  error?: string
  millis: number
  at?: Place[]
  step?: string
  checkpoint?: string
}

export type FnSpec = {
  name: string
  why: string
  params?: unknown
  returns?: unknown
  needs: string[]
  mutates: boolean
  risk: string[]
  timeoutMs: number
  view?: {
    kind: "widget" | "wallet" | "page"
    sizes: string[]
    id?: string
    /** Steps in minutes, and whether render gets the weather. */
    clock?: number
    weather?: boolean
    ttl?: number
    config?: Record<string, unknown>
    name?: string
    params?: Record<string, string[] | "text">
  }
  source?: {
    every: string
    /** The period in minutes. */
    minutes: number
    around?: string
    window?: "service"
    retry: "transient" | "none"
    hosts: string[]
  }
  action?: { pays: boolean; hosts: string[] }
  tool?: true
}

export type Database = { file: string; migrations: string[]; tables: Record<string, Record<string, string>> }

export type Setting = {
  name: string
  label: string
  kind: "text" | "number" | "switch" | "list"
  default: unknown
  needed?: boolean
}

export type Check = { file: string; line: number; kind: string; name: string; args: Record<string, string> }

export type Message =
  | { kind: "host"; module: string; fn: string; args: unknown[] }
  | { kind: "now" }
  | { kind: "rand" }
  | { kind: "log"; level: "info" | "warn"; text: string }
  | { kind: "step"; label: string }
  | { kind: "checkpoint"; name: string; soft: boolean; opts: unknown; file: string; line: number }
  | { kind: "stepBegin"; label: string }
  | { kind: "stepEnd"; label: string; value?: unknown; failed: boolean }
  | {
      kind: "done"
      value?: unknown
      meta?: unknown
      functions?: FnSpec[]
      databases?: Database[]
      settings?: Setting[]
      outcomes?: Outcome[]
      problems?: Problem[]
      checks?: Check[]
      err?: WireError
    }

export class Failure extends Error {
  readonly wire: WireError

  constructor(wire: WireError) {
    super(wire.text)
    this.wire = wire
  }
}

const TEXT: Record<Kind, string> = {
  compile: "compile error",
  timeout: "time limit reached",
  capability: "capability not granted",
  notFound: "not found",
  script: "script error",
  tooLarge: "limit exceeded",
  panic: "internal failure",
  pending: "promise never settled",
  badPath: "bad module path",
  describe: "host call during describe",
  mutates: "mutating call from a function not marked mutates",
  invalid: "value does not match the schema",
  checkpoint: "checkpoint failed",
}

export function failure(kinds: Kind | Kind[], detail = ""): Failure {
  const list = Array.isArray(kinds) ? kinds : [kinds]
  const text = list.map((k) => `scripthost: ${TEXT[k]}`).join(": ")
  return new Failure({ text: detail === "" ? text : `${text}: ${detail}`, kinds: list })
}

export class Channel {
  readonly #in: number
  readonly #out: number

  constructor(input = 0, output = 1) {
    this.#in = input
    this.#out = output
  }

  #fill(buf: Uint8Array): void {
    for (let n = 0; n < buf.length;) {
      const got = readSync(this.#in, buf, n, buf.length - n, null)
      if (got === 0) process.exit(0)
      n += got
    }
  }

  read<T>(): T {
    const head = new Uint8Array(4)
    this.#fill(head)
    const size = new DataView(head.buffer).getUint32(0)
    if (size > MAX_FRAME) throw failure("panic", "frame")
    const body = new Uint8Array(size)
    this.#fill(body)
    return JSON.parse(new TextDecoder().decode(body)) as T
  }

  send(m: Message): void {
    const body = new TextEncoder().encode(JSON.stringify(m))
    if (body.length > MAX_FRAME) throw failure("tooLarge", m.kind === "done" ? "result" : "arguments")
    const frame = new Uint8Array(4 + body.length)
    new DataView(frame.buffer).setUint32(0, body.length)
    frame.set(body, 4)
    for (let n = 0; n < frame.length;) {
      try {
        n += writeSync(this.#out, frame, n)
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "EAGAIN") throw e
        Bun.sleepSync(1)
      }
    }
  }

  ask(m: Message): Reply {
    this.send(m)
    const r = this.read<Reply>()
    if (r.err) throw new Failure(r.err)
    return r
  }
}

export function clip(s: string, max: number): string {
  return s.length <= max ? s : s.slice(0, max)
}
