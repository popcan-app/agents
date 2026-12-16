import { expect, test } from "bun:test"
import { describeModule, fn, invoke } from "./functions"
import { Failure } from "./wire"

test("describe lists marked functions only, sorted, with safe defaults", () => {
  const exports = {
    zed: fn(() => 1),
    act: fn({ why: "Act", needs: ["net"], mutates: 1, risk: "high", timeoutMs: "50.7" }, () => 1),
    plain: () => 1,
    meta: { name: "Demo" },
  }
  const d = describeModule(exports)
  expect(d.meta).toEqual({ name: "Demo" })
  expect(d.functions).toEqual([
    {
      name: "act",
      why: "Act",
      params: undefined,
      returns: undefined,
      needs: ["net"],
      mutates: true,
      risk: [],
      timeoutMs: 50,
    },
    { name: "zed", why: "", params: undefined, returns: undefined, needs: [], mutates: false, risk: [], timeoutMs: 0 },
  ])
})

test("invoke parses the parameters and refuses everything that is not a marked export", () => {
  const exports = { echo: fn((p) => p), plain: () => 1 }
  expect(invoke(exports, "echo", '{"a":1}')).toEqual({ a: 1 })
  expect(invoke(exports, "echo", "")).toEqual({})
  for (const name of ["plain", "nope", "__proto__", "constructor", "toString"]) {
    expect(() => invoke(exports, name, "")).toThrow(Failure)
  }
})

test("fn needs an implementation", () => {
  expect(() => fn({ why: "nothing" })).toThrow(TypeError)
})
