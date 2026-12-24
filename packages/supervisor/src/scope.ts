export type Node = {
  type: string
  start: number
  end: number
  loc: { start: { line: number; column: number } }
  [key: string]: unknown
}

/** A use of a name of the file's top, with the members read from it as far as they are written out. */
export type Ref = { name: string; path: string[]; node: Node }

export type Decl = {
  kind: "code" | "import" | "server"
  node: Node
  names: string[]
  start: number
  end: number
  before: string
  text?: string
  from?: string
  name?: string
  refs: Ref[]
  jsx: boolean
  bad?: { why: string; node: Node } | undefined
}

const WRAPPERS = new Set([
  "TSAsExpression",
  "TSSatisfiesExpression",
  "TSNonNullExpression",
  "TSTypeAssertion",
  "TSInstantiationExpression",
  "ChainExpression",
  "ParenthesizedExpression",
])
const TYPES = new Set([
  "typeAnnotation",
  "returnType",
  "typeParameters",
  "typeArguments",
  "superTypeParameters",
  "superTypeArguments",
  "implements",
  "loc",
])

export function isNode(v: unknown): v is Node {
  return typeof v === "object" && v !== null && typeof (v as Node).type === "string"
}

export function nodes(v: unknown): Node[] {
  return Array.isArray(v) ? v.filter(isNode) : []
}

export function unwrap(v: unknown): Node | undefined {
  let n = isNode(v) ? v : undefined
  while (n && WRAPPERS.has(n.type)) n = n.expression as Node
  return n
}

type Scope = { names: Set<string>; up: Scope | undefined }

const isFunction = (n: Node): boolean =>
  n.type === "FunctionDeclaration" || n.type === "FunctionExpression" || n.type === "ArrowFunctionExpression"

function patterns(v: unknown, into: Set<string>): void {
  if (Array.isArray(v)) {
    for (const x of v) patterns(x, into)
    return
  }
  if (!isNode(v)) return
  switch (v.type) {
    case "Identifier":
      into.add(String(v.name))
      break
    case "ObjectPattern":
      patterns(v.properties, into)
      break
    case "Property":
      patterns(v.value, into)
      break
    case "ArrayPattern":
      patterns(v.elements, into)
      break
    case "AssignmentPattern":
      patterns(v.left, into)
      break
    case "RestElement":
      patterns(v.argument, into)
      break
    case "TSParameterProperty":
      patterns(v.parameter, into)
      break
    default:
  }
}

/** The names a list of statements declares for itself: let, const, classes and functions. */
function lexical(body: unknown, into: Set<string>): void {
  for (const st of nodes(body)) {
    if (st.type === "VariableDeclaration" && st.kind !== "var")
      for (const d of nodes(st.declarations)) patterns(d.id, into)
    if (st.type === "FunctionDeclaration" || st.type === "ClassDeclaration" || st.type === "TSEnumDeclaration")
      patterns(st.id, into)
  }
}

/** The names var declares anywhere in a function. */
function hoisted(v: unknown, into: Set<string>): void {
  if (Array.isArray(v)) {
    for (const x of v) hoisted(x, into)
    return
  }
  if (!isNode(v) || isFunction(v)) return
  if (v.type === "VariableDeclaration" && v.kind === "var") for (const d of nodes(v.declarations)) patterns(d.id, into)
  for (const [key, x] of Object.entries(v)) if (key !== "loc" && typeof x === "object") hoisted(x, into)
}

function memberKey(n: Node): string | undefined {
  const p = n.property as Node
  if (n.computed !== true) return p.type === "Identifier" ? String(p.name) : undefined
  return p.type === "Literal" && (typeof p.value === "string" || typeof p.value === "number")
    ? String(p.value)
    : undefined
}

class Finder {
  readonly refs: Ref[] = []
  readonly #top: ReadonlySet<string>
  jsx = false
  bad: Decl["bad"]

  constructor(top: ReadonlySet<string>) {
    this.#top = top
  }

  #use(name: string, path: string[], node: Node, scope: Scope | undefined): void {
    for (let s = scope; s; s = s.up) if (s.names.has(name)) return
    if (this.#top.has(name)) this.refs.push({ name, path, node })
    else if (name === "require") this.bad ??= { why: "a page has no require", node }
  }

  walk(v: unknown, scope: Scope | undefined): void {
    if (Array.isArray(v)) {
      for (const x of v) this.walk(x, scope)
      return
    }
    if (!isNode(v)) return
    if (isFunction(v)) return this.#function(v, scope)
    switch (v.type) {
      case "Identifier":
        return this.#use(String(v.name), [], v, scope)
      case "ImportExpression":
        this.bad ??= { why: "a page is one file and imports nothing while it runs", node: v }
        return
      case "MetaProperty":
        if ((v.meta as Node).name === "import") this.bad ??= { why: "a page has no import.meta", node: v }
        return
      case "MemberExpression":
        return this.#member(v, scope)
      case "VariableDeclarator":
        return this.#taken(v.id, v.init, scope)
      case "AssignmentPattern":
      case "AssignmentExpression":
        return this.#taken(v.left, v.right, scope)
      case "JSXOpeningElement":
        this.jsx = true
        this.#tag(v.name as Node, scope)
        return this.walk(v.attributes, scope)
      case "JSXFragment":
        this.jsx = true
        return this.walk(v.children, scope)
      case "JSXClosingElement":
        return
      case "JSXAttribute":
        return this.walk(v.value, scope)
      case "LabeledStatement":
        return this.walk(v.body, scope)
      case "BreakStatement":
      case "ContinueStatement":
        return
      case "Property":
      case "MethodDefinition":
      case "PropertyDefinition":
      case "AccessorProperty":
        this.walk(v.decorators, scope)
        if (v.computed === true) this.walk(v.key, scope)
        return this.walk(v.value, scope)
      default:
        return this.#other(v, scope)
    }
  }

  #other(v: Node, scope: Scope | undefined): void {
    if (v.type.startsWith("TS") && !WRAPPERS.has(v.type) && v.type !== "TSParameterProperty") {
      if (v.type === "TSEnumDeclaration" || v.type === "TSModuleDeclaration")
        this.bad ??= { why: "use an object in place of an enum or a namespace", node: v }
      return
    }
    const names = new Set<string>()
    if (v.type === "BlockStatement" || v.type === "StaticBlock") lexical(v.body, names)
    if (v.type === "StaticBlock") hoisted(v.body, names)
    if (v.type === "SwitchStatement") for (const c of nodes(v.cases)) lexical(c.consequent, names)
    if (v.type.startsWith("For")) lexical([v.init ?? v.left], names)
    if (v.type === "CatchClause") patterns(v.param, names)
    if (v.type === "ClassDeclaration" || v.type === "ClassExpression") patterns(v.id, names)
    const inner = names.size > 0 ? { names, up: scope } : scope
    for (const [key, x] of Object.entries(v)) {
      if (typeof x === "object" && x !== null && !TYPES.has(key)) this.walk(x, inner)
    }
  }

  #function(f: Node, scope: Scope | undefined): void {
    const outer = new Set<string>()
    if (f.type !== "ArrowFunctionExpression") outer.add("arguments")
    patterns(f.id, outer)
    patterns(f.params, outer)
    const params = { names: outer, up: scope }
    this.walk(f.params, params)
    const names = new Set<string>()
    hoisted(f.body, names)
    this.walk(f.body, { names, up: params })
  }

  #member(v: Node, scope: Scope | undefined): void {
    const path: string[] = []
    let n: Node | undefined = v
    while (n?.type === "MemberExpression") {
      const key = memberKey(n)
      if (key === undefined) path.length = 0
      else path.unshift(key)
      if (n.computed === true) this.walk(n.property, scope)
      n = unwrap(n.object)
    }
    if (n?.type === "Identifier") this.#use(String(n.name), path, n, scope)
    else this.walk(n, scope)
  }

  /** const { title } = texts reads one member, as texts.title does. */
  #taken(to: unknown, from: unknown, scope: Scope | undefined): void {
    this.walk(to, scope)
    const id = to as Node
    const init = unwrap(from)
    const keys = nodes(id.properties).map((p) => {
      const key = p.type === "Property" ? (p.key as Node) : undefined
      if (key === undefined || p.computed === true) return undefined
      return String(key.type === "Identifier" ? key.name : key.value)
    })
    if (init?.type === "Identifier" && id.type === "ObjectPattern" && keys.length > 0 && !keys.includes(undefined))
      for (const key of keys) this.#use(String(init.name), [key ?? ""], init, scope)
    else this.walk(from, scope)
  }

  #tag(name: Node, scope: Scope | undefined): void {
    if (name.type === "JSXIdentifier") {
      const tag = String(name.name)
      if (!/^[a-z]/.test(tag) && !tag.includes("-")) this.#use(tag, [], name, scope)
      return
    }
    const path: string[] = []
    let n = name
    while (n.type === "JSXMemberExpression") {
      path.unshift(String((n.property as Node).name))
      n = n.object as Node
    }
    if (name.type === "JSXMemberExpression") this.#use(String(n.name), path, n, scope)
  }
}

/** The names of the file's top that a declaration uses. A local name hides one of the top, as it does when it runs. */
export function freeIn(node: Node, top: ReadonlySet<string>): Pick<Decl, "refs" | "jsx" | "bad"> {
  if (node.type.startsWith("Import")) return { refs: [], jsx: false }
  const f = new Finder(top)
  f.walk(node, undefined)
  return { refs: f.refs, jsx: f.jsx, bad: f.bad }
}
