import {
  Budget,
  calleeOf,
  commentsOf,
  isFunction,
  keyOf,
  lintable,
  member,
  nameOf,
  type Node,
  nodes,
  parseFiles,
  position,
  unwrap,
  walk,
} from "./ast"
import { codeOf, compileProblems } from "./compile"
import type { Limits, Problem } from "./wire"

const MAX_PROBLEMS = 100
const MAX_NODES = 2_000_000
const VIEWS = new Set(["defineWidget", "definePage", "defineWallet"])
const PURE = new Set(["render", "load"])
const WRITES = new Set(["exec", "batch", "run"])
const BRANCHES: Record<string, string[]> = {
  IfStatement: ["consequent", "alternate"],
  ConditionalExpression: ["consequent", "alternate"],
  LogicalExpression: ["right"],
  SwitchStatement: ["cases"],
  ForStatement: ["body"],
  ForOfStatement: ["body"],
  ForInStatement: ["body"],
  WhileStatement: ["body"],
  DoWhileStatement: ["body"],
}
const ASCII = /^[\x20-\x7e]*$/
const MIN_COMMENTS = 3
const LINES_PER_COMMENT = 20
const INDEX = /^index\.tsx?$/

const order = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

const rank = (p: Problem): number => (p.severity === "error" ? 0 : 1)

export function sortProblems(problems: Problem[]): Problem[] {
  return problems
    .toSorted(
      (a, b) =>
        rank(a) - rank(b) ||
        order(a.file, b.file) ||
        a.line - b.line ||
        a.column - b.column ||
        order(a.message, b.message),
    )
    .slice(0, MAX_PROBLEMS)
}

function duplicateKeys(file: string, object: Node): Problem[] {
  const seen = new Set<string>()
  const out: Problem[] = []
  for (const p of nodes(object.properties)) {
    const key = p.type === "Property" && p.kind === "init" ? keyOf(p) : undefined
    if (key === undefined || key === "__proto__") continue
    if (seen.has(key)) {
      const message = `Duplicate key ${JSON.stringify(key)} in object literal`
      out.push({ file, ...position(p), severity: "warning", message })
    }
    seen.add(key)
  }
  return out
}

const DB = /^db$|Db$|_db$/

/** The functions a file names at its top, so a render given by name is checked too, and the names it binds itself. */
function bindings(program: Node, budget: Budget): { functions: Map<string, Node>; names: Set<string> } {
  const functions = new Map<string, Node>()
  const names = new Set<string>()
  walk(program, budget, (n) => {
    const id = n.type === "FunctionDeclaration" || n.type === "VariableDeclarator" ? nameOf(n.id) : undefined
    if (id !== undefined) names.add(id)
    if (n.type === "FunctionDeclaration" && id !== undefined) functions.set(id, n)
    const init = unwrap(n.init)
    if (n.type === "VariableDeclarator" && id !== undefined && isFunction(init) && init) functions.set(id, init)
    if (n.type === "ImportSpecifier" || n.type === "ImportDefaultSpecifier") {
      const local = nameOf(n.local)
      if (local !== undefined) names.add(local)
    }
    return true
  })
  return { functions, names }
}

const writer = (object: Node): boolean => {
  const own = nameOf(object) ?? member(object)?.property
  return own !== undefined && DB.test(own)
}

const isState = (v: unknown): boolean => {
  const n = unwrap(v)
  return n?.type === "CallExpression" && nameOf(calleeOf(n)) === "useState"
}

/** Setters of useState called as if they did something, and state a render may skip, which the server then forgets. */
function stateProblems(file: string, body: Node, budget: Budget): Problem[] {
  const out: Problem[] = []
  const setters = new Set<string>()
  const maybe = new Set<Node>()
  walk(body, budget, (n) => {
    const names = unwrap(n.id)
    if (n.type === "VariableDeclarator" && names?.type === "ArrayPattern" && isState(n.init)) {
      const setter = nameOf((names.elements as unknown[])[1])
      if (setter !== undefined) setters.add(setter)
    }
    for (const branch of BRANCHES[n.type] ?? [])
      walk(n[branch], budget, (x) => {
        if (isState(x)) maybe.add(x)
        return true
      })
    return true
  })
  walk(body, budget, (n) => {
    const call = n.type === "ExpressionStatement" ? unwrap(n.expression) : undefined
    const callee = call?.type === "CallExpression" ? calleeOf(call) : undefined
    const name = nameOf(callee) ?? nameOf(member(callee)?.object)
    if (name !== undefined && setters.has(name))
      out.push({
        file,
        ...position(n),
        severity: "warning",
        message: `${name} changes nothing here: it makes a tap, so give what it answers to an action`,
      })
    return true
  })
  for (const n of maybe)
    out.push({
      file,
      ...position(n),
      severity: "warning",
      message: "call useState at the top of render: a value a drawing leaves out is forgotten",
    })
  return out
}

/** What a render or a page's load reaches that is not reading: fetch, http and writes. */
function impure(file: string, program: Node, budget: Budget): Problem[] {
  const out: Problem[] = []
  const { functions, names } = bindings(program, budget)
  const checked = new Set<Node>()
  const check = (body: Node): void => {
    if (checked.has(body)) return
    checked.add(body)
    out.push(...stateProblems(file, body, budget))
    walk(body, budget, (n) => {
      const callee = calleeOf(n)
      if (n.type !== "CallExpression" || !callee) return true
      const name = nameOf(callee)
      const m = member(callee)
      const at = { file, ...position(n) }
      if ((name === "fetch" && !names.has("fetch")) || (m && nameOf(m.object) === "http"))
        out.push({ ...at, severity: "error", message: "a render only reads; fetch in a source and use its data" })
      else if (m && !m.literal && WRITES.has(m.property) && writer(m.object))
        out.push({ ...at, severity: "warning", message: "a render only reads; write in an action" })
      return true
    })
  }
  walk(program, budget, (n) => {
    const callee = calleeOf(n)
    const spec = unwrap(nodes(n.arguments)[0])
    if (n.type !== "CallExpression" || !VIEWS.has(nameOf(callee) ?? "") || spec?.type !== "ObjectExpression")
      return true
    for (const p of nodes(spec.properties)) {
      if (!PURE.has(keyOf(p) ?? "")) continue
      const value = unwrap(p.type === "Property" ? p.value : undefined)
      const fn = isFunction(value) ? value : functions.get(nameOf(value) ?? "")
      if (fn) check(fn)
      else if (p.method === true) check(p)
    }
    return true
  })
  return out
}

/** The house style of a widget module: its index exports the widget as default, English names, almost no comments. */
function houseStyle(file: string, src: string, program: Node, budget: Budget): Problem[] {
  const out: Problem[] = []
  const top = nodes(program.body)
  if (INDEX.test(file) && !top.some((n) => n.type === "ExportDefaultDeclaration"))
    out.push({
      file,
      line: 1,
      column: 1,
      severity: "warning",
      message: "a module's index exports its widget as default: export default defineWidget({ … })",
    })
  let named = false
  walk(program, budget, (n) => {
    if (named || n.type !== "Identifier" || ASCII.test(String(n.name))) return true
    named = true
    out.push({ file, ...position(n), severity: "warning", message: "names in code are English words in ASCII" })
    return false
  })
  const comments = commentsOf(file, src)
  const allowed = Math.max(MIN_COMMENTS, Math.floor(src.split("\n").length / LINES_PER_COMMENT))
  let lines = 0
  for (const c of comments) {
    lines += c.lines
    if (lines <= allowed) continue
    const message = "almost no comments: say it with names; keep a comment only where the code cannot"
    out.push({ file, line: c.line, column: 1, severity: "warning", message })
    break
  }
  return out
}

export function lint(files: Record<string, string>, limits: Limits, layout?: string): Problem[] {
  const out: Problem[] = []
  for (const name of Object.keys(files).toSorted()) {
    const src = files[name] ?? ""
    if (!lintable(name, src, limits)) continue
    const problems = compileProblems(name, src)
    out.push(...problems)
    if (problems.length > 0 || name.endsWith(".json")) continue
    try {
      const program = parseFiles({ [name.replace(/\.test(\.\w+)$/, "$1")]: src }, limits)
        .values()
        .next().value?.program
      const budget = new Budget(MAX_NODES)
      walk(program, budget, (n) => {
        if (n.type === "ObjectExpression") out.push(...duplicateKeys(name, n))
        return true
      })
      if (program) out.push(...impure(name, program, budget))
      if (layout === "module" && program && !/(^|\/|\.)test\.\w+$/.test(name))
        out.push(...houseStyle(name, codeOf(name, src), program, budget))
    } catch {
      continue
    }
  }
  return sortProblems(out)
}
