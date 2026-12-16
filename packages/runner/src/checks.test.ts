import { expect, test } from "bun:test"
import { findChecks } from "./checks"

const limits = { hostCalls: 1, valueBytes: 1, sourceBytes: 1 << 20, files: 10, logLines: 1 }

test("finds checkpoints, asserts, apps and what they use", () => {
  const src = `import { checkpoint as cp, devices, assert } from "popcan"
cp("open", { app: "com.example.app" })
cp.soft("maybe", opts)
assert("total", total > 0)
devices.launch(0, "com.example.app")
devices.paste("x")
`
  expect(findChecks({ "index.ts": src, "index.test.ts": 'checkpoint("skipped")' }, limits)).toEqual([
    { file: "index.ts", line: 2, kind: "checkpoint", name: "open", args: { app: '"com.example.app"' } },
    { file: "index.ts", line: 3, kind: "soft", name: "maybe", args: { "*": "opts" } },
    { file: "index.ts", line: 4, kind: "assert", name: "total", args: { cond: "total > 0" } },
    { file: "index.ts", line: 5, kind: "app", name: "com.example.app", args: { call: "launch" } },
    { file: "index.ts", line: 6, kind: "uses", name: "clipboard", args: {} },
  ])
})

const names = (code: string) => findChecks({ "a.ts": code }, limits).map((c) => [c.name, c.args["*"]])

test("finds the package of a launch with and without a device id", () => {
  expect(names('devices.launch(0, "com.example.app")')).toEqual([["com.example.app", undefined]])
  expect(names('devices.launch("d", 0, "com.example.app")')).toEqual([["com.example.app", undefined]])
  expect(names("devices.launch(0, pkg)")).toEqual([["", "pkg"]])
  expect(names('devices.launch(0, "com.example.app", { fresh: true })')).toEqual([["com.example.app", undefined]])
})

test("too many checks and broken files are refused", () => {
  expect(() => findChecks({ "a.ts": 'checkpoint("x")\n'.repeat(2001) }, limits)).toThrow("too many checks")
  expect(() => findChecks({ "a.ts": "const = 1" }, limits)).toThrow("compile a.ts")
})
