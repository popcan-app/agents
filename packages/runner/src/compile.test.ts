import { expect, test } from "bun:test"
import { compileProblems, importsOf, sdkNames } from "./compile"

test("clean sources have no problems", () => {
  expect(compileProblems("a.ts", "export const a: number = 1")).toEqual([])
  expect(compileProblems("a.tsx", "export const a = <b>x</b>")).toEqual([])
  expect(compileProblems("a.json", '{"a":1}')).toEqual([])
})

test("a syntax error is placed in UTF-16 columns", () => {
  expect(compileProblems("a.ts", 'const s = "😀"; const = 1\n')).toEqual([
    { file: "a.ts", line: 1, column: 23, severity: "error", message: 'Expected identifier but found "="' },
  ])
})

test("a JSON error is placed where the text stops being JSON", () => {
  expect(compileProblems("a.json", "{")[0]).toMatchObject({ line: 1, column: 2 })
  expect(compileProblems("a.json", '{\n"a": nope\n}')[0]).toMatchObject({ line: 2 })
})

test("imports include re-exports, require and literal dynamic imports", () => {
  const src = 'import a from "./a"; export { b } from "./b"; const c = require("./c"); await import("node:fs"); a; c'
  expect(importsOf("i.ts", src).toSorted()).toEqual(["./a", "./b", "./c", "node:fs"])
})

test("sdk names come from import lists", () => {
  expect(sdkNames('import { fn, http as h } from "popcan"\nimport { test } from "popcan/test"')).toEqual([
    "fn",
    "http",
    "test",
  ])
})
