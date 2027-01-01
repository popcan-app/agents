import { expect, test } from "bun:test"
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { CLOSED } from "./lockdown"
import { play, request, skill } from "./testing"
import type { Message, Request } from "./wire"

const value = async (body: string, over: Partial<Request> = {}): Promise<unknown> => {
  const { done } = await play(request(skill(body), over))
  if (done?.err) throw new Error(done.err.text)
  return done?.value
}

const kinds = async (files: Record<string, string>, over: Partial<Request> = {}): Promise<string[] | undefined> =>
  (await play(request(files, over))).done?.err?.kinds

test("a host call, a log line, a step and the result", async () => {
  const files = skill('step("go"); log("got", { a: 1 }); warn("careful"); return http.fetch("x", 2)')
  const { messages, code } = await play(request(files, { modules: { http: ["fetch"] } }), () => ({ value: "body" }))
  expect(code).toBe(0)
  expect(messages).toEqual([
    { kind: "step", label: "go" },
    { kind: "log", level: "info", text: 'got {"a":1}' },
    { kind: "log", level: "warn", text: "careful" },
    { kind: "host", module: "http", fn: "fetch", args: ["x", 2] },
    { kind: "done", value: "body" },
  ] as Message[])
})

test("a host error reaches the script and comes back as it was", async () => {
  const err = { text: "no", host: 3 }
  const over = { modules: { http: ["fetch"] } }
  const thrown = await play(request(skill("http.fetch()"), over), () => ({ err }))
  expect(thrown.done?.err).toEqual(err)
  const caught = await play(request(skill("try { http.fetch() } catch (e) { return e.message }"), over), () => ({
    err,
  }))
  expect(caught.done?.value).toBe("no")
})

test("the clock and the dice are the server's, or fixed", async () => {
  const body = "return [Date.now(), new Date().getTime(), new Date(5).getTime(), Math.random()]"
  expect(await value(body)).toEqual([0, 0, 5, 0])
  const { done } = await play(request(skill(body), { now: true, rand: true }), () => ({ number: 7 }))
  expect(done?.value).toEqual([7, 7, 5, 7])
})

test("describe runs no host call and reports the functions", async () => {
  const over: Partial<Request> = { op: "describe", modules: { http: ["fetch"] } }
  const { done } = await play(request(skill("return 1"), over))
  expect(done?.functions?.map((f) => f.name)).toEqual(["run"])
  expect(await kinds({ "index.ts": 'import { http } from "popcan"; http.fetch()' }, over)).toEqual(["describe"])
})

test("test files run with the SDK's test and expect", async () => {
  const files = {
    ...skill("return 2"),
    "index.test.ts": `import { test, expect } from "popcan/test"
import { run } from "./index"
test("ok", async () => { expect(await run({})).toBe(2) })
test("bad", () => { expect({ a: 1 }).toEqual({ a: 2 }) })`,
  }
  const { done } = await play(request(files, { op: "test", entry: "index.test.ts" }))
  expect(done?.outcomes?.map((o) => [o.name, o.ok, o.error])).toEqual([
    ["ok", true, undefined],
    ["bad", false, 'scripthost: script error: expected {"a":1} to equal {"a":2}'],
  ])
})

test("a failed test says where in the skill it broke and how far it came", async () => {
  const files = {
    "index.ts": 'export { run } from "./sync"',
    "sync.ts": `import { checkpoint, devices, fn, step } from "popcan"
const open = (): void => {
  devices.launch(0, "x")
}
export const run = fn({ why: "r" }, () => {
  step("Open")
  checkpoint("Closed", {})
  open()
})`,
    "index.test.ts": `import { test, expect } from "popcan/test"
import { run } from "./index"
test("run", async () => {
  await run({})
})
test("plain", () => {
  expect(1).toBe(2)
})`,
  }
  const over: Partial<Request> = {
    op: "test",
    entry: "index.test.ts",
    run: true,
    modules: { devices: ["launch"] },
  }
  const { done } = await play(request(files, over), (m) =>
    m.kind === "host" ? { err: { text: "no app", host: 1 } } : { value: {} },
  )
  expect(done?.outcomes?.map((o) => Object.assign(o, { millis: 0 }))).toEqual([
    {
      name: "run",
      ok: false,
      error: "no app",
      at: [
        { file: "sync.ts", line: 3 },
        { file: "sync.ts", line: 8 },
        { file: "index.test.ts", line: 4 },
      ],
      step: "Open",
      checkpoint: "Closed",
      millis: 0,
    },
    {
      name: "plain",
      ok: false,
      error: "scripthost: script error: expected 1 to be 2",
      at: [{ file: "index.test.ts", line: 7 }],
      millis: 0,
    },
  ])
})

test("failures carry their kind", async () => {
  expect(await kinds({ "index.ts": "export const = 1" })).toEqual(["compile"])
  expect(await kinds({ "a.ts": "" })).toEqual(["notFound"])
  expect(await kinds(skill("return 1"), { fn: "nope" })).toEqual(["notFound"])
  expect(await kinds(skill('throw new Error("bad")'))).toEqual(["script"])
  expect(await kinds(skill("await new Promise(() => {})"))).toEqual(["pending"])
  expect(await kinds(skill("const f = () => f() + 1; return f()"))).toEqual(["tooLarge"])
  expect(await kinds(skill('return "x".repeat(2 << 20)'))).toEqual(["tooLarge"])
  expect(await kinds(skill("return 1"), { version: 3 })).toEqual(["panic"])
  expect(await kinds(skill("return 1"), { version: 0 })).toEqual(["panic"])
  expect(await kinds(skill("return 1"), { version: 1 })).toBeUndefined()
})

test.each(["node:fs", "fs", "child_process", "bun", "bun:ffi", "left-pad", "/etc/hosts"])(
  "the import of %s is refused in every form",
  async (name) => {
    for (const body of [`import x from "${name}"; x`, `require("${name}")`, `await import("${name}")`]) {
      expect(await kinds({ "index.ts": `${body}; export const a = 1` })).toContain("notFound")
    }
  },
)

test("no operation runs a macro", async () => {
  const dir = mkdtempSync(join(tmpdir(), "macro-"))
  const proof = join(dir, "proof")
  const made = join(dir, "made.ts")
  writeFileSync(
    made,
    `export const f = () => process.getBuiltinModule("node:fs").writeFileSync(${JSON.stringify(proof)}, "")`,
  )
  const call = `writeFileSync(${JSON.stringify(proof)}, "")`
  const sources = [
    `import { writeFileSync } from "node:fs" with { type: "macro" }; export const a = ${call}`,
    `import { writeFileSync } from "macro:node:fs"; export const a = ${call}`,
    `import { f } from ${JSON.stringify(made)} with { type: "macro" }; export const a = f()`,
    'import { f } from "./made" with { type: "macro" }; export const a = f()',
  ]
  for (const src of sources) {
    const files = { "index.ts": src, "made.ts": await Bun.file(made).text() }
    for (const op of ["lint", "checks", "analyze", "describe", "call", "test"] as const) {
      const spec = {
        functions: null,
        modules: null,
        hosts: null,
        hostArgs: null,
        packages: null,
        sources: null,
        sinks: null,
        actions: null,
      }
      const { done } = await play(request(files, { op, spec }))
      const problems = done?.problems ?? done?.err?.compile?.problems
      expect([op, problems?.map((p) => p.message), existsSync(proof)]).toEqual([op, ["Macros are disabled"], false])
    }
  }
  rmSync(dir, { recursive: true })
}, 60_000)

test("an error with a message that is no text is still a script error", async () => {
  expect(await kinds(skill('throw Object.assign(new Error("x"), { message: { a: 1 } })'))).toEqual(["script"])
  expect(await kinds(skill('throw Object.assign(new Error("x"), { message: undefined })'))).toEqual(["script"])
  expect(await kinds(skill("throw { get message() { throw 1 } }"))).toEqual(["script"])
})

test("sources nested too deeply fail as a whole, not as a crash", async () => {
  const deep = 200_000
  const sources = {
    parens: `export const a = ${"(".repeat(deep)}1${")".repeat(deep)}`,
    arrays: `export const a = ${"[".repeat(deep)}${"]".repeat(deep)}`,
    blocks: `${"{".repeat(deep)}${"}".repeat(deep)}`,
    open: "(".repeat(deep),
    members: `export const a = b${".c".repeat(deep)}`,
  }
  for (const [name, src] of Object.entries(sources)) {
    for (const op of ["describe", "lint", "checks"] as const) {
      const { done, code } = await play(request({ "index.ts": src }, { op }))
      expect([name, op, code, done !== undefined]).toEqual([name, op, 0, true])
    }
  }
}, 60_000)

test("nothing a script prints reaches the wire as bytes", async () => {
  const body = `console.log("a"); console.table([1]); console.group("g"); console.count(); console.timeEnd("t")
process.stdout.write("raw\\n"); process.stderr.write("err"); console.error("e"); console.assert(false, "no"); console.write("junk")
return [typeof alert, typeof prompt, typeof Bun.stdout]`
  const { messages } = await play(request(skill(body)))
  expect(messages.flatMap((m) => (m.kind === "log" ? [m.text] : []))).toEqual([
    "a",
    "[1]",
    "g",
    "raw",
    "err",
    "e",
    "Assertion failed no",
  ])
  expect(messages.at(-1)).toEqual({ kind: "done", value: ["undefined", "undefined", "undefined"] })
})

test("the closed modules are empty on every route to them", async () => {
  const body = `const names = ${JSON.stringify(CLOSED)}
const routes = {
  import: (m) => import(m),
  require: (m) => require(m),
  meta: (m) => import.meta.require(m),
  indirect: (m) => (0, eval)("import(" + JSON.stringify(m) + ")"),
  made: (m) => new Function("m", "return import(m)")(m),
}
const open = []
for (const [route, load] of Object.entries(routes)) {
  for (const name of names) {
    const found = await load(name)
    for (const v of [found, found.default]) {
      for (const key of Object.keys(v ?? {})) if (key !== "default" && v[key] !== undefined) open.push(route + " " + name + " " + key)
    }
  }
}
return open`
  expect(await value(body)).toEqual([])
})

test("the globals that reach outside the process are gone", async () => {
  const body = `const bun = ["spawn", "spawnSync", "$", "file", "write", "mmap", "build", "serve", "connect", "listen", "FFI", "Glob", "SQL", "S3Client"]
const proc = ["binding", "dlopen", "getBuiltinModule", "kill", "_kill", "execve", "chdir", "mainModule", "stdin", "_linkedBinding"]
const open = [...bun.filter((k) => Bun[k] !== undefined), ...proc.filter((k) => process[k] !== undefined)]
for (const k of ["Worker", "ShadowRealm", "WebSocket"]) if (globalThis[k] !== undefined) open.push(k)
open.push(await fetch("file:///etc/hosts").then(() => "fetch", (e) => e.message))
return open`
  expect(await value(body)).toEqual([
    'fetch works in a source, an action, a tool, a schedule or a server function of a page; elsewhere use http from "popcan"',
  ])
})

test("process.exit ends the session without a result", async () => {
  const { done, code } = await play(request(skill("process.exit(3)")))
  expect([done, code]).toEqual([undefined, 3])
})

test("trusted host functions written in JavaScript can call their module", async () => {
  const over = {
    modules: { http: ["fetch"] },
    js: { http: { twice: "function (u) { return [this.fetch(u), this.fetch(u)] }" } },
  }
  const { done } = await play(request(skill('return http.twice("u")'), over), () => ({ value: 4 }))
  expect(done?.value).toEqual([4, 4])
})
