import { hostAllowed } from "./hosts"
import type { View } from "./views"
import { failure, type FnSpec } from "./wire"

const SPEC = Symbol("popcan.fn")

type Impl = (params: unknown) => unknown
type Marked = Impl & { [SPEC]: Record<string, unknown> }

export function fn(spec: Record<string, unknown> | Impl, impl?: Impl): Marked {
  const run = typeof spec === "function" ? spec : impl
  if (typeof run !== "function") throw new TypeError("fn needs an implementation")
  const call = (params: unknown): unknown => run(params === undefined ? {} : params)
  return Object.defineProperty(call, SPEC, { value: typeof spec === "function" ? {} : spec }) as Marked
}

function isMarked(v: unknown): v is Marked {
  return typeof v === "function" && SPEC in v
}

export function isView(v: unknown): boolean {
  return isMarked(v) && v[SPEC].view !== undefined
}

/** A source or an action: server work a module exports beside its views. */
export function isWork(v: unknown): boolean {
  return isMarked(v) && (v[SPEC].source !== undefined || v[SPEC].action !== undefined)
}

export function specOf(v: unknown): Record<string, unknown> | undefined {
  return isMarked(v) ? v[SPEC] : undefined
}

const names = new WeakMap<object, string>()

/** Remembers the name each function is exported under, so a value in a render can name it. */
export function nameAll(exports: Record<string, unknown>): void {
  for (const [name, v] of Object.entries(exports)) {
    if (isMarked(v) && !names.has(v)) names.set(v, name)
  }
}

export const exportName = (v: unknown): string | undefined => (typeof v === "function" ? names.get(v) : undefined)

const texts = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : [])

type Work = { hosts: string[] }

/**
 * meta.hosts is the one list the owner approves. A source or an action may name fewer of them; without its own list it
 * may reach all of them, and so it needs "net" whenever it may reach any host.
 */
function hostsIn(meta: unknown, name: string, spec: Record<string, unknown>): Partial<FnSpec> {
  const kind = spec.source !== undefined ? "source" : spec.action !== undefined ? "action" : undefined
  if (kind === undefined) return {}
  const work = spec[kind] as Work
  const allowed = texts((meta as { hosts?: unknown } | null)?.hosts)
  const covered = (h: string): boolean =>
    h.startsWith("*.")
      ? allowed.some((p) => p === "*" || p === h || (p.startsWith("*.") && h.slice(1).endsWith(p.slice(1))))
      : hostAllowed(allowed, h)
  const outside = work.hosts.find((h) => !covered(h))
  if (outside !== undefined) throw failure("script", `${name} names ${outside}, which is not in meta.hosts`)
  const hosts = work.hosts.length > 0 ? work.hosts : allowed
  const needs = texts(spec.needs)
  return {
    needs: hosts.length > 0 && !needs.includes("net") ? [...needs, "net"] : needs,
    [kind]: { ...work, hosts },
  }
}

export function describeModule(exports: Record<string, unknown>): { meta: unknown; functions: FnSpec[] } {
  const functions: FnSpec[] = []
  for (const name of Object.keys(exports).toSorted()) {
    const v = exports[name]
    if (!isMarked(v)) continue
    const spec = v[SPEC]
    functions.push({
      name,
      why: typeof spec.why === "string" ? spec.why : "",
      params: spec.params,
      returns: spec.returns,
      needs: texts(spec.needs),
      mutates: Boolean(spec.mutates),
      risk: texts(spec.risk),
      timeoutMs: Math.trunc(Number(spec.timeoutMs ?? 0)) || 0,
      ...(spec.view === undefined ? {} : { view: spec.view as View }),
      ...(spec.source === undefined ? {} : { source: spec.source as FnSpec["source"] }),
      ...(spec.action === undefined ? {} : { action: spec.action as FnSpec["action"] }),
      ...(spec.tool === true ? { tool: true } : {}),
      ...hostsIn(exports.meta, name, spec),
    })
  }
  return { meta: exports.meta ?? {}, functions }
}

export function invoke(exports: Record<string, unknown>, name: string, params: string): unknown {
  const f = Object.hasOwn(exports, name) ? exports[name] : undefined
  if (!isMarked(f)) throw failure("notFound", "function")
  return f(JSON.parse(params === "" ? "{}" : params))
}
