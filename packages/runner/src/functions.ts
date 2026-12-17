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

const texts = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : [])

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
    })
  }
  return { meta: exports.meta ?? {}, functions }
}

export function invoke(exports: Record<string, unknown>, name: string, params: string): unknown {
  const f = Object.hasOwn(exports, name) ? exports[name] : undefined
  if (!isMarked(f)) throw failure("notFound", "function")
  return f(JSON.parse(params === "" ? "{}" : params))
}
