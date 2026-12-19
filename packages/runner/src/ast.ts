import { Parser } from "acorn"
import { tsPlugin } from "@sveltejs/acorn-typescript"
import { codeOf, compileFailure, compileProblems, hasElements } from "./compile"
import { cleanPath } from "./paths"
import { failure, type Limits } from "./wire"

export type Node = {
  type: string
  start: number
  end: number
  loc: { start: { line: number; column: number } }
  [key: string]: unknown
}

export type File = { name: string; src: string; program: Node }

const SOURCE = /\.(ts|tsx|js|mjs|cjs|mdx)$/
const TEST = /\.test\.(ts|tsx|js)$/
const EXPRESSIONS = new Set([
  "TSAsExpression",
  "TSSatisfiesExpression",
  "TSNonNullExpression",
  "TSTypeAssertion",
  "TSInstantiationExpression",
  "ChainExpression",
  "ParenthesizedExpression",
])
const VALUES = new Set([
  ...EXPRESSIONS,
  "TSEnumDeclaration",
  "TSEnumBody",
  "TSEnumMember",
  "TSModuleDeclaration",
  "TSModuleBlock",
  "TSParameterProperty",
  "TSExportAssignment",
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

const TypeScript = Parser.extend(tsPlugin())
const TypeScriptJSX = Parser.extend(tsPlugin({ jsx: {} }))

export function isNode(v: unknown): v is Node {
  return typeof v === "object" && v !== null && typeof (v as Node).type === "string"
}

export function lintable(name: string, src: string, limits: Limits): boolean {
  if (!SOURCE.test(name) && !name.endsWith(".json")) return false
  try {
    cleanPath(name)
  } catch {
    return false
  }
  return Buffer.byteLength(src) <= limits.sourceBytes
}

export function parseFiles(files: Record<string, string>, limits: Limits): Map<string, File> {
  const out = new Map<string, File>()
  for (const name of Object.keys(files).toSorted()) {
    const src = files[name] ?? ""
    if (!SOURCE.test(name) || TEST.test(name) || !lintable(name, src, limits)) continue
    const problems = compileProblems(name, src)
    if (problems.length > 0) throw compileFailure(name, problems)
    const code = codeOf(name, src)
    out.set(name, { name, src: code, program: parse(name, code) })
  }
  return out
}

export type Comment = { line: number; lines: number }

/** The comments of a file that already parsed, with the line each starts on and how many lines it takes. */
export function commentsOf(name: string, src: string): Comment[] {
  const out: Comment[] = []
  try {
    parse(name, src, (_block, body, _start, _end, at) => {
      out.push({ line: at?.line ?? 1, lines: body.split("\n").filter((r) => r.trim() !== "").length || 1 })
    })
  } catch {
    return []
  }
  return out
}

type OnComment = (block: boolean, text: string, start: number, end: number, at?: { line: number }) => void

function parse(name: string, src: string, onComment?: OnComment): Node {
  const parser = hasElements(name) ? TypeScriptJSX : TypeScript
  try {
    return parser.parse(src, {
      ecmaVersion: "latest",
      sourceType: "module",
      locations: true,
      allowHashBang: true,
      ...(onComment === undefined ? {} : { onComment }),
    }) as unknown as Node
  } catch (e) {
    const at = (e as { loc?: { line: number; column: number } }).loc
    const message = (e as Error).message.replace(/ \(\d+:\d+\)$/, "")
    if (/stack/i.test(message)) throw failure("tooLarge", "nested too deeply")
    throw compileFailure(name, [
      { file: name, line: at?.line ?? 1, column: (at?.column ?? 0) + 1, severity: "error", message },
    ])
  }
}

export class Budget {
  #left: number

  constructor(steps: number) {
    this.#left = steps
  }

  spend(): void {
    if (--this.#left < 0) throw failure("tooLarge", "too much code to check")
  }
}

function skipped(n: Node, key: string): boolean {
  if (TYPES.has(key)) return true
  if (n.computed === true) return false
  switch (n.type) {
    case "MemberExpression":
      return key === "property"
    case "Property":
    case "MethodDefinition":
    case "PropertyDefinition":
      return key === "key"
    case "LabeledStatement":
    case "BreakStatement":
    case "ContinueStatement":
      return key === "label"
    default:
      return false
  }
}

export function walk(root: unknown, budget: Budget, visit: (n: Node) => boolean): void {
  if (Array.isArray(root)) {
    for (const x of root) walk(x, budget, visit)
    return
  }
  if (!isNode(root)) return
  budget.spend()
  if (root.type.startsWith("TS") && !VALUES.has(root.type)) return
  if (root.type === "ImportDeclaration" || root.type === "ExportAllDeclaration" || root.type === "ExportSpecifier")
    return
  if (!visit(root)) return
  for (const key of Object.keys(root)) {
    const v = root[key]
    if (typeof v === "object" && v !== null && !skipped(root, key)) walk(v, budget, visit)
  }
}

export function unwrap(v: unknown): Node | undefined {
  let n = isNode(v) ? v : undefined
  while (n && EXPRESSIONS.has(n.type)) n = n.expression as Node
  return n
}

export function nodes(v: unknown): Node[] {
  return Array.isArray(v) ? v.filter(isNode) : []
}

export function nameOf(v: unknown): string | undefined {
  const n = unwrap(v)
  return n?.type === "Identifier" ? (n.name as string) : undefined
}

export function member(v: unknown): { object: Node; property: string; literal: boolean } | undefined {
  const n = unwrap(v)
  if (n?.type !== "MemberExpression") return undefined
  const object = unwrap(n.object)
  if (!object) return undefined
  if (n.computed === true) {
    const property = text(n.property)
    return property === undefined ? undefined : { object, property, literal: true }
  }
  return { object, property: (n.property as Node).name as string, literal: false }
}

export function text(v: unknown): string | undefined {
  const n = unwrap(v)
  return n?.type === "Literal" && typeof n.value === "string" ? n.value : undefined
}

export function keyOf(property: Node): string | undefined {
  if (property.computed === true) return undefined
  const key = property.key as Node
  return key.type === "Identifier" ? (key.name as string) : key.type === "Literal" ? String(key.value) : undefined
}

export function isFunction(n: Node | undefined): boolean {
  return n?.type === "FunctionExpression" || n?.type === "ArrowFunctionExpression" || n?.type === "FunctionDeclaration"
}

export function calleeOf(n: Node): Node | undefined {
  return n.type === "CallExpression" || n.type === "NewExpression" ? unwrap(n.callee) : undefined
}

export function position(n: Node): { line: number; column: number } {
  return { line: n.loc.start.line, column: n.loc.start.column + 1 }
}
