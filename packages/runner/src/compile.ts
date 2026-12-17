import { extname } from "node:path"
import { PageError, toTsx } from "./mdx"
import { failure, Failure, type Problem } from "./wire"

const LOADERS: Record<string, "ts" | "tsx" | "js"> = {
  ".ts": "ts",
  ".tsx": "tsx",
  ".mdx": "tsx",
  ".js": "js",
  ".mjs": "js",
  ".cjs": "js",
}

const transpilers = new Map<string, Bun.Transpiler>()

function transpiler(name: string): Bun.Transpiler {
  const loader = LOADERS[extname(name)] ?? "ts"
  let t = transpilers.get(loader)
  if (!t) {
    t = new Bun.Transpiler({ loader, macro: false } as unknown as Bun.TranspilerOptions)
    transpilers.set(loader, t)
  }
  return t
}

type Located = { message: string; position: { line: number; column: number } | null }

function located(e: unknown): Located[] {
  if (e instanceof AggregateError) return e.errors.flatMap(located)
  if (typeof e !== "object" || e === null || !("message" in e)) return [{ message: String(e), position: null }]
  const position = "position" in e ? (e.position as Located["position"]) : null
  return [{ message: String(e.message), position }]
}

export function problemsFrom(file: string, e: unknown): Problem[] {
  const seen = new Set<number>()
  const out: Problem[] = []
  for (const { message, position } of located(e)) {
    const p: Problem = {
      file,
      line: Math.max(position?.line ?? 1, 1),
      column: Math.max(position?.column ?? 1, 1),
      severity: "error",
      message: /call stack|stack space/i.test(message) ? "This file is nested too deeply" : message,
    }
    if (seen.has(p.line)) continue
    seen.add(p.line)
    out.push(p)
  }
  return out
}

export function compileFailure(file: string, problems: Problem[]): Failure {
  const messages = problems.slice(0, 5).map((p) => `${p.file}:${p.line}:${p.column}: ${p.message}`)
  return new Failure({
    text: `scripthost: compile ${file}: ${messages.join("; ")}`,
    kinds: ["compile"],
    compile: { file, messages, problems },
  })
}

function jsonProblem(file: string, src: string, e: unknown): Problem {
  let lo = 0
  let hi = src.length
  if (e instanceof Error && /EOF/.test(e.message)) lo = hi
  const message = e instanceof Error ? e.message.replace(/^JSON Parse error: /, "") : "invalid JSON"
  const failsEarly = (end: number): boolean => {
    try {
      JSON.parse(src.slice(0, end))
      return false
    } catch (cut) {
      return cut instanceof Error && cut.message === (e as Error).message
    }
  }
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (failsEarly(mid)) hi = mid
    else lo = mid + 1
  }
  const before = src.slice(0, Math.min(lo, src.length)).split("\n")
  return { file, line: before.length, column: (before.at(-1)?.length ?? 0) + 1, severity: "error", message }
}

export function compileProblems(file: string, src: string): Problem[] {
  if (extname(file) === ".json") {
    try {
      JSON.parse(src)
      return []
    } catch (e) {
      return [jsonProblem(file, src, e)]
    }
  }
  try {
    transpiler(file).transformSync(codeOf(file, src))
    return []
  } catch (e) {
    if (e instanceof PageError) return e.problems.map((p) => Object.assign(p, { file }))
    return problemsFrom(file, e)
  }
}

/** The code of a file: a page is turned into a module, any other file is what it says. */
export function codeOf(file: string, src: string): string {
  if (extname(file) !== ".mdx") return src
  return toTsx(src, (code, line) => {
    try {
      transpiler(".tsx").transformSync(code)
      return []
    } catch (e) {
      return problemsFrom(file, e).map((p) => Object.assign(p, { line: p.line + line - 1 }))
    }
  })
}

export const hasElements = (file: string): boolean => [".tsx", ".mdx"].includes(extname(file))

/** Where a file is written for Bun, which does not know pages. */
export const writtenAs = (file: string): string => (extname(file) === ".mdx" ? `${file}.tsx` : file)

/** What Bun's scan adds to a file with elements, whatever runtime the file names. */
const REACT = new Set(["react", "react/jsx-runtime", "react/jsx-dev-runtime"])
const JSX = "/** @jsxRuntime automatic @jsxImportSource popcan */"

/** A file as Bun gets it: elements are made by popcan's own JSX runtime. */
export function loadable(file: string, src: string): string {
  return hasElements(file) ? JSX + codeOf(file, src) : src
}

export function importsOf(file: string, src: string): string[] {
  if (extname(file) === ".json") return []
  try {
    return transpiler(file)
      .scanImports(codeOf(file, src))
      .map((i) => i.path)
      .filter((p) => !(REACT.has(p) && hasElements(file) && !/["'`]react/.test(src)))
  } catch {
    throw failure("compile", file)
  }
}

const SDK_IMPORT = /import\s*\{([^}]{0,4000})\}\s*from\s*["']popcan/g

export function sdkNames(src: string): string[] {
  return [...src.matchAll(SDK_IMPORT)].flatMap(([, names = ""]) =>
    names.split(",").map((n) => n.trim().split(/\s/)[0] ?? ""),
  )
}
