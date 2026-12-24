import { exportName, specOf } from "./functions"

type Bag = Record<string, unknown>
export type StateValue = boolean | number | string
export type States = Map<string, StateValue>
export type Params = Record<string, string[] | "text">

export type Frame = {
  db: unknown
  config: Bag
  clock?: unknown
  weather?: unknown
  sources: Bag
  state: Bag
  declared?: States
}

const KEY = /^[A-Za-z0-9._-]{1,64}$/
const PARAM = /^[a-z][A-Za-z0-9_]{0,31}$/
const SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/
const PAGE = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,63}$/
const MAX_PARAMS = 8
const MAX_CHOICES = 32
const STATE_KEY = /^[A-Za-z][A-Za-z0-9_-]{0,31}$/
const STATE_TEXT = /^[A-Za-z0-9._-]{0,64}$/
const MAX_STATES = 16
const MAX_NUMBER = 1e15

const isBag = (v: unknown): v is Bag => typeof v === "object" && v !== null && !Array.isArray(v)

let frame: Frame | undefined
let work = 0
let viewed = false
const place: { slug?: string; pages?: Map<string, Params | undefined> } = {}

/** Where the files belong: the slug that refs and links start with, and the pages the module declares. */
export function locate(slug: string | undefined, pages?: Map<string, Params | undefined>): void {
  if (slug !== undefined && !SLUG.test(slug)) throw new TypeError("the module's slug is not lowercase words")
  place.slug = slug
  place.pages = pages
}

/** Whether the server said whose files these are; without it props keep their old meaning. */
export const slugged = (): boolean => place.slug !== undefined

/** Whether a render or a page's load runs now, or ran in this session: from then on it reads and nothing else. */
export const pure = (): boolean => frame !== undefined || viewed

/** A session that calls a view stays read-only to its end, so work a render leaves behind cannot write or fetch. */
export function onlyViews(): void {
  viewed = true
}

/** Whether a source or an action runs now, and so may fetch. */
export const atWork = (): boolean => work > 0 && frame === undefined

export async function rendering<T>(f: Frame, run: () => T | Promise<T>): Promise<T> {
  const before = frame
  frame = f
  try {
    return await run()
  } finally {
    frame = before
  }
}

export async function working<T>(run: () => T | Promise<T>): Promise<T> {
  work++
  try {
    return await run()
  } finally {
    work--
  }
}

export function frameOf(params: unknown, db: unknown, config: Bag, declared?: States): Frame {
  const p = isBag(params) ? params : {}
  return {
    db,
    config,
    ...(p.clock === undefined ? {} : { clock: p.clock }),
    ...(p.weather === undefined ? {} : { weather: p.weather }),
    sources: isBag(p.sources) ? p.sources : {},
    state: isBag(p.state) ? p.state : {},
    ...(declared === undefined ? {} : { declared }),
  }
}

function current(hook: string): Frame {
  if (frame === undefined) throw new TypeError(`${hook} works only inside render`)
  return frame
}

export type Loaded = { data: unknown; updatedAt?: number | string; stale: boolean; error?: string }

export function useSource(src: unknown): Loaded {
  const f = current("useSource")
  if (specOf(src)?.source === undefined) throw new TypeError("useSource takes a source made with source()")
  const name = exportName(src)
  if (name === undefined) throw new TypeError("useSource: export the source, so the server can run it")
  const got = f.sources[name]
  const s = isBag(got) ? got : {}
  const at = typeof s.updatedAt === "number" || typeof s.updatedAt === "string" ? { updatedAt: s.updatedAt } : {}
  return {
    data: s.data ?? undefined,
    ...at,
    stale: s.stale === true,
    ...(typeof s.error === "string" ? { error: s.error } : {}),
  }
}

type Handle = { query: (sql: string, params?: unknown[]) => unknown }

function rowsOf(result: unknown): Bag[] {
  if (Array.isArray(result)) return result.filter(isBag)
  if (!isBag(result) || !Array.isArray(result.columns) || !Array.isArray(result.rows)) return []
  const columns = result.columns.map(String)
  return result.rows.map((r) =>
    Object.fromEntries(columns.map((c, i) => [c, Array.isArray(r) ? (r[i] as unknown) : undefined])),
  )
}

export function useRows(a: unknown, b?: unknown, c?: unknown): Bag[] {
  const f = current("useRows")
  const [db, sql, args] = typeof a === "string" ? [f.db, a, b] : [a, b, c]
  if (typeof sql !== "string") throw new TypeError("useRows takes SQL text, after the database if you name one")
  if (args !== undefined && !Array.isArray(args)) throw new TypeError("useRows: the arguments are a list")
  if (!isBag(db) || typeof (db as Handle).query !== "function")
    throw new TypeError("useRows: there is no database here; declare one with defineDatabase")
  return rowsOf((db as Handle).query(sql, args))
}

export const useRow = (a: unknown, b?: unknown, c?: unknown): Bag | undefined => useRows(a, b, c)[0]

export const useConfig = (): Bag => current("useConfig").config

export function useClock(): unknown {
  const f = current("useClock")
  if (f.clock === undefined) throw new TypeError('useClock needs dependsOn: { clock: "5m" } in the view')
  return f.clock
}

export function useWeather(): unknown {
  const f = current("useWeather")
  if (f.weather === undefined) throw new TypeError("useWeather needs dependsOn: { weather: true } in the view")
  return f.weather
}

const SETTER = Symbol("popcan.setter")

function stateValue(v: unknown, what: string): StateValue {
  const fits =
    typeof v === "boolean" ||
    (typeof v === "number" && Math.abs(v) <= MAX_NUMBER) ||
    (typeof v === "string" && STATE_TEXT.test(v))
  if (!fits)
    throw new TypeError(
      `${what} is true or false, a number up to 1e15, or up to 64 letters, digits, dots, dashes and underscores`,
    )
  return v
}

function stepOf(key: string, by: unknown, bounds: unknown): string {
  if (bounds !== undefined && !isBag(bounds)) throw new TypeError("useState: step takes the step and { min, max }")
  const { min, max, ...rest } = bounds ?? {}
  const odd = Object.keys(rest)[0]
  if (odd !== undefined) throw new TypeError(`useState: step takes min and max, not ${odd}`)
  const given = Object.entries({ step: by, min, max }).filter(([k, v]) => k === "step" || v !== undefined)
  for (const [k, v] of given)
    if (typeof v !== "number" || !(Math.abs(v) <= MAX_NUMBER))
      throw new TypeError(`useState: ${k} of a step is a number up to 1e15`)
  if (by === 0) throw new TypeError("useState: a step of 0 changes nothing")
  if (min !== undefined && max !== undefined && Number(min) >= Number(max))
    throw new TypeError("useState: min of a step is under its max")
  return `state:${key}?${given.map(([k, v]) => `${k}=${JSON.stringify(v)}`).join("&")}`
}

/**
 * A value the server keeps for this widget, or for this page and its params. Every way to change it answers the text of
 * a tap, never a call.
 */
export function useState(key: unknown, initial?: unknown): [unknown, unknown] {
  const f = current("useState")
  if (f.declared === undefined) throw new TypeError("useState works in a widget or a page, not in the Wallet")
  if (typeof key !== "string" || !STATE_KEY.test(key))
    throw new TypeError(
      "useState needs a key: a letter, then up to 31 letters, digits, dashes and underscores; the server keeps the value under it",
    )
  const first = stateValue(initial, `useState: the initial value of ${key}`)
  if (f.declared.has(key) && f.declared.get(key) !== first)
    throw new TypeError(`useState: ${key} is used twice with different initial values`)
  f.declared.set(key, first)
  if (f.declared.size > MAX_STATES)
    throw new TypeError(`useState: a widget or a page keeps at most ${MAX_STATES} values`)
  const kept = Object.hasOwn(f.state, key) ? f.state[key] : undefined
  const set = (next: unknown): string => {
    if (typeof next === "function")
      throw new TypeError(
        `useState: ${key} is set to a value; to count from the value on the server use step or toggle`,
      )
    if (typeof stateValue(next, `useState: ${key}`) !== typeof first)
      throw new TypeError(`useState: ${key} is a ${typeof first}, as its initial value is`)
    return `state:${key}=${JSON.stringify(next)}`
  }
  const ways =
    typeof first === "boolean"
      ? { toggle: () => `state:${key}?toggle` }
      : typeof first === "number"
        ? { step: (by: unknown = 1, bounds?: unknown) => stepOf(key, by, bounds) }
        : {}
  return [typeof kept === typeof first ? kept : first, Object.assign(set, ways, { [SETTER]: true })]
}

/** What a view adds to its answer: the values it keeps, by key, with their initial ones. */
export const statesOf = (declared: States): Bag => (declared.size === 0 ? {} : { state: Object.fromEntries(declared) })

/** The ref a tap calls: slug#name. */
export function refOf(v: unknown, what: string): string {
  if (place.slug === undefined) throw new TypeError(`${what} needs the slug of the module; the server sent none`)
  const spec = specOf(v)
  if (spec === undefined || spec.view !== undefined || spec.source !== undefined)
    throw new TypeError(`${what} takes an action or a function made with fn`)
  const name = exportName(v)
  if (name === undefined) throw new TypeError(`${what}: export the action, so a tap can call it`)
  return `${place.slug}#${name}`
}

export const useAction = (v: unknown): string => refOf(v, "useAction")

/** What a tap does: a ref, a link from openPage or a setter, or a text the server checks. */
export function tapOf(v: unknown, what: string): string {
  if (typeof v === "string") return v
  if (typeof v === "function" && specOf(v) === undefined)
    throw new TypeError(
      SETTER in v
        ? `${what}: call the setter with the next value, as in action={setOpen(!open)}`
        : `${what}: a tap is data, not a function; give it an action, openPage(…) or a setter of useState already called`,
    )
  return refOf(v, what)
}

/** What a capture runs: an action of this module, never a text. */
export function actionOf(v: unknown, what: string): string {
  if (typeof v !== "function" || specOf(v)?.action === undefined)
    throw new TypeError(`${what} takes an action of this module made with action()`)
  return refOf(v, what)
}

function checkParams(params: Params | undefined, given: Bag, page: string): void {
  for (const [k, v] of Object.entries(given)) {
    const allowed = params?.[k]
    if (allowed === undefined) throw new TypeError(`the page ${page} has no param ${k}`)
    if (allowed !== "text" && !allowed.includes(String(v)))
      throw new TypeError(`the page ${page} takes ${k} as one of ${allowed.join(", ")}`)
  }
}

function paramValue(k: string, v: unknown): string {
  const s = typeof v === "number" && Number.isFinite(v) ? String(v) : v
  if (typeof s !== "string" || !KEY.test(s))
    throw new TypeError(`openPage: ${k} is 1 to 64 letters, digits, dots, dashes or underscores`)
  return s
}

/** A link to a page of this module: open:page:<slug>/<name>?k=v. Never a web address. */
export function openPage(name: unknown, params?: unknown): string {
  if (typeof name !== "string" || !PAGE.test(name)) throw new TypeError("openPage needs the name of a page")
  if (place.slug === undefined) throw new TypeError("openPage works in widget modules and skills only")
  if (params !== undefined && !isBag(params)) throw new TypeError("openPage: params is an object")
  const given = Object.fromEntries(Object.entries(params ?? {}).filter(([, v]) => v !== undefined && v !== null))
  const keys = Object.keys(given)
  if (keys.length > MAX_PARAMS) throw new TypeError(`openPage takes at most ${MAX_PARAMS} params`)
  const query = keys.toSorted().map((k) => {
    if (!PARAM.test(k)) throw new TypeError(`openPage: ${k} is not a param name`)
    return `${k}=${paramValue(k, given[k])}`
  })
  if (place.pages === undefined)
    throw new TypeError("openPage works in a render of a widget module's widget or page, where its pages are known")
  if (!place.pages.has(name)) throw new TypeError(`openPage: this module has no page named ${name}`)
  checkParams(place.pages.get(name), given, name)
  return `open:page:${place.slug}/${name}${query.length > 0 ? `?${query.join("&")}` : ""}`
}

/** A page's params: each a list of the values it takes, or "text" for any short value. */
export function paramsOf(v: unknown): Params | undefined {
  if (v === undefined) return undefined
  if (!isBag(v)) throw new TypeError('definePage: params is an object, such as { mode: ["document", "qr"] }')
  const keys = Object.keys(v)
  if (keys.length > MAX_PARAMS) throw new TypeError(`definePage takes at most ${MAX_PARAMS} params`)
  const out: Params = {}
  for (const k of keys) {
    if (!PARAM.test(k)) throw new TypeError(`definePage: ${k} is not a param name`)
    const list = v[k]
    if (list === "text") {
      out[k] = "text"
      continue
    }
    if (
      !Array.isArray(list) ||
      list.length === 0 ||
      list.length > MAX_CHOICES ||
      list.some((x) => typeof x !== "string" || !KEY.test(x))
    )
      throw new TypeError(`definePage: ${k} is "text" or a list of up to ${MAX_CHOICES} short values`)
    out[k] = [...new Set(list as string[])]
  }
  return out
}

/** The params a page was opened with, checked against what it declares. */
export function pageParams(declared: Params | undefined, given: unknown, page: string): Record<string, string> {
  if (given === undefined || given === null) return {}
  if (!isBag(given)) throw new TypeError("the params of a page are an object")
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(given)) out[k] = paramValue(k, v)
  checkParams(declared, out, page)
  return out
}

export const hooks = {
  useSource,
  useRows,
  useRow,
  useConfig,
  useClock,
  useWeather,
  useState,
  useAction,
  openPage,
}
