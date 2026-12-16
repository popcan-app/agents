import {
  Budget,
  type File,
  keyOf,
  member,
  nameOf,
  type Node,
  nodes,
  parseFiles,
  position,
  text,
  unwrap,
  walk,
} from "./ast"
import { type Check, failure, type Limits } from "./wire"

const MAX_CHECKS = 2000
const MAX_NODES = 500_000
const MAX_ARG = 4000

const USES: Record<string, string> = { paste: "clipboard", text: "keyboard" }

type Imports = Map<string, string>

const known = (n: string | undefined): string | undefined => (n === "checkpoint" || n === "assert" ? n : undefined)
const moves = (n: string | undefined): n is string => n === "withApp" || n === "switchTo"

function sdkImports(program: Node): Imports {
  const out: Imports = new Map()
  for (const st of nodes(program.body)) {
    if (st.type !== "ImportDeclaration" || !/^popcan(\/|$)/.test(String((st.source as Node).value))) continue
    for (const spec of nodes(st.specifiers)) {
      if (spec.type === "ImportSpecifier")
        out.set((spec.local as Node).name as string, (spec.imported as Node).name as string)
    }
  }
  return out
}

class Finder {
  readonly #file: File
  readonly #imports: Imports

  constructor(file: File) {
    this.#file = file
    this.#imports = sdkImports(file.program)
  }

  #name(v: unknown): string | undefined {
    const n = nameOf(v)
    return n === undefined ? undefined : (this.#imports.get(n) ?? n)
  }

  #last(v: unknown): string | undefined {
    return this.#name(v) ?? member(v)?.property
  }

  #source(n: Node | undefined): string {
    if (!n) return ""
    return this.#file.src.slice(n.start, n.end).replaceAll(/\s+/g, " ").trim().slice(0, MAX_ARG)
  }

  #checkpoint(callee: Node): string | undefined {
    const direct = known(this.#name(callee))
    if (direct) return direct
    const m = member(callee)
    if (!m) return undefined
    if (m.property === "soft" && this.#checkpoint(m.object) === "checkpoint") return "soft"
    return nameOf(m.object) === undefined ? undefined : known(m.property)
  }

  #app(callee: Node, args: Node[]): { call: string; arg: number } | undefined {
    const direct = this.#name(callee)
    if (moves(direct)) return { call: direct, arg: 0 }
    const m = member(callee)
    if (!m) return undefined
    const onDevices = this.#last(m.object) === "devices"
    if (moves(m.property) && (onDevices || nameOf(m.object) !== undefined)) return { call: m.property, arg: 0 }
    if (m.property !== "launch" || !onDevices) return undefined
    // launch(device, display, package) is how skills called it while servers had several devices.
    return { call: "launch", arg: text(args[2]) === undefined ? 1 : 2 }
  }

  #options(kind: string, args: Node[]): Record<string, string> {
    const second = args[1]
    if (!second) return {}
    if (kind === "assert") return { cond: this.#source(second) }
    const object = unwrap(second)
    if (object?.type !== "ObjectExpression") return { "*": this.#source(second) }
    const out: Record<string, string> = {}
    for (const p of nodes(object.properties)) {
      const key = p.type === "Property" ? keyOf(p) : undefined
      if (key === undefined || p.shorthand === true) out["*"] = (out["*"] ?? "") + this.#source(p)
      else out[key] = this.#source(p.value as Node)
    }
    return out
  }

  find(budget: Budget): Check[] {
    const out: Check[] = []
    const { name: file, program } = this.#file
    walk(program, budget, (n) => {
      const callee = n.type === "CallExpression" ? unwrap(n.callee) : undefined
      if (!callee) return true
      const args = nodes(n.arguments)
      const { line } = position(n)
      const kind = this.#checkpoint(callee)
      const app = kind ? undefined : this.#app(callee, args)
      const m = member(callee)
      const uses = m && this.#last(m.object) === "devices" ? USES[m.property] : undefined
      if (kind) {
        out.push({ file, line, kind, name: text(args[0]) ?? this.#source(args[0]), args: this.#options(kind, args) })
      } else if (app) {
        const target = args[app.arg]
        const pkg = text(target)
        const extra: Record<string, string> = target && pkg === undefined ? { "*": this.#source(target) } : {}
        out.push({ file, line, kind: "app", name: pkg ?? "", args: { call: app.call, ...extra } })
      } else if (uses) {
        out.push({ file, line, kind: "uses", name: uses, args: {} })
      }
      return true
    })
    return out
  }
}

export function findChecks(files: Record<string, string>, limits: Limits): Check[] {
  const out: Check[] = []
  for (const file of parseFiles(files, limits).values()) {
    out.push(...new Finder(file).find(new Budget(MAX_NODES)))
    if (out.length > MAX_CHECKS) throw failure("tooLarge", "too many checks")
  }
  return out
}
