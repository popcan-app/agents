import { isBag } from "./views"
import type { Setting } from "./wire"

const NAME = /^[A-Za-z_][A-Za-z0-9_]{0,39}$/
const MAX_SETTINGS = 24
const KEYS = new Set(["label", "default", "needed"])

type Host = { get?: (name: string) => unknown }

function kindOf(v: unknown): Setting["kind"] | undefined {
  if (typeof v === "string") return "text"
  if (typeof v === "number" && Number.isFinite(v)) return "number"
  if (typeof v === "boolean") return "switch"
  return Array.isArray(v) && v.every((e) => typeof e === "string") ? "list" : undefined
}

/** What the owner can set for a skill: defineSettings names it, the server keeps the values. */
export class Settings {
  readonly all: Setting[] = []
  readonly #host: () => Host | undefined

  constructor(host: () => Host | undefined) {
    this.#host = host
  }

  readonly define = (input: unknown): unknown => {
    if (!isBag(input)) throw new TypeError("defineSettings needs { name: { label, default } }")
    if (this.all.length > 0) throw new TypeError("defineSettings is called twice; keep all settings in settings.ts")
    const names = Object.keys(input)
    if (names.length === 0 || names.length > MAX_SETTINGS)
      throw new TypeError(`defineSettings takes 1 to ${MAX_SETTINGS} settings`)
    for (const name of names) this.all.push(settingOf(name, input[name]))
    const known = (name: unknown): Setting => {
      const s = this.all.find((x) => x.name === name)
      if (!s) throw new TypeError(`there is no setting ${String(name).slice(0, 40)}`)
      return s
    }
    return Object.freeze({
      get: (name: unknown): unknown => {
        const s = known(name)
        const v = this.#host()?.get?.(s.name)
        return kindOf(v) === s.kind ? v : structuredClone(s.default)
      },
      ref: (name: unknown): unknown => {
        const s = known(name)
        if (s.kind !== "text" && s.kind !== "list")
          throw new TypeError(`settings.ref takes a text or a list of texts, and ${s.name} is a ${s.kind}`)
        return Object.freeze({ __setting: s.name })
      },
    })
  }
}

function settingOf(name: string, spec: unknown): Setting {
  if (!NAME.test(name)) throw new TypeError(`defineSettings: ${name.slice(0, 40)} is not a name for a setting`)
  if (!isBag(spec) || typeof spec.label !== "string" || spec.label.trim() === "")
    throw new TypeError(`defineSettings: ${name} needs a label`)
  const other = Object.keys(spec).find((k) => !KEYS.has(k))
  if (other !== undefined) throw new TypeError(`defineSettings: ${name} takes label, default and needed, not ${other}`)
  const kind = kindOf(spec.default)
  if (kind === undefined)
    throw new TypeError(`defineSettings: the default of ${name} is a text, a number, true or false, or a list of texts`)
  if (spec.needed !== undefined && typeof spec.needed !== "boolean")
    throw new TypeError(`defineSettings: needed of ${name} is true or false`)
  return { name, label: spec.label, kind, default: spec.default, ...(spec.needed === true ? { needed: true } : {}) }
}
