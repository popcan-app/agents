import { expect, test } from "bun:test"
import { cleanPath, resolveEntry, resolveImport } from "./paths"

const files = new Set(["index.ts", "lib/math.ts", "lib/index.ts", "data.json", "lib.ts"])
const has = (name: string): boolean => files.has(name)

test("imports resolve inside the skill, files before folders", () => {
  expect(resolveEntry("index", has)).toBe("index.ts")
  expect(resolveImport("./lib/math", "index.ts", has)).toBe("lib/math.ts")
  expect(resolveImport("./lib", "index.ts", has)).toBe("lib.ts")
  expect(resolveImport("../data", "lib/math.ts", has)).toBe("data.json")
})

test.each([
  "",
  "/etc/passwd",
  "../x.ts",
  "a/../../x.ts",
  ".git/config",
  "a/.env",
  "a\\b.ts",
  "a\0b",
  "file:x",
  "a".repeat(201),
])("refuses the path %j", (path) => {
  expect(() => cleanPath(path)).toThrow("bad module path")
})

test.each(["fs", "node:fs", "bun", "bun:ffi", "/etc/passwd", "https://example.com/x.js", "data:text/javascript,1"])(
  "refuses the import %j",
  (spec) => {
    expect(() => resolveImport(spec, "index.ts", has)).toThrow("not found")
  },
)
