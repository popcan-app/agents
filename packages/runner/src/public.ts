import { fn } from "./functions"
import { working } from "./hooks"
import { s } from "./schema"
import { failure } from "./wire"

type Impl = (input: unknown) => unknown
type Spec = { input?: unknown; output?: unknown; needs?: string[]; mutates?: boolean; risk?: string[]; why?: string }
type Modules = Record<string, Record<string, unknown> | undefined>

const OFFERED: Record<string, string[]> = {
  ai: ["text", "extract", "vision", "transcribe", "speak", "embed"],
  kv: ["get", "set", "delete", "list"],
  mail: ["send"],
  notify: ["send"],
  sms: ["send"],
}
const SENDS = new Set(["mail.send", "sms.send"])

/** A function that sends says so by its needs, so the server learns the risk and the change without more words. */
function sending(spec: Spec): Spec {
  if (!Array.isArray(spec.needs) || !spec.needs.some((n) => SENDS.has(n))) return spec
  return { ...spec, mutates: true, risk: [...new Set([...(spec.risk ?? []), "sends"])] }
}

/** What the server half of a shared page gets from popcan/public. The host decides what of it a page may use. */
export function publicParts(modules: Modules): Record<string, unknown> {
  const call = (module: string, name: string, args: unknown[]): unknown => {
    const f = modules[module]?.[name]
    if (typeof f !== "function") throw failure("capability", `${module}.${name}`)
    return (f as (...args: unknown[]) => unknown)(...args)
  }
  const offered = Object.entries(OFFERED).map(([module, names]) => [
    module,
    Object.fromEntries(names.map((name) => [name, (...args: unknown[]) => call(module, name, args)])),
  ])
  return {
    ...(Object.fromEntries(offered) as Record<string, unknown>),
    s,
    server: ({ input, output, ...spec }: Spec, impl: Impl) =>
      fn({ ...sending(spec), params: input, returns: output }, (params) => working(() => impl(params))),
    bookings: (options: unknown) => ({
      free: () => call("calendar", "free", [options]),
      book: (input: unknown) => call("calendar", "book", [options, input]),
    }),
  }
}
