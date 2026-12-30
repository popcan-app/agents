import {
  Budget,
  calleeOf,
  isFunction,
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
import { granted, hostAllowed, hostOf } from "./hosts"
import { sortProblems } from "./lint"
import { Graph, Unit } from "./modules"
import type { Limits, LintSpec, Problem, Severity } from "./wire"

const MAX_NODES = 20_000_000
const MAX_BODIES = 500
const MAX_SHOWN = 4

const CREDENTIAL =
  /^(password|passwd|passcode|pin|otp|secret|client_?secret|token|access_?token|refresh_?token|id_?token|auth_?token|api_?key|cookie|set-cookie|authorization)$/i
const NO_SENDING = "a code goes into the app or page that asked for it, never over the network"
const SECRET_PARTS = new Set(["code", "link", "url", "value"])
const STOPS = new Set(["checkpoint", "checkpoint.soft", "assert"])

type Callee = { module: string; name: string }
type Call = { node: Node; callee: Callee }
type Body = { unit: Unit; node: Node }
type Summary = { calls: Call[]; refs: Body[] }
type Fn = { name: string; needs: string[]; mutates: boolean }
type Missing = { unit: Unit; call: Node; name: string; need: string }
type Secrets = { values: Set<string>; objects: Set<string>; named: boolean }

const full = (c: Callee): string => (c.module === "" ? c.name : `${c.module}.${c.name}`)
const isSecretPart = (name: string): boolean => SECRET_PARTS.has(name) || CREDENTIAL.test(name)

function leading(v: unknown): { value: string; whole: boolean } | undefined {
  const literal = text(v)
  if (literal !== undefined) return { value: literal, whole: true }
  const n = unwrap(v)
  if (n?.type === "BinaryExpression" && n.operator === "+") {
    const first = leading(n.left)
    return first && { value: first.value, whole: false }
  }
  if (n?.type !== "TemplateLiteral") return undefined
  const first = nodes(n.quasis)[0]?.value as { cooked?: string } | undefined
  return { value: first?.cooked ?? "", whole: nodes(n.expressions).length === 0 }
}

function boundNames(target: unknown, out: Set<string>): void {
  const n = unwrap(target)
  switch (n?.type) {
    case "Identifier":
      out.add(n.name as string)
      break
    case "ObjectPattern":
      for (const p of nodes(n.properties)) boundNames(p.type === "RestElement" ? p.argument : p.value, out)
      break
    case "ArrayPattern":
      for (const e of nodes(n.elements)) boundNames(e.type === "RestElement" ? e.argument : e, out)
      break
    case "AssignmentPattern":
      boundNames(n.left, out)
      break
    default:
  }
}

class Analyzer {
  readonly #spec: LintSpec
  readonly #budget = new Budget(MAX_NODES)
  readonly #graph: Graph
  readonly #summaries = new Map<Node, Summary>()
  readonly #seen = new Set<string>()
  readonly problems: Problem[] = []

  constructor(files: Record<string, string>, spec: LintSpec, limits: Limits) {
    this.#spec = spec
    this.#graph = new Graph(parseFiles(files, limits), this.#budget)
  }

  run(): void {
    for (const unit of this.#graph.units.values()) {
      this.#forbidden(unit)
      this.#leaks(unit)
      for (const f of this.#spec.functions ?? []) {
        const impl = unit.fns.get(f.name)
        if (impl) this.#function(unit, { ...f, needs: f.needs ?? [] }, impl)
      }
    }
  }

  #report(unit: Unit, n: Node, severity: Severity, message: string): void {
    const p = { file: unit.file.name, ...position(n), severity, message }
    const key = `${p.file}:${p.line}:${p.column}:${message}`
    if (this.#seen.has(key)) return
    this.#seen.add(key)
    this.problems.push(p)
  }

  #callee(unit: Unit, v: unknown): Callee | undefined {
    const own = nameOf(v)
    if (own === "fetch" && unit.sdkName(v) === undefined && !unit.helpers.has(own) && !unit.links.has(own))
      return { module: "http", name: "fetch" }
    const direct = unit.sdkName(v) ?? own
    if (direct !== undefined) return { module: "", name: direct }
    const m = member(v)
    if (!m || m.literal) return undefined
    const left = unit.sdkName(m.object) ?? nameOf(m.object)
    if (left === undefined) return undefined
    if (left === "checkpoint") return m.property === "soft" ? { module: "", name: "checkpoint.soft" } : undefined
    const known = unit.sdkName(m.object) !== undefined || Object.hasOwn(this.#spec.modules ?? {}, left)
    return known ? { module: left, name: m.property } : undefined
  }

  #host(c: Callee): { need?: string; mutates?: boolean } | undefined {
    const fns = this.#spec.modules?.[c.module]
    return fns && Object.hasOwn(fns, c.name) ? fns[c.name] : undefined
  }

  #forbidden(unit: Unit): void {
    walk(unit.file.program, this.#budget, (n) => {
      const name = nameOf(calleeOf(n))
      if (name === "eval" || name === "Function") {
        this.#report(unit, n, "error", `${name} runs code built at run time; skills may not use it`)
      }
      const computed =
        n.type === "ImportExpression"
          ? text(n.source) === undefined
          : name === "require" && text(nodes(n.arguments)[0]) === undefined
      if (computed) {
        const what = name ?? "import"
        this.#report(unit, n, "error", `${what} with a computed name; import modules by name`)
      }
      return true
    })
  }

  #fromSource(unit: Unit, v: unknown, secrets: Secrets): boolean {
    let n = unwrap(v)
    while (n?.type === "AwaitExpression") n = unwrap(n.argument)
    if (n?.type === "CallExpression") return this.#sourceCall(unit, n)
    return n?.type === "Identifier" && secrets.objects.has(n.name as string)
  }

  #sourceCall(unit: Unit, call: Node): boolean {
    const c = this.#callee(unit, call.callee)
    return c !== undefined && c.module !== "" && (this.#spec.sources ?? []).includes(c.module)
  }

  #bind(unit: Unit, target: unknown, init: unknown, secrets: Secrets): void {
    if (!this.#fromSource(unit, init, secrets)) {
      if (this.#secret(unit, init, secrets)) boundNames(target, secrets.values)
      return
    }
    const t = unwrap(target)
    if (t?.type === "Identifier") secrets.objects.add(t.name as string)
    else if (t?.type === "ObjectPattern") {
      for (const p of nodes(t.properties)) {
        if (p.type === "RestElement") boundNames(p.argument, secrets.objects)
        else if (isSecretPart(keyOf(p) ?? "value")) boundNames(p.value, secrets.values)
      }
    } else boundNames(target, secrets.values)
  }

  #secret(unit: Unit, v: unknown, secrets: Secrets): boolean {
    let found = false
    walk(v, this.#budget, (n) => {
      if (found || isFunction(n)) return false
      if (n.type === "CallExpression") found = this.#sourceCall(unit, n)
      else if (n.type === "Identifier") {
        const name = n.name as string
        found = secrets.values.has(name) || secrets.objects.has(name)
      } else {
        const m = member(n)
        if (!m) return true
        if (this.#fromSource(unit, m.object, secrets)) {
          found = isSecretPart(m.property)
          return false
        }
        found = secrets.named && CREDENTIAL.test(m.property)
      }
      return !found
    })
    return found
  }

  #isSink(c: Callee, sinks: string[] | null | undefined): boolean {
    return (sinks ?? []).some((s) => (s.endsWith(".*") ? c.module === s.slice(0, -2) : c.module === "" && c.name === s))
  }

  #secrets(unit: Unit, named: boolean): Secrets {
    const { program } = unit.file
    const secrets: Secrets = { values: new Set(), objects: new Set(), named }
    for (let round = 0; round < 8; round++) {
      const before = secrets.values.size + secrets.objects.size
      walk(program, this.#budget, (n) => {
        if (n.type === "VariableDeclarator" && n.init) this.#bind(unit, n.id, n.init, secrets)
        if (n.type === "AssignmentExpression") this.#bind(unit, n.left, n.right, secrets)
        return true
      })
      if (secrets.values.size + secrets.objects.size === before) break
    }
    return secrets
  }

  #leaks(unit: Unit): void {
    const secrets = this.#secrets(unit, true)
    const codes = this.#secrets(unit, false)
    walk(unit.file.program, this.#budget, (n) => {
      const c = n.type === "CallExpression" ? this.#callee(unit, n.callee) : undefined
      if (!c) return true
      const args = nodes(n.arguments)
      if (this.#isSink(c, this.#spec.sends) && args.some((a) => this.#secret(unit, a, codes)))
        this.#report(unit, n, "error", `a sign-in code reaches ${full(c)}; ${NO_SENDING}`)
      if (!this.#isSink(c, this.#spec.sinks)) return true
      const shown = full(c) === "step" ? args.slice(0, 1) : args
      if (shown.some((a) => this.#secret(unit, a, secrets))) {
        const what = `a sign-in code, password or token reaches ${full(c)}`
        this.#report(unit, n, "error", `${what}; never log, show or store codes and credentials`)
      }
      return true
    })
  }

  #summary(body: Body): Summary {
    const known = this.#summaries.get(body.node)
    if (known) return known
    const { unit } = body
    const s: Summary = { calls: [], refs: [] }
    const refer = (v: unknown): void => {
      const value = this.#graph.resolve(unit, v)
      if (value && "node" in value && value.node.type !== "ObjectExpression") s.refs.push(value)
    }
    walk(body.node, this.#budget, (n) => {
      if (n.type === "CallExpression") {
        const callee = this.#callee(unit, n.callee)
        if (callee && callee.module !== "") s.calls.push({ node: n, callee })
        const helper = unit.helpers.get(nameOf(n.callee) ?? "")
        if (helper) s.refs.push({ unit, node: helper })
      } else if (n.type === "MemberExpression" || (n.type === "Identifier" && unit.links.has(n.name as string))) {
        refer(n)
      }
      return true
    })
    this.#summaries.set(body.node, s)
    return s
  }

  #reachable(first: Body): Body[] {
    const bodies = [first]
    const seen = new Set([first.node])
    for (const body of bodies) {
      for (const ref of this.#summary(body).refs) {
        if (seen.has(ref.node) || bodies.length >= MAX_BODIES) continue
        seen.add(ref.node)
        bodies.push(ref)
      }
    }
    return bodies
  }

  #function(unit: Unit, f: Fn, impl: Node): void {
    const missing: Missing[] = []
    for (const body of this.#reachable({ unit, node: impl })) {
      for (const { node: call, callee } of this.#summary(body).calls) {
        const name = full(callee)
        const host = this.#host(callee)
        if (host?.mutates && !f.mutates) {
          const what = `${f.name} calls ${name}, which changes things; add mutates: true to its spec`
          this.#report(body.unit, call, "error", what)
        }
        if (host?.need && !granted(f.needs, host.need)) missing.push({ unit: body.unit, call, name, need: host.need })
        this.#address(body.unit, f, name, call)
        const rule = this.#spec.packages?.[name]
        const pkg = rule && text(nodes(call.arguments)[rule.arg])
        if (rule && pkg !== undefined && !granted(f.needs, rule.need + pkg)) {
          missing.push({ unit: body.unit, call, name, need: rule.need + pkg })
        }
      }
    }
    this.#needs(unit, f, impl, missing)
    new Order(f.name, (this.#spec.strict ?? []).includes(f.name), {
      callee: (n) => this.#callee(unit, n),
      acts: (c) => (this.#spec.actions ?? []).includes(c.module) && this.#host(c)?.mutates === true,
      report: (n, severity, message) => this.#report(unit, n, severity, message),
      budget: this.#budget,
    }).check(impl)
  }

  #address(unit: Unit, f: Fn, name: string, call: Node): void {
    const index = this.#spec.hostArgs?.[name]
    if (index === undefined) return
    const start = leading(nodes(call.arguments)[index])
    const host = start && hostOf(start.value)
    if (host !== undefined) {
      if (hostAllowed(this.#spec.hosts ?? [], host)) return
      this.#report(unit, call, "error", `${f.name} calls ${name} on ${host}, which is not in meta.hosts`)
    } else if (!start?.whole) {
      const fix = "start it with a literal https://host/ from meta.hosts"
      this.#report(unit, call, "warning", `${f.name} calls ${name} on an address built at run time; ${fix}`)
    }
  }

  #needs(unit: Unit, f: Fn, impl: Node, missing: Missing[]): void {
    if (missing.length === 0) return
    const at = missing.find((m) => m.unit === unit)?.call ?? impl
    const needs = [...new Set(missing.map((m) => m.need))]
    const calls = new Map<string, string>()
    for (const m of missing) {
      if (calls.has(m.name)) continue
      const where = m.unit === unit ? "" : ` (${m.unit.file.name}:${position(m.call).line})`
      calls.set(m.name, m.name + where)
    }
    const names = [...calls.values()]
    if (names.length > MAX_SHOWN + 1) names.splice(MAX_SHOWN, names.length, `${names.length - MAX_SHOWN} more`)
    const last = names.pop() ?? ""
    const list = names.length > 0 ? `${names.join(", ")} and ${last}` : last
    const meta = this.#spec.metaNeeds ?? []
    const where = meta.length > 0 && needs.some((n) => !meta.includes(n)) ? "needs and meta.needs" : "needs"
    const which = `${calls.size > 1 ? "need" : "needs"} ${needs.map((n) => JSON.stringify(n)).join(", ")}`
    const fix = `add ${needs.length > 1 ? "them" : "it"} to ${where}`
    this.#report(unit, at, "error", `${f.name} calls ${list}, which ${which}; ${fix}`)
  }
}

type OrderRules = {
  callee: (n: unknown) => Callee | undefined
  acts: (c: Callee) => boolean
  report: (n: Node, severity: Severity, message: string) => void
  budget: Budget
}

class Order {
  readonly #name: string
  readonly #severity: Severity
  readonly #rules: OrderRules
  #root: Node | undefined
  #depth = 0
  #pending: { node: Node; what: string } | undefined

  constructor(name: string, strict: boolean, rules: OrderRules) {
    this.#name = name
    this.#severity = strict ? "error" : "warning"
    this.#rules = rules
  }

  check(impl: Node): void {
    this.#root = impl
    this.#walk(impl)
    this.#flag()
  }

  #walk(v: unknown): void {
    walk(v, this.#rules.budget, (n) => this.#visit(n))
  }

  #flag(): void {
    if (this.#pending) {
      const { node, what } = this.#pending
      const why = `${this.#name}: ${what} is not followed by a checkpoint before the next action or the end`
      this.#rules.report(node, this.#severity, `${why}; add checkpoint(…) so a wrong screen stops the run here`)
    }
    this.#pending = undefined
  }

  #visit(n: Node): boolean {
    if (isFunction(n) && n !== this.#root) {
      this.#depth++
      this.#walk(n.params)
      this.#walk(n.body)
      this.#depth--
      return false
    }
    if (n.type === "ReturnStatement" && this.#depth === 0) {
      this.#walk(n.argument)
      this.#flag()
      return false
    }
    const c = n.type === "CallExpression" ? this.#rules.callee(n.callee) : undefined
    if (!c) return true
    if (STOPS.has(full(c))) {
      this.#walk(n.arguments)
      this.#pending = undefined
      return false
    }
    if (!this.#rules.acts(c)) return true
    this.#walk(n.arguments)
    this.#flag()
    this.#pending = { node: n, what: full(c) }
    return false
  }
}

export function analyze(files: Record<string, string>, spec: LintSpec, limits: Limits): Problem[] {
  const a = new Analyzer(files, spec, limits)
  a.run()
  return sortProblems(a.problems)
}
