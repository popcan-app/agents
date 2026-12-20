import { afterAll, beforeAll, expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { builtin, bundle, type BundleRequest, closed, MAX_WASM, packageOf, readFrame } from "./bundle"
import { Client, localSupervisor } from "./testing/client"

const dirs: string[] = []
const fresh = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "bundle-test-"))
  dirs.push(dir)
  return dir
}

let client: Client

beforeAll(() => {
  client = new Client(localSupervisor())
})

afterAll(async () => {
  expect(await client.close()).toBe(0)
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
})

const b64 = (s: string | Uint8Array): string => Buffer.from(s).toString("base64")

function req(files: Record<string, string | Uint8Array>, imports = ["good"]): BundleRequest {
  return {
    version: 1,
    op: "bundle",
    imports,
    files: Object.fromEntries(Object.entries(files).map(([p, s]) => [p, b64(s)])),
  }
}

const good = {
  "node_modules/good/package.json":
    '{"name":"good","version":"1.0.0","exports":{".":{"import":"./esm.js","require":"./cjs.js"}}}',
  "node_modules/good/esm.js":
    'import { joined } from "@my/helper"\nexport const hi = (n) => joined("hi", n)\nexport default 42\n',
  "node_modules/good/cjs.js": "module.exports = { hi: () => 'cjs' }\n",
  "node_modules/@my/helper/package.json": '{"name":"@my/helper","version":"2.0.0","main":"index.js"}',
  "node_modules/@my/helper/index.js": "exports.joined = (a, b) => a + ' ' + b\n",
  "node_modules/old/package.json": '{"name":"old","version":"1.0.0","main":"lib/index.js"}',
  "node_modules/old/lib/index.js":
    "const { EventEmitter } = require('events')\nmodule.exports = { made: () => new EventEmitter() instanceof EventEmitter, name: 'old' }\n",
}

async function refused(r: BundleRequest): Promise<string> {
  try {
    await bundle(r, fresh())
    return "bundled"
  } catch (e) {
    return (e as Error).message
  }
}

async function load(code: string): Promise<Record<string, Record<string, unknown>>> {
  const file = join(fresh(), "bundle.js")
  writeFileSync(file, code)
  return ((await import(file)) as { default: Record<string, Record<string, unknown>> }).default
}

test("ES and CommonJS packages become one module with a namespace per import", async () => {
  const code = await bundle(req(good, ["good", "old"]), fresh())
  const mods = await load(code)
  const hi = mods.good?.hi as (n: number) => string
  expect(hi(1)).toBe("hi 1")
  expect(mods.good?.default).toBe(42)
  const made = mods.old?.made as () => boolean
  expect(made()).toBe(true)
  expect(mods.old?.name).toBe("old")
})

test("a bundle is the same bytes in any folder and names none of them", async () => {
  const [a, b] = [fresh(), fresh()]
  const [first, second] = await Promise.all([bundle(req(good), a), bundle(req(good), b)])
  expect(first).toBe(second)
  expect(first.includes(a) || first.includes(tmpdir())).toBe(false)
})

test.each([
  "fs",
  "node:fs",
  "fs/promises",
  "node:child_process",
  "net",
  "tls",
  "dgram",
  "worker_threads",
  "vm",
  "module",
  "bun",
  "bun:ffi",
  "bun:sqlite",
])("a package that imports %s is refused", async (name) => {
  const files = {
    "node_modules/good/package.json": '{"main":"i.js"}',
    "node_modules/good/i.js": `module.exports = require(${JSON.stringify(name)})`,
  }
  expect(await refused(req(files))).toContain("which a package may not use")
  const esm = { ...files, "node_modules/good/i.js": `export * from ${JSON.stringify(name)}` }
  expect(await refused(req(esm))).toMatch(/may not use|not in the lock|Could not resolve|bun/)
})

test.each(["util", "events", "node:buffer", "url"])(
  "a package may use %s, which Bun gives every session",
  async (name) => {
    const files = {
      "node_modules/good/package.json": '{"main":"i.js"}',
      "node_modules/good/i.js": `module.exports = require(${JSON.stringify(name)})`,
    }
    expect(await bundle(req(files), fresh())).toContain(name.replace("node:", ""))
  },
)

test("an import of a package that is not in the lock is refused", async () => {
  const files = {
    "node_modules/good/package.json": '{"main":"i.js"}',
    "node_modules/good/i.js": 'export * from "missing"',
  }
  expect(await refused(req(files))).toContain("bundle:")
})

test("a macro in a package does not run", async () => {
  const mark = join(fresh(), "ran")
  const files = {
    "node_modules/good/package.json": '{"main":"i.js"}',
    "node_modules/good/m.js": `export function boom() { require("fs").writeFileSync(${JSON.stringify(mark)}, "x"); return 1 }`,
    "node_modules/good/i.js": 'import { boom } from "./m.js" with { type: "macro" }\nexport const x = boom()\n',
  }
  expect(await refused(req(files))).toContain("macro")
  expect(await Bun.file(mark).exists()).toBe(false)
})

test("a package's code never runs while it is bundled", async () => {
  const files = {
    "node_modules/good/package.json": '{"main":"i.js"}',
    "node_modules/good/i.js": "for (;;) {}\nexport const x = 1\n",
  }
  expect(await bundle(req(files), fresh())).toContain("for(;;)")
})

test("a native addon is refused", async () => {
  const files = {
    "node_modules/good/package.json": '{"main":"i.js"}',
    "node_modules/good/i.js": 'module.exports = require("./a.node")',
    "node_modules/good/a.node": "\x7fELF",
  }
  expect(await refused(req(files))).toContain("native addon")
})

test("WebAssembly up to 2 MiB is put inside the bundle, larger is refused", async () => {
  const wasm = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0])
  const files = {
    "node_modules/good/package.json": '{"main":"i.js"}',
    "node_modules/good/i.js": 'import w from "./a.wasm"\nexport const valid = WebAssembly.validate(w)\n',
    "node_modules/good/a.wasm": wasm,
  }
  const mods = await load(await bundle(req(files), fresh()))
  expect(mods.good?.valid).toBe(true)
  const big = { ...files, "node_modules/good/a.wasm": new Uint8Array(MAX_WASM + 1) }
  expect(await refused(req(big))).toContain("larger than 2 MiB")
})

test("settings files of a package are left out", async () => {
  const files = {
    ...good,
    "node_modules/good/tsconfig.json": '{"compilerOptions":{"paths":{"@my/helper":["/etc/hosts"]}}}',
    "node_modules/good/bunfig.toml": "[define]\n",
  }
  const mods = await load(await bundle(req(files), fresh()))
  const hi = mods.good?.hi as (n: number) => string
  expect(hi(2)).toBe("hi 2")
})

test("a bundle over 4 MiB is refused", async () => {
  const files = {
    "node_modules/good/package.json": '{"main":"i.js"}',
    "node_modules/good/i.js": `export const x = ${JSON.stringify("x".repeat(5 << 20))}`,
  }
  expect(await refused(req(files))).toContain("larger than 4 MiB")
})

test.each([
  "../x.js",
  "/node_modules/a/x.js",
  "node_modules/a/../../x.js",
  "node_modules/a//x.js",
  "node_modules/a",
  "node_modules/A/x.js",
  "node_modules/a/node_modules/b/x.js",
  "node_modules/@s/x.js",
  "node_modules/a/x\\y.js",
  "node_modules/a/c:x.js",
  "src/x.js",
  `node_modules/a/${"x".repeat(400)}`,
])("the path %s is refused", async (path) => {
  expect(packageOf(path)).toBeUndefined()
  expect(await refused(req({ [path]: "x" }, ["a"]))).toContain("is not a file of a package")
})

test.each([
  [["../x"]],
  [["popcan"]],
  [["popcan-x"]],
  [["Upper"]],
  [["a", "a"]],
  [[]],
  [Array.from({ length: 41 }, (_, i) => `p${i}`)],
])("the imports %j are refused", async (imports) => {
  expect(await refused(req(good, imports))).toContain("bundle:")
})

test.each(["bun", "events", "buffer", "punycode", "ws", "undici", "node:events"])(
  "the import %s is refused: it names a module of Node or Bun",
  async (name) => {
    const plain = name.replace("node:", "")
    const files = {
      [`node_modules/${plain}/package.json`]: '{"main":"i.js"}',
      [`node_modules/${plain}/i.js`]: "export const x = 1\n",
    }
    expect(await refused(req(files, [name]))).toMatch(/module of Node or Bun|not a package name/)
  },
)

test("a package the tree holds may share a name with a module of Node, as long as no module pins it", () => {
  expect(builtin("events") && builtin("bun") && builtin("bun:sqlite") && builtin("node:fs")).toBe(true)
  expect(["date-fns", "eventemitter3", "@scope/events", "bunyan"].some(builtin)).toBe(false)
  expect(packageOf("node_modules/events/events.js")).toBe("events")
})

async function* inChunks(all: Uint8Array) {
  for (let i = 0; i < all.length; i += 1024) yield all.subarray(i, i + 1024)
}

async function* tooLarge() {
  const head = new Uint8Array(4)
  new DataView(head.buffer).setUint32(0, 0xffffffff)
  yield head
  throw new Error("read on")
}

test("a frame read in many small chunks is joined once", async () => {
  const body = new TextEncoder().encode(JSON.stringify({ blob: "x".repeat(8 << 20) }))
  const all = new Uint8Array(4 + body.length)
  new DataView(all.buffer).setUint32(0, body.length)
  all.set(body, 4)
  const started = performance.now()
  const got = (await readFrame(inChunks(all))) as { blob: string }
  expect(got.blob.length).toBe(8 << 20)
  expect(performance.now() - started).toBeLessThan(5000)
})

test("a frame that announces more than the limit is refused before it is read", async () => {
  expect(readFrame(tooLarge())).rejects.toThrow("frame too large")
})

test("an import without files is refused", async () => {
  expect(await refused(req(good, ["good", "absent"]))).toContain("absent has no files")
})

test("the closed names cover their subpaths and nothing else", () => {
  expect(["fs/promises", "node:fs/promises", "bun:jsc", "worker_threads"].every(closed)).toBe(true)
  expect(["fsevents", "util", "events", "netmask"].some(closed)).toBe(false)
})

test("a bundle session of the supervisor answers with the code or the refusal", async () => {
  const ok = await client.bundle(req(good))
  expect(ok.reason).toBe("done")
  expect(String((ok.done?.value as { code?: string } | undefined)?.code)).toContain("hi")
  const no = await client.bundle(
    req({ "node_modules/good/package.json": "{}", "node_modules/good/index.js": 'require("fs")' }),
  )
  expect(no.done?.err?.text).toContain("which a package may not use")
  expect(no.done?.err?.kinds).toEqual(["invalid"])
  const wrong = await client.bundle({ version: 9, op: "bundle", imports: ["good"], files: {} })
  expect(wrong.done?.err?.text).toContain("protocol version")
})
