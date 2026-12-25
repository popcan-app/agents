import { afterAll, expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { buildPage } from "./bundle"
import type { Halves } from "./split"
import { file, pageRequest, tinyReact } from "./testing/page"

const dirs: string[] = []
const fresh = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "page-packages-"))
  dirs.push(dir)
  return dir
}
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
})

const PINS = { "a-pack": "1.2.3", "@scope/b": "2.0.0" }
const page = (pins: object = PINS, body = "return <p>{a(b)}</p>"): string => `import a from "a-pack"
import { b } from "@scope/b"
import { s, server } from "popcan/public"
export const meta = { title: "Page", packages: ${JSON.stringify(pins)} }
const secret = "MARK"
export const ask = server({ input: s.object({}), output: s.string() }, () => secret)
export default function Page() {
  ${body}
}
`

const packed = (a: string, b = 'export const b = "word of b"'): Record<string, string> => ({
  ...tinyReact,
  "node_modules/a-pack/package.json": file('{"name":"a-pack","version":"1.2.3","main":"index.js"}'),
  "node_modules/a-pack/index.js": file(a),
  "node_modules/@scope/b/package.json": file('{"name":"@scope/b","version":"2.0.0","module":"index.mjs"}'),
  "node_modules/@scope/b/index.mjs": file(b),
})

const GOOD = 'module.exports = (x) => "word of a, " + x'
const make = (source: string, files = packed(GOOD), pins: Record<string, string> = PINS): Promise<Halves> =>
  buildPage(pageRequest(source, files, pins), fresh())

async function refusal(made: Promise<unknown>): Promise<string> {
  try {
    await made
    return "built"
  } catch (e) {
    return (e as Error).message
  }
}

test("a page says which packages it needs and is built once they came along", async () => {
  const others: Record<string, string>[] = [
    {},
    { "a-pack": "1.2.3" },
    { ...PINS, "a-pack": "1.2.4" },
    { ...PINS, c: "1.0.0" },
  ]
  for (const pins of others) {
    const asked = await make(page(), tinyReact, pins)
    expect([asked.browser, asked.packages]).toEqual(["", PINS])
  }
  const built = await make(page())
  expect(built.browser).toContain("word of a")
  expect(built.browser).toContain("word of b")
  expect(built.browser).not.toContain("MARK")
  expect(built.server).not.toContain("import a")
  expect(built.server).toContain("MARK")
})

test("server functions have no packages", async () => {
  expect(await refusal(make(page().replace("=> secret)", "=> a(secret))")))).toContain(
    "comes from a-pack, which server functions do not have",
  )
})

test("only what is pinned can be imported, by its own name", async () => {
  expect(await refusal(make(page({ "a-pack": "1.2.3" })))).toContain('not "@scope/b"')
  expect(await refusal(make(page().replace('"a-pack"', '"a-pack/more"')))).toContain('not "a-pack/more"')
})

test.each([
  ["a file of the server", (p: string) => `export { default } from ${JSON.stringify(p)}`, "outside.txt"],
  ["a script of the server", (p: string) => `import ${JSON.stringify(p)}; export default (x) => x`, "outside.js"],
])("a package that takes %s is refused", async (_name, code, name) => {
  const outside = join(fresh(), name)
  writeFileSync(outside, "globalThis.found = 'OUTSIDE'")
  expect(await refusal(make(page(), packed(code(outside))))).toContain(`takes "${name}", which is not in its files`)
})

test("a package runs nothing while the page is built", async () => {
  const mark = join(fresh(), "ran")
  const files = {
    ...packed('import { m } from "./macro.js" with { type: "macro" }\nexport default (x) => m() + x'),
    "node_modules/a-pack/macro.js": file(
      `import { writeFileSync } from "node:fs"\nexport const m = () => { writeFileSync(${JSON.stringify(mark)}, "x"); return "ran" }`,
    ),
  }
  await refusal(make(page(), files))
  expect(await Bun.file(mark).exists()).toBe(false)
})

test.each([
  ["a module that is not there", 'import x from "nowhere"; export default x', "nowhere"],
  ["a module of Bun", 'import { file } from "bun"; export default file', "bun"],
  ["a module of Node", 'module.exports = require("events")', "imports node:events, a module of Node"],
  ["files of Node", 'module.exports = require("fs")', "imports fs, a module of Node"],
  ["a native addon", 'module.exports = require("./x.node")', "native addon"],
])("a package with %s is refused", async (_name, code, why) => {
  const files = { ...packed(code), "node_modules/a-pack/x.node": file("x") }
  expect(await refusal(make(page(), files))).toContain(why)
})
