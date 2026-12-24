import { expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "@popcan/runner/testing"

const PACKAGES = join(import.meta.dir, "../..")

test.each([
  ["runner", "main"],
  ["supervisor", "main"],
  ["supervisor", "bundler"],
])("%s %s builds to the same bytes every time, without a path of this machine", async (name, entry) => {
  const dirs = [1, 2].map(() => mkdtempSync(join(tmpdir(), `bundle-${name}-`)))
  const [first, second] = await Promise.all(
    dirs.map((dir) => Bun.file(build(join(PACKAGES, name), join(dir, `${name}.js`), `src/${entry}.ts`)).text()),
  )
  expect(first).toBe(second ?? "")
  expect(first?.includes(join(PACKAGES, ".."))).toBe(false)
  for (const dir of dirs) rmSync(dir, { recursive: true })
})
