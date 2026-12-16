import { Budget, keyOf, lintable, type Node, nodes, parseFiles, position, walk } from "./ast"
import { compileProblems } from "./compile"
import type { Limits, Problem } from "./wire"

const MAX_PROBLEMS = 100
const MAX_NODES = 2_000_000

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

export function lint(files: Record<string, string>, limits: Limits): Problem[] {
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
      walk(program, new Budget(MAX_NODES), (n) => {
        if (n.type === "ObjectExpression") out.push(...duplicateKeys(name, n))
        return true
      })
    } catch {
      continue
    }
  }
  return sortProblems(out)
}
