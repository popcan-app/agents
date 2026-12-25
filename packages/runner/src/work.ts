import { fn } from "./functions"
import { atWork, working } from "./hooks"
import { failure } from "./wire"

type Bag = Record<string, unknown>
type Fetch = (url: string, opts?: Bag) => unknown

const isBag = (v: unknown): v is Bag => typeof v === "object" && v !== null && !Array.isArray(v)

export const EVERY: Record<string, number> = {
  "10m": 10,
  "15m": 15,
  "30m": 30,
  hourly: 60,
  "2h": 120,
  "6h": 360,
  daily: 1440,
  weekly: 10080,
}
const AROUND = /^([01]\d|2[0-3]):[0-5]\d$/
const HOST = /^(\*\.)?[a-z0-9]([a-z0-9-]{0,62}\.)+[a-z]{2,63}$/
const MAX_HOSTS = 20
export const MAX_SOURCE_BYTES = 256 << 10
const NO_BODY = new Set([101, 204, 205, 304])

const texts = (v: unknown, what: string): string[] => {
  if (v === undefined) return []
  if (!Array.isArray(v) || v.some((x) => typeof x !== "string")) throw new TypeError(`${what} is a list of names`)
  return v as string[]
}

function hostsOf(v: unknown, what: string): string[] {
  const hosts = texts(v, `${what}: hosts`)
  if (hosts.length > MAX_HOSTS) throw new TypeError(`${what}: at most ${MAX_HOSTS} hosts`)
  const bad = hosts.find((h) => !HOST.test(h))
  if (bad !== undefined) throw new TypeError(`${what}: ${bad} is not a host name such as api.example.com`)
  return hosts
}

function needsOf(opts: Bag, hosts: string[], what: string): string[] {
  return [...new Set(["db", ...(hosts.length > 0 ? ["net"] : []), ...texts(opts.needs, `${what}: needs`)])]
}

function every(opts: Bag): Bag {
  const period = opts.every
  if (typeof period !== "string" || EVERY[period] === undefined)
    throw new TypeError(`source needs every, one of ${Object.keys(EVERY).join(", ")}`)
  if (opts.around !== undefined && opts.window !== undefined)
    throw new TypeError("source takes around or window, not both")
  if (opts.around !== undefined) {
    if (typeof opts.around !== "string" || !AROUND.test(opts.around))
      throw new TypeError('source: around is a time such as "07:30"')
    if (period !== "daily" && period !== "weekly") throw new TypeError("source: around goes with daily or weekly")
  }
  if (opts.window !== undefined && opts.window !== "service")
    throw new TypeError('source: window is "service", the upkeep window')
  const retry = opts.retry ?? "transient"
  if (retry !== "transient" && retry !== "none") throw new TypeError('source: retry is "transient" or "none"')
  return {
    every: period,
    minutes: EVERY[period],
    ...(opts.around === undefined ? {} : { around: opts.around }),
    ...(opts.window === undefined ? {} : { window: opts.window }),
    retry,
  }
}

const KEYS = {
  source: new Set(["every", "around", "window", "retry", "hosts", "needs", "why", "timeoutMs", "mutates"]),
  action: new Set(["mutates", "pays", "hosts", "needs", "why", "timeoutMs"]),
}

function options(what: "source" | "action", opts: unknown, impl: unknown): Bag {
  if (!isBag(opts) || typeof impl !== "function") throw new TypeError(`${what} needs options and a function`)
  const odd = Object.keys(opts).find((k) => !KEYS[what].has(k))
  if (odd !== undefined) throw new TypeError(`${what} does not take ${odd}`)
  return opts
}

const common = (opts: Bag, needs: string[]): Bag => ({
  why: typeof opts.why === "string" ? opts.why : "",
  needs,
  ...(opts.timeoutMs === undefined ? {} : { timeoutMs: opts.timeoutMs }),
})

type Context = (params: Bag) => Bag

/** Server work: source and action, given the database the module declared and the request. */
export function work(context: Context): { source: unknown; action: unknown } {
  const source = (opts: unknown, impl: unknown): unknown => {
    const o = options("source", opts, impl)
    if (o.mutates !== undefined && typeof o.mutates !== "boolean")
      throw new TypeError("source: mutates is true or false")
    const hosts = hostsOf(o.hosts, "source")
    const spec = {
      ...common(o, needsOf(o, hosts, "source")),
      mutates: o.mutates === true,
      source: { ...every(o), hosts },
    }
    return fn(spec, async (params) => {
      const data = await working(() => (impl as (c: Bag) => unknown)(context(params as Bag)))
      const text = JSON.stringify(data ?? null)
      if (Buffer.byteLength(text) > MAX_SOURCE_BYTES) throw failure("tooLarge", "source data over 256 KiB")
      return data ?? null
    })
  }
  const action = (opts: unknown, impl: unknown): unknown => {
    const o = options("action", opts, impl)
    if (typeof o.mutates !== "boolean") throw new TypeError("action needs mutates: true or false")
    if (o.pays !== undefined && typeof o.pays !== "boolean") throw new TypeError("action: pays is true or false")
    const hosts = hostsOf(o.hosts, "action")
    const spec = {
      ...common(o, needsOf(o, hosts, "action")),
      mutates: o.mutates,
      ...(o.pays === true ? { risk: ["pays"] } : {}),
      action: { pays: o.pays === true, hosts },
    }
    return fn(spec, (params) =>
      working(() => (impl as (c: Bag, input: unknown) => unknown)(context(params as Bag), (params as Bag).input)),
    )
  }
  return { source, action }
}

function headersOf(v: unknown): Record<string, string> {
  if (v === undefined || v === null) return {}
  if (v instanceof Headers) return Object.fromEntries(v.entries())
  if (Array.isArray(v))
    return Object.fromEntries(v.map((p) => [String((p as unknown[])[0]), String((p as unknown[])[1])]))
  if (isBag(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, String(x)]))
  throw new TypeError("fetch: headers are an object")
}

function bodyOf(v: unknown): string | undefined {
  if (v === undefined || v === null) return undefined
  if (typeof v === "string") return v
  if (v instanceof URLSearchParams) return v.toString()
  throw new TypeError("fetch: the body is text; JSON.stringify an object first")
}

type Answer = { status?: unknown; url?: unknown; headers?: unknown; body?: unknown; encoding?: unknown }

function responseOf(a: Answer, asked: string): Response {
  const status = Number(a.status)
  if (!Number.isInteger(status) || status < 200 || status > 599) throw new TypeError("fetch: the server gave no answer")
  const text = typeof a.body === "string" ? a.body : ""
  const bytes = a.encoding === "base64" ? Buffer.from(text, "base64") : text
  const headers = isBag(a.headers) ? Object.fromEntries(Object.entries(a.headers).map(([k, v]) => [k, String(v)])) : {}
  const res = new Response(NO_BODY.has(status) ? null : bytes, { status, headers })
  Object.defineProperty(res, "url", { value: typeof a.url === "string" ? a.url : asked })
  return res
}

/** fetch for sources, actions, tools, schedules and the server functions of pages: one call of the host's http.fetch, which checks the address, the hosts and the size. */
export function fetchShim(http: () => Fetch | undefined): (input: unknown, init?: unknown) => Promise<Response> {
  return async (input, init) => {
    if (!atWork())
      throw new Error(
        'fetch works in a source, an action, a tool, a schedule or a server function of a page; elsewhere use http from "popcan"',
      )
    const call = http()
    if (call === undefined) throw new Error('fetch needs "net" and the host in meta.hosts')
    const req = input instanceof Request ? input : undefined
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : req?.url
    if (url === undefined) throw new TypeError("fetch takes an address")
    const o = isBag(init) ? init : {}
    const method = typeof o.method === "string" ? o.method.toUpperCase() : (req?.method ?? "GET")
    const headers = { ...headersOf(req?.headers), ...headersOf(o.headers) }
    const body = bodyOf(o.body ?? (req && req.body !== null ? await req.text() : undefined))
    const opts: Bag = {
      ...(method === "GET" ? {} : { method }),
      ...(Object.keys(headers).length === 0 ? {} : { headers }),
      ...(body === undefined ? {} : { body }),
      ...(o.key === undefined ? {} : { key: o.key }),
    }
    return responseOf(call(url, opts) as Answer, url)
  }
}
