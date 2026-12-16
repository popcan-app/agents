import { posix } from "node:path"
import { failure } from "./wire"

export const IMPORT_HINT =
  'the SDK module is "popcan" (import { fn, s, devices } from "popcan") and the skill\'s own files are imported with ./ or ../'

const ENDINGS = ["", ".ts", ".tsx", ".js", "/index.ts", ".json"]

export function cleanPath(p: string): string {
  const clean = posix.normalize(p)
  if (
    p === "" ||
    p.length > 200 ||
    /[\\\0:]/.test(p) ||
    p.startsWith("/") ||
    clean.split("/").some((seg) => seg === "" || seg.startsWith("."))
  ) {
    throw failure("badPath")
  }
  return clean
}

export function isRelative(spec: string): boolean {
  return spec.startsWith("./") || spec.startsWith("../")
}

export function findFile(clean: string, has: (name: string) => boolean): string | undefined {
  return ENDINGS.map((end) => clean + end).find(has)
}

export function resolveEntry(entry: string, has: (name: string) => boolean): string {
  const found = findFile(cleanPath(entry), has)
  if (found === undefined) throw failure("notFound", `module "${entry.slice(0, 100)}" is not a file of the skill`)
  return found
}

export function resolveImport(spec: string, from: string, has: (name: string) => boolean): string {
  const shown = `module "${spec.slice(0, 100)}" imported by ${from}`
  if (!isRelative(spec)) throw failure(["script", "notFound"], `${shown}; ${IMPORT_HINT}`)
  const found = findFile(cleanPath(posix.join(posix.dirname(from), spec)), has)
  if (found === undefined) throw failure(["script", "notFound"], `${shown} is not a file of the skill`)
  return found
}
