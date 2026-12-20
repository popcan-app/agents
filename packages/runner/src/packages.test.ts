import { expect, test } from "bun:test"
import { play, request } from "./testing"
import type { Request } from "./wire"

const BUNDLE = `const fs = import.meta.require("fs")
const events = import.meta.require("events")
var m0 = { hi: (n) => "hi " + n, default: 42, read: typeof fs.readFileSync, events: typeof events.EventEmitter }
var m1 = { joined: (a, b) => a + "-" + b }
export default { "good": m0, "@my/helper": m1 }
`

const module = (
  body: string,
  imports = 'import good, { hi, read, events } from "good"\nimport { joined } from "@my/helper"',
) => ({
  "index.ts": `import { fn } from "popcan"\n${imports}\nexport const run = fn({}, async () => {\n${body}\n})\n`,
})

const npm = (over: Partial<NonNullable<Request["npm"]>> = {}): Partial<Request> => ({
  npm: { imports: ["good", "@my/helper"], code: BUNDLE, ...over },
})

const run = async (files: Record<string, string>, over: Partial<Request> = {}) =>
  (await play(request(files, over))).done

test("a package of the lock is imported from the bundle, by name and as default", async () => {
  const done = await run(module("return [hi(1), good, joined('a', 'b')]"), npm())
  expect(done?.value).toEqual(["hi 1", 42, "a-b"])
})

test("the bundle runs after the modules are closed and keeps Bun's own", async () => {
  const done = await run(module("return [read, events]"), npm())
  expect(done?.value).toEqual(["undefined", "function"])
})

test("a package the lock does not name is refused, as without packages", async () => {
  const files = module("return 1", 'import other from "other"')
  for (const over of [npm(), {}]) {
    const done = await run(files, over)
    expect(done?.err?.kinds).toEqual(["script", "notFound"])
    expect(done?.err?.text).toContain('module "other"')
  }
  expect((await run(module("return hi(1)")))?.err?.kinds).toEqual(["script", "notFound"])
})

test("the bundle is loaded only when the code imports a package", async () => {
  const files = { "index.ts": 'import { fn } from "popcan"\nexport const run = fn({}, async () => 7)\n' }
  const done = await run(files, npm({ code: 'throw new Error("ran")' }))
  expect(done?.value).toBe(7)
})

test("describe reads a module that imports packages", async () => {
  const done = await run(module("return hi(1)"), { ...npm(), op: "describe" })
  expect(done?.functions?.map((f) => f.name)).toEqual(["run"])
})

test("an import the bundle lacks fails with its name", async () => {
  const done = await run(
    module("return x", 'import x from "absent"'),
    npm({ imports: ["good", "@my/helper", "absent"] }),
  )
  expect(done?.err?.text).toContain("the bundle has no absent")
})

test.each([["popcan"], ["popcan/widgets"], ["../x"], ["Upper"], ["a/b/c"], [""]])(
  "the package name %s is refused",
  async (name) => {
    const done = await run(module("return 1"), npm({ imports: [name] }))
    expect(done?.err?.kinds).toEqual(["badPath"])
  },
)

test.each([["bun"], ["events"], ["buffer"], ["punycode"], ["ws"], ["undici"]])(
  "the package name %s is refused: Bun keeps its own module, so a pin could never load",
  async (name) => {
    for (const op of ["call", "describe"] as const) {
      const done = await run(module("return 1", `import x from ${JSON.stringify(name)}`), {
        ...npm({ imports: [name] }),
        op,
      })
      expect(done?.err?.kinds).toEqual(["badPath"])
      expect(done?.err?.text).toContain("module of Node or Bun")
    }
  },
)

test("a bundle over 4 MiB is refused", async () => {
  const done = await run(module("return 1"), npm({ code: `// ${"x".repeat(4 << 20)}` }))
  expect(done?.err?.kinds).toEqual(["tooLarge"])
})
