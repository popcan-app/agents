import { fn } from "./functions"
import { working } from "./hooks"

type Bag = Record<string, unknown>
type Impl = (input: unknown) => unknown
type Source = (opts: unknown, impl: (context: Bag) => unknown) => unknown

const SERVICE = Symbol("popcan.service")
const KEYS = {
  defineService: new Set(["title", "description", "hosts", "app", "apps", "repair", "check"]),
  tool: new Set(["description", "input", "output", "needs", "mutates", "risk", "timeoutMs"]),
}

const isBag = (v: unknown): v is Bag => typeof v === "object" && v !== null && !Array.isArray(v)

function known(what: keyof typeof KEYS, spec: unknown): Bag {
  if (!isBag(spec)) throw new TypeError(`${what} takes an object`)
  const odd = Object.keys(spec).find((k) => !KEYS[what].has(k))
  if (odd !== undefined) throw new TypeError(`${what} does not take ${odd}`)
  return spec
}

function words(what: string, v: unknown): string {
  if (typeof v !== "string" || v.trim() === "") throw new TypeError(`${what} is a text`)
  return v.trim()
}

function checkOf(v: unknown): Bag {
  if (v === undefined) return {}
  if (!isBag(v) || (v.input !== undefined && !isBag(v.input)))
    throw new TypeError('defineService: check is { tool: "name", input: {} }')
  return { check: { tool: words("defineService: check.tool", v.tool), input: v.input ?? {} } }
}

function defineService(input: unknown): unknown {
  const { title, check, ...rest } = known("defineService", input)
  const meta = {
    ...rest,
    name: words("defineService: title", title),
    description: words("defineService: description", rest.description),
    service: checkOf(check),
  }
  return Object.freeze({ [SERVICE]: meta })
}

function tool(input: unknown, impl: unknown): unknown {
  const spec = known("tool", input)
  if (typeof impl !== "function") throw new TypeError("tool needs options and a function")
  if (!isBag(spec.input) || !isBag(spec.output))
    throw new TypeError("tool needs input and output, both made with s: programs read them, and answers are checked")
  const needs = Array.isArray(spec.needs) ? spec.needs.map(String) : []
  const { description, input: params, output: returns, ...rest } = spec
  return fn(
    {
      ...rest,
      why: words("tool: description", description),
      params,
      returns,
      needs: [...new Set(["db", ...needs])],
      tool: true,
    },
    (given) => working(() => (impl as Impl)(given)),
  )
}

/** What popcan/service holds over the rest of the SDK. A schedule is a source whose answer nobody reads. */
export function serviceParts(source: Source): Bag {
  const schedule = (opts: unknown, impl: unknown): unknown => {
    if (typeof impl !== "function") throw new TypeError("schedule needs options and a function")
    return source(opts, async (context) => {
      await (impl as (c: Bag) => unknown)(context)
      return null
    })
  }
  return { defineService, tool, schedule }
}

/** The exports of a service with its default export as their meta; undefined for any other code. */
export function metaOfService(exports: Bag): Bag | undefined {
  const { default: main, ...rest } = exports
  const meta = isBag(main) ? (main as { [SERVICE]?: Bag })[SERVICE] : undefined
  if (meta === undefined) return undefined
  if (Object.hasOwn(rest, "meta")) throw new TypeError("a service has no meta of its own; defineService takes it")
  return { ...rest, meta }
}
