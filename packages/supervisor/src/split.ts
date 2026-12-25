import { tsPlugin } from "@sveltejs/acorn-typescript"
import { Parser } from "acorn"
import { type Decl, freeIn, isNode, type Node, nodes, type Ref, unwrap } from "./scope"

export const PUBLIC = "popcan/public"
export const MAX_SOURCE = 512 << 10
const MAX_NAME = 100
export const CALL = "__popcan_call"
export const CLIENT = "./client.js"

const BROWSER = new Set(["react", "react-dom"])
const PARTS = new Set(["ai", "bookings", "defineDatabase", "kv", "mail", "notify", "s", "server", "sms"])
const IGNORED = new Set(["TSTypeAliasDeclaration", "TSInterfaceDeclaration", "EmptyStatement"])
const PINS = 'meta.packages names each package with its exact version, { "name": "1.2.3" }'
const LITERALS = new Set(["JSXText", "Literal", "TemplateElement"])

export type Halves = {
  /** The page and its server functions, each on the lines of the source. */
  browser: string
  server: string
  meta: Record<string, unknown>
  functions: string[]
  bookings: Record<string, unknown>
  /** The npm packages meta.packages pins for the page, each with its version. */
  packages: Record<string, string>
  /** Names of values both halves hold, so that visitors can read what the server uses. */
  shared: string[]
}

export class SplitError extends Error {
  constructor(message: string, at?: Node) {
    super(at === undefined ? message : `${at.loc.start.line}:${at.loc.start.column + 1}: ${message}`)
  }
}

const TypeScriptJSX = Parser.extend(tsPlugin({ jsx: {} }))

type Range = { start: number; end: number }

function parse(src: string): { program: Node; comments: Range[] } {
  const comments: Range[] = []
  try {
    const program = TypeScriptJSX.parse(src, {
      ecmaVersion: "latest",
      sourceType: "module",
      locations: true,
      onComment: (_block: boolean, _text: string, start: number, end: number) => comments.push({ start, end }),
    }) as unknown as Node
    return { program, comments }
  } catch (e) {
    const at = (e as { loc?: { line: number; column: number } }).loc
    if (/stack/i.test((e as Error).message)) throw new SplitError("the page is nested too deeply")
    const text = (e as Error).message.replace(/ \(\d+:\d+\)$/, "")
    throw new SplitError(at === undefined ? text : `${at.line}:${at.column + 1}: ${text}`)
  }
}

/** The source without its comments. The parser may look at a text twice, so a comment inside a literal is none. */
function uncommented(src: string, program: Node, comments: Range[]): string {
  if (comments.length === 0) return src
  const literal = new Uint8Array(src.length)
  const stack: unknown[] = [program]
  while (stack.length > 0) {
    const n = stack.pop()
    if (Array.isArray(n)) stack.push(...(n as unknown[]))
    else if (isNode(n)) {
      if (LITERALS.has(n.type)) literal.fill(1, n.start, n.end)
      else stack.push(...Object.values(n))
    }
  }
  const chars = src.split("")
  for (const c of comments) {
    if (literal.subarray(c.start, c.end).includes(1)) continue
    for (let i = c.start; i < c.end; i++) if (!/[\n\r\u2028\u2029]/.test(chars[i] ?? "")) chars[i] = " "
  }
  return chars.join("")
}

/** A value written out in the file, which can be shown without running it. */
function plain(v: unknown, what: string): unknown {
  const n = unwrap(v)
  switch (n?.type) {
    case "Literal":
      if (n.regex === undefined && n.bigint === undefined) return n.value
      break
    case "TemplateLiteral":
      if (nodes(n.expressions).length === 0)
        return (nodes(n.quasis)[0]?.value as { cooked?: string } | undefined)?.cooked ?? ""
      break
    case "UnaryExpression": {
      const value = plain(n.argument, what)
      if (n.operator === "-" && typeof value === "number") return -value
      break
    }
    case "ArrayExpression":
      return (n.elements as unknown[]).map((e) => plain(e, what))
    case "ObjectExpression":
      return Object.fromEntries(
        nodes(n.properties).map((p) => {
          const key = p.type === "Property" && p.kind === "init" ? keyOf(p) : undefined
          if (key === undefined || key === "__proto__") throw new SplitError(`${what} holds plain values only`, p)
          return [key, plain(p.value, what)]
        }),
      )
    default:
  }
  throw new SplitError(`${what} holds plain values only`, n)
}

function keyOf(p: Node): string | undefined {
  if (p.computed === true) return undefined
  const key = p.key as Node
  return key.type === "Identifier" ? String(key.name) : key.type === "Literal" ? String(key.value) : undefined
}

function literalOf(v: unknown): Node | undefined {
  const n = unwrap(v)
  if (n?.type !== "CallExpression") return n
  const callee = unwrap(n.callee)
  const frozen =
    callee?.type === "MemberExpression" &&
    (callee.object as Node).name === "Object" &&
    (callee.property as Node).name === "freeze"
  return frozen ? unwrap(nodes(n.arguments)[0]) : n
}

/** Refuses an object of which the page reads some members, since visitors would get the others with it. */
function whole(name: string, v: unknown, paths: string[][], decls: ReadonlyMap<string, Decl>): void {
  const n = literalOf(v)
  const other = n?.type === "Identifier" ? decls.get(String(n.name)) : undefined
  if (n && other && other.start < n.start && other.node.type === "VariableDeclarator" && isNode(other.node.id)) {
    if (other.node.id.type === "Identifier") whole(String(n.name), other.node.init, paths, decls)
    return
  }
  if ((n?.type !== "ObjectExpression" && n?.type !== "ArrayExpression") || paths.some((p) => p.length === 0)) return
  const list = n.type === "ArrayExpression"
  const parts = ((list ? n.elements : n.properties) as (Node | null)[]).map((p, i) => ({
    node: p,
    key: list ? (p?.type === "SpreadElement" ? undefined : String(i)) : p?.type === "Property" ? keyOf(p) : undefined,
  }))
  const read = new Set(paths.map((p) => p[0]))
  if (list && [...read].some((k) => !/^(\d+|length)$/.test(k ?? ""))) return
  for (const { node, key } of parts) {
    if (node === null) continue
    if (key === undefined || !read.has(key))
      throw new SplitError(
        `the page reads only ${[...read].map((k) => `${name}.${k}`).join(", ")}, but visitors would get all of ${name}; give what the page needs a const of its own`,
        node,
      )
    const inner = paths.filter((p) => p[0] === key).map((p) => p.slice(1))
    whole(`${name}.${key}`, list ? node : node.value, inner, decls)
  }
}

function pinned(meta: Record<string, unknown> | undefined): Record<string, string> {
  const all = meta?.packages ?? {}
  if (typeof all !== "object" || Array.isArray(all)) throw new SplitError(PINS)
  for (const [name, version] of Object.entries(all)) {
    if (typeof version !== "string") throw new SplitError(PINS)
    if (BROWSER.has(name)) throw new SplitError(`${name} comes with every page; leave it out of meta.packages`)
  }
  return all as Record<string, string>
}

const isImport = (st: Node): boolean => st.type === "ImportDeclaration"

class Page {
  readonly src: string
  readonly decls = new Map<string, Decl>()
  readonly functions = new Map<string, Decl>()
  readonly bookings: Record<string, unknown> = {}
  readonly roots: Decl[] = []
  readonly #foreign: { from: string; node: Node }[] = []
  meta: Record<string, unknown> | undefined
  packages: Record<string, string> = {}
  main: Decl | undefined
  readonly called = new Set<Decl>()

  constructor(src: string) {
    const { program, comments } = parse(src)
    this.src = uncommented(src, program, comments)
    const body = nodes(program.body)
    for (const st of body.toSorted((a, b) => Number(isImport(b)) - Number(isImport(a)))) this.#statement(st)
    this.packages = pinned(this.meta)
    for (const { from, node } of this.#foreign)
      if (!Object.hasOwn(this.packages, from))
        throw new SplitError(
          `a page may import react, react-dom, ${PUBLIC} and the packages in meta.packages, not ${JSON.stringify(from)}`,
          node,
        )
    const names = new Set(this.decls.keys())
    for (const d of this.all()) Object.assign(d, freeIn(d.node, names))
  }

  all(): Decl[] {
    const all = new Set(this.decls.values())
    if (this.main) all.add(this.main)
    return [...all].toSorted((a, b) => a.start - b.start)
  }

  #add(d: Decl): Decl {
    for (const name of d.names) {
      if (name.startsWith("__popcan")) throw new SplitError(`${name} is a name Popcan uses`, d.node)
      if (name.length > MAX_NAME) throw new SplitError("a name is longer than 100 characters", d.node)
      this.decls.set(name, d)
    }
    return d
  }

  #decl(node: Node, names: string[], over: Partial<Decl> = {}): Decl {
    return { kind: "code", node, names, start: node.start, end: node.end, before: "", refs: [], jsx: false, ...over }
  }

  #statement(st: Node): void {
    if (IGNORED.has(st.type) || st.importKind === "type" || st.exportKind === "type") return
    if (st.declare === true) throw new SplitError("declare is not used in a page", st)
    switch (st.type) {
      case "ImportDeclaration":
        return this.#import(st)
      case "FunctionDeclaration":
      case "ClassDeclaration":
        this.#add(this.#decl(st, [String((st.id as Node).name)]))
        return
      case "VariableDeclaration":
        for (const d of this.#constants(st)) this.#add(d)
        return
      case "ExportDefaultDeclaration":
        return this.#default(st)
      case "ExportNamedDeclaration":
        return this.#export(st)
      case "ExportAllDeclaration":
        throw new SplitError("a page exports only what it declares itself", st)
      default:
        throw new SplitError("only imports, consts, functions, classes and types may stand at the top of a page", st)
    }
  }

  #import(st: Node): void {
    const from = String((st.source as Node).value)
    if (from !== PUBLIC && !BROWSER.has(from)) this.#foreign.push({ from, node: st })
    if (nodes(st.attributes).length > 0) throw new SplitError("an import has no attributes here", st)
    const specs = nodes(st.specifiers)
    if (specs.length === 0) throw new SplitError("an import names what it needs", st)
    for (const spec of specs) {
      if (spec.importKind === "type") continue
      const name = spec.type === "ImportSpecifier" ? ((spec.imported as { name?: string }).name ?? "") : ""
      if (from === PUBLIC && name === "") throw new SplitError(`import the parts of ${PUBLIC} by their names`, spec)
      if (from === PUBLIC && !PARTS.has(name)) throw new SplitError(`${PUBLIC} has no ${name}`, spec)
      if (spec.type === "ImportSpecifier" && name === "") throw new SplitError("an import has a plain name", spec)
      const local = String((spec.local as Node).name)
      const what =
        spec.type === "ImportNamespaceSpecifier"
          ? `* as ${local}`
          : spec.type === "ImportDefaultSpecifier"
            ? local
            : `{ ${name} as ${local} }`
      this.#add(
        this.#decl(spec, [local], { kind: "import", from, name, text: `import ${what} from ${JSON.stringify(from)}` }),
      )
    }
  }

  #constants(st: Node): Decl[] {
    if (st.kind !== "const") throw new SplitError("use const at the top of a page: its halves share no state", st)
    return nodes(st.declarations).map((d) => this.#decl(d, bound(d.id), { before: "const " }))
  }

  #default(st: Node): void {
    const node = st.declaration as Node
    const name = isNode(node.id) ? [String(node.id.name)] : []
    if (node.type === "TSInterfaceDeclaration") throw new SplitError("the default export is the page's component", st)
    this.main = this.#add(this.#decl(node, name, { before: "export default " }))
  }

  /** The name a call goes to in popcan/public, whatever the file calls it. */
  #part(v: unknown): string | undefined {
    const call = unwrap(v)
    const callee = call?.type === "CallExpression" ? unwrap(call.callee) : undefined
    const d = callee?.type === "Identifier" ? this.decls.get(String(callee.name)) : undefined
    return d?.kind === "import" && d.from === PUBLIC ? d.name : undefined
  }

  #export(st: Node): void {
    const node = st.declaration
    if (!isNode(node)) throw new SplitError("export a server function where it is declared", st)
    if (IGNORED.has(node.type)) return
    const list = node.type === "VariableDeclaration" ? this.#constants(node) : []
    if (list.length === 0)
      throw new SplitError("a page exports server functions, databases, meta and its component", st)
    for (const d of list) {
      const name = d.node.id && (d.node.id as Node).type === "Identifier" ? d.names[0] : undefined
      const part = this.#part(d.node.init)
      d.before = "export const "
      if (name === "meta") {
        const meta = plain(d.node.init, "meta") as Record<string, unknown> | null
        if (typeof meta?.title !== "string" || meta.title.trim() === "")
          throw new SplitError("meta needs a title", d.node)
        this.meta = meta
      } else if (name !== undefined && part === "server") {
        d.kind = "server"
        this.functions.set(name, d)
      } else if (name === undefined || part !== "defineDatabase") {
        throw new SplitError("a page exports server functions, databases, meta and its component", d.node)
      }
      this.roots.push(this.#add(d))
    }
  }

  /** What only the server may hold: everything that leads to popcan/public, except a server function, which is called. */
  #closed(all: Decl[]): Set<Decl> {
    const users = new Map<Decl | undefined, Decl[]>()
    for (const d of all) {
      for (const target of new Set(d.kind === "code" ? d.refs.map((r) => this.decls.get(r.name)) : [])) {
        const list = users.get(target)
        if (list) list.push(d)
        else users.set(target, [d])
      }
    }
    const out = new Set(all.filter((d) => d.kind === "import" && d.from === PUBLIC))
    for (const d of out) for (const user of users.get(d) ?? []) out.add(user)
    return out
  }

  browser(): Set<Decl> {
    if (!this.main) throw new SplitError("a page needs a default export, its component")
    const closed = this.#closed(this.all())
    const uses = new Map<Decl, string[][]>()
    const seen = this.#reach([this.main], (by, ref, d) => {
      if (closed.has(d))
        throw new SplitError(`${ref.name} stays on the server; the page may only call server functions`, ref.node)
      const paths = uses.get(d) ?? []
      if (by !== d) {
        paths.push(ref.path)
        uses.set(d, paths)
      }
      return d.kind !== "server"
    })
    if (closed.has(this.main)) throw new SplitError("the component stays on the server", this.main.node)
    for (const [d, paths] of uses) {
      if (d.node.type === "ClassDeclaration" && paths.some((p) => p.length > 0))
        throw new SplitError("give what the page reads from a class a const of its own", d.node)
      if (d.kind !== "code" || d.node.type !== "VariableDeclarator") continue
      if ((d.node.id as Node).type !== "Identifier")
        throw new SplitError("give each name the page uses a const of its own", d.node)
      whole(d.names[0] ?? "", d.node.init, paths, this.decls)
    }
    return seen
  }

  server(): Set<Decl> {
    if (this.main !== undefined && this.functions.has(this.main.names[0] ?? ""))
      throw new SplitError("the component is no server function", this.main.node)
    const seen = this.#reach(this.roots, (_by, ref, d) => {
      if (d.kind === "import" && d.from !== PUBLIC)
        throw new SplitError(`${ref.name} comes from ${d.from}, which server functions do not have`, ref.node)
      if (d === this.main) throw new SplitError("a server function does not use the component", ref.node)
      return true
    })
    for (const d of seen) if (d.jsx) throw new SplitError("a server function draws nothing", d.node)
    for (const d of seen) {
      if (d.kind !== "code" || d.node.type !== "VariableDeclarator" || this.#part(d.node.init) !== "bookings") continue
      const call = unwrap(d.node.init) as Node
      this.bookings[d.names[0] ?? ""] = plain(nodes(call.arguments)[0], "bookings()")
    }
    return seen
  }

  #reach(from: Decl[], enter: (by: Decl, ref: Ref, d: Decl) => boolean): Set<Decl> {
    const seen = new Set(from)
    for (const by of seen) {
      if (by.bad) throw new SplitError(by.bad.why, by.bad.node)
      for (const ref of by.refs) {
        const d = this.decls.get(ref.name)
        if (d && enter(by, ref, d)) seen.add(d)
        else if (d) this.called.add(d)
      }
    }
    return seen
  }

  write(chosen: Set<Decl>, called: Set<Decl>): string {
    let out = called.size > 0 ? `import { ${CALL} } from "${CLIENT}";` : ""
    let line = 1
    for (const d of this.all()) {
      const stub = called.has(d)
      if (!chosen.has(d) && !stub) continue
      const start = d.node.loc.start.line
      if (start > line) out += "\n".repeat(start - line)
      const text = stub
        ? `const ${d.names[0]} = ${CALL}(${JSON.stringify(d.names[0])})`
        : (d.text ?? d.before + this.src.slice(d.start, d.end))
      out += `${text};`
      line = Math.max(line, start) + text.split("\n").length - 1
    }
    return `${out}\n`
  }
}

function bound(v: unknown): string[] {
  const n = isNode(v) ? v : undefined
  switch (n?.type) {
    case "Identifier":
      return [String(n.name)]
    case "ObjectPattern":
      return nodes(n.properties).flatMap((p) => bound(p.type === "RestElement" ? p.argument : p.value))
    case "ArrayPattern":
      return nodes(n.elements).flatMap(bound)
    case "AssignmentPattern":
      return bound(n.left)
    case "RestElement":
      return bound(n.argument)
    default:
      return []
  }
}

/** Cuts a page into what its component needs and what its server functions need, without running it. */
export function split(src: string): Halves {
  if (Buffer.byteLength(src) > MAX_SOURCE) throw new SplitError("the page is larger than 512 KiB")
  try {
    const page = new Page(src)
    if (page.meta === undefined) throw new SplitError("a page exports const meta with its title")
    const browser = page.browser()
    const called = new Set(page.called)
    const server = page.server()
    return {
      browser: page.write(browser, called),
      server: page.write(server, new Set()),
      meta: page.meta,
      functions: [...page.functions.keys()],
      bookings: page.bookings,
      packages: page.packages,
      shared: [...browser].filter((d) => server.has(d)).flatMap((d) => d.names),
    }
  } catch (e) {
    if (e instanceof RangeError) throw new SplitError("the page is nested too deeply")
    throw e
  }
}
