import { readdirSync, readFileSync } from "node:fs"
import { dirname, join, relative } from "node:path"
import type { PageRequest } from "../bundle"

const SOURCE = /\.(js|json)$/

export const booking = readFileSync(join(import.meta.dir, "../../testdata/booking.tsx"), "utf8")

function packageFiles(name: string, from: string): Record<string, string> {
  const dir = dirname(Bun.resolveSync(`${name}/package.json`, from))
  const paths = readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && SOURCE.test(e.name))
    .map((e) => join(e.parentPath, e.name))
  return Object.fromEntries(
    paths.map((p) => [`node_modules/${name}/${relative(dir, p)}`, readFileSync(p).toString("base64")]),
  )
}

/** The files of React as the server sends them. */
export function react(): Record<string, string> {
  const dom = dirname(Bun.resolveSync("react-dom/package.json", import.meta.dir))
  return {
    ...packageFiles("react", import.meta.dir),
    ...packageFiles("react-dom", import.meta.dir),
    ...packageFiles("scheduler", dom),
  }
}

export const file = (text: string): string => Buffer.from(text).toString("base64")

/** A React of a few lines that draws once, runs effects and hands what was drawn to globalThis.drawn. */
export const tinyReact: Record<string, string> = {
  "node_modules/react/package.json": file('{"name":"react","version":"1.0.0","main":"index.js"}'),
  "node_modules/react/index.js": file(`export const useState = (v) => [v, () => {}]
export const useEffect = (f) => { f() }
export class Component {}
export const createElement = (type, props) => typeof type === "function" ? type(props ?? {}) : { type, props }
`),
  "node_modules/react/jsx-runtime.js": file(`import { createElement } from "./index.js"
export const Fragment = "fragment"
export const jsx = createElement
export const jsxs = createElement
`),
  "node_modules/react-dom/package.json": file('{"name":"react-dom","version":"1.0.0"}'),
  "node_modules/react-dom/client.js": file(
    "export const createRoot = () => ({ render: (tree) => { globalThis.drawn = tree } })\n",
  ),
}

export const pageRequest = (source: string, files = tinyReact, packages?: Record<string, string>): PageRequest => ({
  version: 1,
  op: "page",
  source,
  packages,
  files,
})
