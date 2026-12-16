import { expect, test } from "bun:test"
import { analyze } from "./analyze"
import { lint } from "./lint"
import type { LintSpec } from "./wire"

const limits = { hostCalls: 1, valueBytes: 1, sourceBytes: 1 << 20, files: 10, logLines: 1 }
const spec: LintSpec = {
  functions: [{ name: "run", needs: ["net"], mutates: false }],
  modules: {
    http: { fetch: { need: "net" } },
    devices: { tap: { need: "devices", mutates: true } },
    codes: { wait: {} },
  },
  hosts: ["api.example.com", "*.cdn.example.com"],
  hostArgs: { "http.fetch": 0 },
  packages: null,
  sources: ["codes"],
  sinks: ["log"],
  actions: ["devices"],
}

const messages = (body: string): string[] =>
  analyze({ "index.ts": `import { fn, http, devices, codes, log } from "popcan"\n${body}` }, spec, limits).map(
    (p) => p.message,
  )

test("a clean skill has no problems", () => {
  expect(messages('export const run = fn({}, () => http.fetch("https://a.cdn.example.com/x"))')).toEqual([])
})

test("reports hosts, needs, mutations, leaks and code built at run time", () => {
  expect(messages('export const run = fn({}, () => http.fetch("https://evil.example.net/"))')).toEqual([
    "run calls http.fetch on evil.example.net, which is not in meta.hosts",
  ])
  const tapped = messages("const go = () => devices.tap()\nexport const run = fn({}, () => go())")
  expect(tapped).toContain("run calls devices.tap, which changes things; add mutates: true to its spec")
  expect(tapped).toContain('run calls devices.tap, which needs "devices"; add it to needs')
  expect(messages("const { code } = codes.wait(); log(code)")[0]).toContain("reaches log")
  expect(messages('eval("1"); import(name)')).toHaveLength(2)
})

test("lint warns about duplicate keys and reports every broken file", () => {
  const found = lint({ "a.ts": "export const o = { a: 1, a: 2 }", "b.ts": "const = 1", "c.json": "{" }, limits)
  expect(found.map((p) => [p.file, p.severity])).toEqual([
    ["b.ts", "error"],
    ["c.json", "error"],
    ["a.ts", "warning"],
  ])
})
