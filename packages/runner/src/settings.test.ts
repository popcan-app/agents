import { expect, test } from "bun:test"
import { Settings } from "./settings"

type Handle = { get: (n: string) => unknown; ref: (n: string) => unknown }
const spec = {
  sender: { label: "Sender", default: "", needed: true },
  only: { label: "Only", default: ["a"] },
  days: { label: "Days", default: 3 },
}

test("a setting answers its value, else its default", () => {
  const got = new Map<string, unknown>([["days", 5]])
  const all = new Settings(() => ({ get: (n) => got.get(n) ?? null }))
  const s = all.define(spec) as Handle
  expect([s.get("days"), s.get("only"), s.get("sender")]).toEqual([5, ["a"], ""])
  expect(all.all.map((x) => [x.name, x.kind, x.needed])).toEqual([
    ["sender", "text", true],
    ["only", "list", undefined],
    ["days", "number", undefined],
  ])
  got.set("days", "five")
  expect(s.get("days")).toBe(3)
  expect((new Settings(() => undefined).define(spec) as Handle).get("days")).toBe(3)
})

test("ref names a text or a list of texts", () => {
  const s = new Settings(() => undefined).define(spec) as Handle
  expect(s.ref("sender")).toEqual({ __setting: "sender" })
  expect(() => s.ref("days")).toThrow("is a number")
  expect(() => s.ref("other")).toThrow("no setting other")
  expect(() => s.get("toString")).toThrow("no setting toString")
})

const define = (v: unknown) => () => new Settings(() => undefined).define(v)

test("a wrong declaration says what is wrong", () => {
  expect(define([])).toThrow("needs {")
  expect(define({})).toThrow("1 to 24")
  expect(define({ "a b": { label: "A", default: "" } })).toThrow("not a name")
  expect(define({ a: { default: "" } })).toThrow("needs a label")
  expect(define({ a: { label: "A" } })).toThrow("default of a")
  expect(define({ a: { label: "A", default: [1] } })).toThrow("default of a")
  expect(define({ a: { label: "A", default: "", secret: true } })).toThrow("not secret")
  const twice = new Settings(() => undefined)
  twice.define(spec)
  expect(() => twice.define(spec)).toThrow("twice")
})
