import { type Budget, type File, isFunction, isNode, keyOf, member, nameOf, type Node, nodes, unwrap } from "./ast"
import { isRelative, resolveImport } from "./paths"

const MAX_DEPTH = 32
const DEFINES: Record<string, string> = { defineWidget: "widget", definePage: "page", defineWallet: "wallet" }
const WORK = new Set(["source", "action", "tool", "schedule"])

export type Value = { unit: Unit; node: Node } | { space: string }

type Link = { file: string; name?: string }
type Exported = { unit: Unit; node: Node } | { local: string } | Link

const nameIn = (v: unknown): string => {
  const n = v as Node
  return String(n.type === "Identifier" ? n.name : n.value)
}

export class Unit {
  readonly file: File
  readonly sdk = new Map<string, string>()
  readonly sdkSpaces = new Set<string>()
  readonly helpers = new Map<string, Node>()
  readonly fns = new Map<string, Node>()
  readonly objects = new Map<string, Node>()
  readonly links = new Map<string, Link>()
  readonly exports = new Map<string, Exported>()
  readonly stars: string[] = []

  constructor(file: File, has: (name: string) => boolean) {
    this.file = file
    for (const st of nodes(file.program.body)) this.#statement(st, has)
    for (const [name, impl] of this.fns) {
      const helper = this.helpers.get(nameOf(impl) ?? "") ?? this.objects.get(nameOf(impl) ?? "")
      if (helper) this.fns.set(name, helper)
    }
  }

  #target(source: unknown, has: (name: string) => boolean): string | undefined {
    const spec = isNode(source) ? String(source.value) : ""
    if (!isRelative(spec)) return undefined
    try {
      return resolveImport(spec, this.file.name, has)
    } catch {
      return undefined
    }
  }

  #statement(st: Node, has: (name: string) => boolean): void {
    switch (st.type) {
      case "ImportDeclaration":
        this.#import(st, has)
        break
      case "ExportAllDeclaration": {
        const file = this.#target(st.source, has)
        if (file === undefined) break
        if (isNode(st.exported)) this.exports.set(nameIn(st.exported), { file })
        else this.stars.push(file)
        break
      }
      case "ExportDefaultDeclaration": {
        const node = unwrap(st.declaration) ?? (st.declaration as Node)
        this.#defaultImpl(node)
        const local = nameOf(node) ?? this.#declare(node)[0]
        this.exports.set("default", local === undefined ? { unit: this, node } : { local })
        break
      }
      case "ExportNamedDeclaration": {
        for (const name of this.#declare(st.declaration)) this.exports.set(name, { local: name })
        const file = this.#target(st.source, has)
        for (const spec of nodes(st.specifiers)) {
          const local = nameIn(spec.local)
          if (file !== undefined) this.exports.set(nameIn(spec.exported), { file, name: local })
          else if (!isNode(st.source)) this.exports.set(nameIn(spec.exported), { local })
        }
        break
      }
      default:
        this.#declare(st)
    }
  }

  #import(st: Node, has: (name: string) => boolean): void {
    const source = String((st.source as Node).value)
    const file = this.#target(st.source, has)
    for (const spec of nodes(st.specifiers)) {
      const local = nameIn(spec.local)
      const name = spec.type === "ImportSpecifier" ? nameIn(spec.imported) : undefined
      if (source === "popcan" || source.startsWith("popcan/")) {
        if (name === undefined || name === "default") this.sdkSpaces.add(local)
        else this.sdk.set(local, name)
      } else if (file !== undefined) {
        this.links.set(local, spec.type === "ImportNamespaceSpecifier" ? { file } : { file, name: name ?? "default" })
      }
    }
  }

  #declare(st: unknown): string[] {
    if (!isNode(st)) return []
    if (st.type === "FunctionDeclaration" && isNode(st.id)) {
      const name = nameIn(st.id)
      this.helpers.set(name, st)
      return [name]
    }
    if (st.type !== "VariableDeclaration") return []
    const names: string[] = []
    for (const d of nodes(st.declarations)) {
      const name = nameOf(d.id)
      const init = unwrap(d.init)
      if (name === undefined || !init) continue
      names.push(name)
      if (isFunction(init)) this.helpers.set(name, init)
      else if (init.type === "ObjectExpression") this.objects.set(name, init)
      else if (init.type === "CallExpression") {
        const impl = this.#impl(init)
        if (impl) this.fns.set(name, impl)
      }
    }
    return names
  }

  /** The code a function runs: that of fn, of a source, an action, a tool or a schedule, or a view's spec with its render. */
  #impl(call: Node): Node | undefined {
    const sdk = this.sdkName(call.callee)
    const args = nodes(call.arguments)
    if (sdk === "fn" && args.length > 0) return unwrap(args[1] ?? args[0])
    if (sdk !== undefined && WORK.has(sdk)) return unwrap(args[1])
    if (sdk !== undefined && DEFINES[sdk] !== undefined) return unwrap(args[0])
    return undefined
  }

  /** A default export is described by its kind in a module's index, by the file's name elsewhere. */
  #defaultImpl(node: Node): void {
    if (node.type !== "CallExpression") return
    const impl = this.#impl(node)
    if (!impl) return
    const kind = DEFINES[this.sdkName(node.callee) ?? ""]
    const base = this.file.name.replace(/^.*\//, "").replace(/\.\w+$/, "")
    for (const name of ["default", base === "index" ? kind : base]) {
      if (name !== undefined && !this.fns.has(name)) this.fns.set(name, impl)
    }
  }

  sdkName(callee: unknown): string | undefined {
    const name = nameOf(callee)
    if (name !== undefined) return this.sdk.get(name)
    const m = member(callee)
    return m && this.sdkSpaces.has(nameOf(m.object) ?? "") ? m.property : undefined
  }
}

export class Graph {
  readonly units = new Map<string, Unit>()
  readonly #budget: Budget
  readonly #known = new Map<string, Value | undefined>()

  constructor(files: Map<string, File>, budget: Budget) {
    this.#budget = budget
    const has = (name: string): boolean => files.has(name)
    for (const [name, file] of files) this.units.set(name, new Unit(file, has))
  }

  local(unit: Unit, name: string, seen = new Set<string>(), depth = 0): Value | undefined {
    const node = unit.helpers.get(name) ?? unit.fns.get(name) ?? unit.objects.get(name)
    if (node) return { unit, node }
    const link = unit.links.get(name)
    return link && this.#follow(link, seen, depth)
  }

  #follow(link: Link, seen: Set<string>, depth: number): Value | undefined {
    return link.name === undefined ? { space: link.file } : this.#exported(link.file, link.name, seen, depth + 1)
  }

  #exported(file: string, name: string, seen: Set<string>, depth: number): Value | undefined {
    const key = `${file}\0${name}`
    const top = seen.size === 0
    if (top && this.#known.has(key)) return this.#known.get(key)
    const unit = this.units.get(file)
    if (!unit || seen.has(key) || depth > MAX_DEPTH) return undefined
    this.#budget.spend()
    seen.add(key)
    const found = this.#lookup(unit, name, seen, depth)
    if (top) this.#known.set(key, found)
    return found
  }

  #lookup(unit: Unit, name: string, seen: Set<string>, depth: number): Value | undefined {
    const e = unit.exports.get(name)
    if (e) {
      if ("local" in e) return this.local(unit, e.local, seen, depth)
      return "file" in e ? this.#follow(e, seen, depth) : this.resolve(e.unit, e.node, seen, depth)
    }
    for (const star of unit.stars) {
      const v = this.#exported(star, name, seen, depth + 1)
      if (v) return v
    }
    return undefined
  }

  resolve(unit: Unit, v: unknown, seen = new Set<string>(), depth = 0): Value | undefined {
    const node = unwrap(v)
    if (!node || depth > MAX_DEPTH) return undefined
    this.#budget.spend()
    const name = nameOf(node)
    if (name !== undefined) return this.local(unit, name, seen, depth)
    if (isFunction(node) || node.type === "ObjectExpression") return { unit, node }
    const m = member(node)
    const on = m && this.resolve(unit, m.object, seen, depth + 1)
    if (!m || !on) return undefined
    if ("space" in on) return this.#exported(on.space, m.property, seen, depth + 1)
    if (on.node.type !== "ObjectExpression") return undefined
    const p = nodes(on.node.properties).findLast(
      (x) => x.type === "Property" && x.kind === "init" && keyOf(x) === m.property,
    )
    return p && this.resolve(on.unit, p.value, seen, depth + 1)
  }
}
