import { afterAll, expect, test } from "bun:test"
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { shim, SHIMS } from "./shim"

const dirs: string[] = []
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
})

test.each([
  ["npm", ["i"], ["install"]],
  ["npm", ["install"], ["install"]],
  ["npm", ["install", "--production"], ["install", "--production"]],
  ["npm", ["i", "date-fns@3.6.0"], ["add", "date-fns@3.6.0"]],
  ["npm", ["install", "-D", "zod"], ["add", "-D", "zod"]],
  ["npm", ["add", "zod"], ["add", "zod"]],
  ["npm", ["ci"], ["install", "--frozen-lockfile"]],
  ["npm", ["uninstall", "zod"], ["remove", "zod"]],
  ["npm", ["remove", "zod"], ["remove", "zod"]],
  ["npm", ["rm", "zod"], ["remove", "zod"]],
  ["npm", ["run", "build", "--", "-w"], ["run", "build", "--", "-w"]],
  ["npm", ["run-script", "build"], ["run", "build"]],
  ["npm", ["test"], ["test"]],
  ["npm", ["t", "a.test.ts"], ["test", "a.test.ts"]],
  ["npm", ["exec", "tsc"], ["x", "tsc"]],
  ["npx", ["tsc", "--noEmit"], ["x", "tsc", "--noEmit"]],
  ["pnpx", ["cowsay", "hi"], ["x", "cowsay", "hi"]],
  ["pnpm", ["install"], ["install"]],
  ["pnpm", ["add", "zod"], ["add", "zod"]],
  ["pnpm", ["dlx", "tsc"], ["x", "tsc"]],
  ["pnpm", ["run", "dev"], ["run", "dev"]],
  ["yarn", [], ["install"]],
  ["yarn", ["install"], ["install"]],
  ["yarn", ["add", "zod"], ["add", "zod"]],
  ["yarn", ["remove", "zod"], ["remove", "zod"]],
  ["yarn", ["dlx", "tsc"], ["x", "tsc"]],
  ["yarn", ["test"], ["test"]],
  ["yarn", ["run", "build"], ["run", "build"]],
  ["yarn", ["build", "--watch"], ["run", "build", "--watch"]],
])("%s %j becomes bun %j", (tool, args, want) => {
  expect(shim(tool, args)).toEqual({ argv: ["bun", ...want] })
})

test.each([
  ["npm", []],
  ["npm", ["publish"]],
  ["npm", ["config", "set", "registry", "x"]],
  ["npm", ["--version"]],
  ["npm", ["uninstall"]],
  ["npm", ["run"]],
  ["npm", ["exec"]],
  ["pnpm", ["build"]],
  ["npx", []],
  ["yarn", ["--version"]],
  ["yarn", ["add"]],
  ["yarn", ["dlx"]],
  ["node", ["x"]],
])("%s %j is refused with a pointer to bun", (tool, args) => {
  const out = shim(tool, args)
  expect("refusal" in out && out.refusal).toContain("Bun is the only package manager")
})

test("the shims are exactly the five names", () => {
  expect([...SHIMS].toSorted()).toEqual(["npm", "npx", "pnpm", "pnpx", "yarn"])
})

test("a shim file runs bun in its place, and refuses what bun cannot do", () => {
  const dir = mkdtempSync(join(tmpdir(), "shim-"))
  dirs.push(dir)
  writeFileSync(join(dir, "package.json"), JSON.stringify({ scripts: { hello: "echo shimmed-$npm_lifecycle_event" } }))
  for (const tool of SHIMS) {
    writeFileSync(join(dir, tool), `#!${process.execPath} ${join(import.meta.dir, "shim.ts")}\n`)
    chmodSync(join(dir, tool), 0o555)
  }
  const ran = Bun.spawnSync([join(dir, "npm"), "run", "hello"], { cwd: dir })
  expect(ran.exitCode).toBe(0)
  expect(ran.stdout.toString()).toContain("shimmed-hello")
  const yarn = Bun.spawnSync([join(dir, "yarn"), "hello"], { cwd: dir })
  expect(yarn.stdout.toString()).toContain("shimmed-hello")
  const no = Bun.spawnSync([join(dir, "pnpm"), "publish"], { cwd: dir })
  expect(no.exitCode).toBe(1)
  expect(no.stderr.toString()).toContain("pnpm: Bun is the only package manager")
})
