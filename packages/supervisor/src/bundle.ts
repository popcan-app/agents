import { mkdirSync, realpathSync, writeFileSync } from "node:fs"
import { builtinModules } from "node:module"
import { dirname, join, posix, relative, resolve } from "node:path"
import { CALL, type Halves, split, SplitError } from "./split"

export const BUNDLE_VERSION = 1
export const MAX_FILES = 20_000
export const MAX_INPUT = 24 << 20
export const MAX_OUTPUT = 4 << 20
export const MAX_IMPORTS = 40
export const MAX_WASM = 2 << 20
export const MAX_FRAME = 32 << 20

const MAX_PATH = 400
const MAX_TEXT = 2000
const MAX_LOGS = 5
const ROOT = "pkg"
const ENTRY = "entry.js"
const MODULES = "node_modules/"
const NAME = /^(@[a-z0-9~-][a-z0-9._~-]*\/)?[a-z0-9~-][a-z0-9._~-]*$/
const SKIPPED = new Set(["bunfig.toml", "tsconfig.json", "jsconfig.json", ".npmrc"])
const CLOSED = new Set([
  "fs",
  "child_process",
  "net",
  "tls",
  "dgram",
  "worker_threads",
  "vm",
  "cluster",
  "module",
  "v8",
  "wasi",
])
const BUILTIN = new Set(builtinModules.map((m) => m.replace(/^node:/, "")))

export type BundleRequest = { version: number; op: "bundle"; imports: string[]; files: Record<string, string> }

export type PageRequest = {
  version: number
  op: "page"
  source: string
  /** The packages whose files came along beside those of React. */
  packages?: Record<string, string>
  files: Record<string, string>
}

export class Refusal extends Error {}

const refuse = (text: string): never => {
  throw new Refusal(text.length > MAX_TEXT ? text.slice(0, MAX_TEXT) : text)
}

export function validName(name: string): boolean {
  return name.length <= 214 && NAME.test(name) && !name.startsWith("popcan")
}

/** Whether a name is a module of Node or Bun: a module may not pin one, since the runtime's own always wins. */
export function builtin(name: string): boolean {
  return name === "bun" || name.startsWith("bun:") || BUILTIN.has(name.replace(/^node:/, ""))
}

/** The package a file of the tree belongs to, or undefined for a path that is not one of a package. */
export function packageOf(path: string): string | undefined {
  if (
    !path.startsWith(MODULES) ||
    path.length > MAX_PATH ||
    /[\\\0:]/.test(path) ||
    path.split("/").some((s) => s === "" || s === "." || s === "..")
  )
    return undefined
  const parts = path.slice(MODULES.length).split("/")
  const name = parts[0]?.startsWith("@") ? `${parts[0]}/${parts[1] ?? ""}` : (parts[0] ?? "")
  const rest = parts.slice(name.split("/").length)
  if (!validName(name) || rest.length === 0 || rest.includes("node_modules")) return undefined
  return name
}

/** What a package may not import, by its bare name: the plan's list, the runner's closed modules and Bun's own. */
export function closed(spec: string): boolean {
  const name = spec.replace(/^node:/, "")
  const top = name.split("/")[0] ?? ""
  return spec === "bun" || spec.startsWith("bun:") || CLOSED.has(top)
}

export function checkRequest(req: BundleRequest): void {
  if (req.version !== BUNDLE_VERSION || req.op !== "bundle") refuse("bundle: protocol version")
  const imports = Array.isArray(req.imports) ? req.imports : []
  if (imports.length === 0 || imports.length > MAX_IMPORTS) refuse("bundle: between 1 and 40 imports")
  if (new Set(imports).size !== imports.length) refuse("bundle: an import is named twice")
  for (const name of imports) {
    if (typeof name !== "string" || !validName(name)) refuse(`bundle: ${JSON.stringify(name)} is not a package name`)
    if (builtin(name)) refuse(`bundle: ${name} is a module of Node or Bun, not a package to pin`)
  }
  checkFiles(req.files)
}

function checkFiles(tree: Record<string, string>): void {
  const files = Object.entries(tree ?? {})
  if (files.length > MAX_FILES) refuse("bundle: too many files")
  for (const [path, data] of files) {
    if (packageOf(path) === undefined)
      refuse(`bundle: ${JSON.stringify(path.slice(0, 200))} is not a file of a package`)
    if (typeof data !== "string") refuse("bundle: a file is not text")
  }
}

function place(files: Record<string, string>, root: string): void {
  let total = 0
  for (const [path, data] of Object.entries(files)) {
    if (SKIPPED.has(posix.basename(path))) continue
    const bytes = Buffer.from(data, "base64")
    total += bytes.length
    if (total > MAX_INPUT) refuse("bundle: the packages are larger than 24 MiB")
    const to = join(root, path)
    mkdirSync(dirname(to), { recursive: true })
    writeFileSync(to, bytes)
  }
}

/** Writes the packages into dir and bundles the imports into one ES module whose default export maps each import to its namespace. */
export async function bundle(req: BundleRequest, dir: string): Promise<string> {
  checkRequest(req)
  const root = join(dir, ROOT)
  place(req.files, root)
  for (const name of req.imports) {
    if (!Object.keys(req.files).some((p) => p.startsWith(`${MODULES}${name}/`))) refuse(`bundle: ${name} has no files`)
  }
  const lines = req.imports.map((name, i) => `import * as m${i} from ${JSON.stringify(name)}`)
  const map = req.imports.map((name, i) => `${JSON.stringify(name)}: m${i}`).join(", ")
  writeFileSync(join(root, ENTRY), `${lines.join("\n")}\nexport default { ${map} }\n`)
  const out = await Bun.build({
    entrypoints: [join(root, ENTRY)],
    root,
    target: "bun",
    format: "esm",
    throw: false,
    metafile: true,
    packages: "bundle",
    minify: { whitespace: true, syntax: true },
    define: { "process.env.NODE_ENV": '"production"' },
    plugins: [vet],
  })
  built(out, dir)
  for (const [file, input] of Object.entries(out.metafile?.inputs ?? {})) {
    for (const i of input.imports) {
      if (!i.external) continue
      const by = packageOf(file.replace(/^pkg\//, "")) ?? file
      if (closed(i.path) || closed(i.original ?? ""))
        refuse(`bundle: ${by} imports ${i.original ?? i.path}, which a package may not use`)
      if (!BUILTIN.has(i.path.replace(/^node:/, "")))
        refuse(`bundle: ${by} imports ${i.original ?? i.path}, which is not in the lock`)
    }
  }
  if (out.outputs.length !== 1 || out.outputs[0]?.kind !== "entry-point")
    refuse("bundle: the packages need files beside their code")
  const code = (await out.outputs[0]?.text()) ?? ""
  if (Buffer.byteLength(code) > MAX_OUTPUT) refuse("bundle: the bundle is larger than 4 MiB")
  return code
}

function built(out: Bun.BuildOutput, dir: string): void {
  if (out.success) return
  const logs = out.logs.slice(0, MAX_LOGS).map((l) => shown(l, dir))
  refuse(`bundle: ${logs.join("; ")}`)
}

const OWN = new Set(["page.tsx", "client.js", ENTRY])
const JSX = "/** @jsxRuntime automatic @jsxImportSource react */"
const START = `import { createElement } from "react"
import { createRoot } from "react-dom/client"
import Page from "./page.tsx"
createRoot(document.getElementById("root")).render(createElement(Page))
`
const CLIENT = `const codes = ["input", "often", "day", "later", "failed"]
class CallError extends Error {
  constructor(code) {
    super("call failed: " + code)
    this.name = "CallError"
    this.code = code
  }
}
export const ${CALL} = (name) => async (input) => {
  const body = JSON.stringify(input ?? {})
  let answer
  try {
    answer = await fetch("call/" + name, { method: "POST", headers: { "content-type": "application/json" }, body })
  } catch {
    throw new CallError("later")
  }
  const said = await answer.json().catch(() => undefined)
  if (answer.ok && said !== undefined) return said
  if (codes.includes(said?.error)) throw new CallError(said.error)
  throw new CallError(answer.status > 501 ? "later" : "failed")
}
`

const same = (a: Record<string, string>, b: Record<string, string>): boolean =>
  Object.keys(a).length === Object.keys(b).length && Object.entries(a).every(([name, v]) => b[name] === v)

/**
 * Splits a page and bundles its browser half with React and its packages, whose files come with the request. The server
 * half stays source. When the page pins other packages than came along, browser is empty and packages says which it needs.
 */
export async function buildPage(req: PageRequest, dir: string): Promise<Halves> {
  if (req.version !== BUNDLE_VERSION || req.op !== "page" || typeof req.source !== "string")
    refuse("bundle: protocol version")
  checkFiles(req.files)
  const halves = halve(req.source)
  if (!same(halves.packages, req.packages ?? {})) return { ...halves, browser: "" }
  const root = join(dir, ROOT)
  mkdirSync(root, { recursive: true })
  place(req.files, root)
  writeFileSync(join(root, "page.tsx"), JSX + halves.browser)
  writeFileSync(join(root, "client.js"), CLIENT)
  writeFileSync(join(root, ENTRY), START)
  const out = await Bun.build({
    entrypoints: [join(root, ENTRY)],
    root,
    target: "browser",
    format: "esm",
    throw: false,
    metafile: true,
    packages: "bundle",
    env: "disable",
    sourcemap: "none",
    minify: true,
    define: { "process.env.NODE_ENV": '"production"' },
    plugins: [vet],
  })
  built(out, dir)
  const real = realpathSync(root)
  for (const [file, input] of Object.entries(out.metafile?.inputs ?? {})) {
    if (file.startsWith("node:"))
      refuse(`bundle: a package imports ${file}, a module of Node, which a page does not have`)
    const path = relative(real, resolve(file))
    if (!OWN.has(path) && packageOf(path) === undefined)
      refuse(`bundle: a package takes ${JSON.stringify(posix.basename(file).slice(0, 200))}, which is not in its files`)
    const open = input.imports.find((i) => i.external)
    if (open && BUILTIN.has(open.path.replace(/^node:/, "")))
      refuse(`bundle: a package imports ${open.path}, a module of Node, which a page does not have`)
    if (open) refuse(`bundle: the page imports ${open.original ?? open.path}, which is not in its packages`)
  }
  if (out.outputs.length !== 1 || out.outputs[0]?.kind !== "entry-point")
    refuse("bundle: the page needs files beside its code")
  const browser = (await out.outputs[0]?.text()) ?? ""
  if (Buffer.byteLength(browser) > MAX_OUTPUT) refuse("bundle: the page is larger than 4 MiB")
  return { ...halves, browser }
}

function halve(source: string): Halves {
  try {
    return split(source)
  } catch (e) {
    if (e instanceof SplitError) return refuse(`page: ${e.message}`)
    throw e
  }
}

const vet: Bun.BunPlugin = {
  name: "popcan-vet",
  setup(build) {
    build.onLoad({ filter: /\.node$/ }, (a) => {
      throw new Error(`${a.path.replace(/^.*\/node_modules\//, "")} is a native addon`)
    })
    build.onLoad({ filter: /\.wasm$/ }, async (a) => {
      const bytes = await Bun.file(a.path).bytes()
      if (bytes.length > MAX_WASM) throw new Error("a WebAssembly file is larger than 2 MiB")
      const text = JSON.stringify(Buffer.from(bytes).toString("base64"))
      return { loader: "js", contents: `export default Uint8Array.from(atob(${text}), (c) => c.charCodeAt(0))\n` }
    })
  },
}

function shown(log: unknown, dir: string): string {
  return String(log).replaceAll(`${dir}/`, "").replaceAll(dir, "").slice(0, 400)
}

/** Reads one frame, keeping the chunks and joining them once, so a large request costs its own size and no more. */
export async function readFrame(input: AsyncIterable<Uint8Array>): Promise<unknown> {
  const chunks: Uint8Array[] = []
  let total = 0
  let size = -1
  for await (const chunk of input) {
    chunks.push(chunk)
    total += chunk.length
    if (size < 0 && total >= 4) {
      size = Buffer.concat(chunks, 4).readUInt32BE(0)
      if (size > MAX_FRAME) refuse("bundle: frame too large")
    }
    if (size >= 0 && total >= 4 + size)
      return JSON.parse(new TextDecoder().decode(Buffer.concat(chunks, total).subarray(4, 4 + size)))
  }
  return refuse("bundle: no request")
}

function frame(v: unknown): Uint8Array {
  const body = new TextEncoder().encode(JSON.stringify(v))
  const out = new Uint8Array(4 + body.length)
  new DataView(out.buffer).setUint32(0, body.length)
  out.set(body, 4)
  return out
}

/** One bundle session: a request on standard input, one done on standard output. */
export async function serve(dir: string): Promise<never> {
  let done: unknown
  try {
    const req = (await readFrame(Bun.stdin.stream())) as BundleRequest | PageRequest
    const value = req.op === "page" ? await buildPage(req, dir) : { code: await bundle(req, dir) }
    done = { kind: "done", value }
  } catch (e) {
    const text =
      e instanceof Refusal ? e.message : `bundle: ${String((e as Error | undefined)?.message ?? e).slice(0, MAX_TEXT)}`
    done = { kind: "done", err: { text, kinds: [e instanceof Refusal ? "invalid" : "panic"] } }
  }
  await Bun.write(Bun.stdout, frame(done))
  process.exit(0)
}
