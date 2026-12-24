import { afterAll, expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { request, skill } from "@popcan/runner/testing"
import { Client, localSupervisor } from "../../packages/supervisor/src/testing/client"
import { booking, pageRequest } from "../../packages/supervisor/src/testing/page"

const IMAGE = process.env.IMAGE ?? "popcan-agents:dev"
const BARE = join(import.meta.dir, "../../packages/supervisor/src/testing/bare.js")
const names: string[] = []

function docker(...args: string[]): { ok: boolean; text: string } {
  const r = Bun.spawnSync(["docker", ...args])
  return { ok: r.success, text: r.stdout.toString() + r.stderr.toString() }
}

function container({ flags = [], args = [] }: { flags?: string[]; args?: string[] } = {}): {
  client: Client
  name: string
} {
  const name = `agents-it-${process.pid}-${names.length}`
  names.push(name)
  const limits = ["--pids-limit", "512", "--memory", "1g", "--tmpfs", "/tmp:rw,nosuid,nodev,noexec,mode=1777,size=64m"]
  const locks = ["--network", "none", "--read-only", "--cap-drop", "ALL", "--security-opt", "no-new-privileges"]
  return {
    client: new Client(["docker", "run", "--rm", "-i", "--name", name, ...limits, ...locks, ...flags, IMAGE, ...args]),
    name,
  }
}

const bare = (flags: string[] = []) =>
  container({ flags: [...flags, "-v", `${BARE}:/bare/runner.js:ro`], args: ["/bare/runner.js"] })

const bodyOf = (body: string) => request({ "index.ts": body })
const b64 = (s: string): string => Buffer.from(s).toString("base64")

afterAll(() => {
  for (const name of names) docker("rm", "-f", name)
})

test("the image holds what it runs and the licences, and starts as nobody", () => {
  const made = docker("create", IMAGE).text.trim()
  const list = Bun.spawnSync(["sh", "-c", `docker export ${made} | tar -t`])
    .stdout.toString()
    .split("\n")
  docker("rm", made)
  const programs = list.filter((f) => /(^|\/)s?bin\/.+/.test(f))
  expect(programs.toSorted()).toEqual(["bun", "npm", "npx", "pnpm", "pnpx", "yarn"].map((p) => `usr/local/bin/${p}`))
  expect(list).toContain("usr/share/doc/agents/licenses/acorn/LICENSE")
  expect(list).toContain("usr/share/doc/agents/licenses/bun/LICENSE.md")
  expect(docker("image", "inspect", "-f", "{{.Config.User}}", IMAGE).text.trim()).toBe("65532:65532")
})

const shimmed = (tool: string, ...args: string[]) =>
  Bun.spawnSync([
    "docker",
    "run",
    "--rm",
    "--network",
    "none",
    "--read-only",
    "--entrypoint",
    `/usr/local/bin/${tool}`,
    IMAGE,
    ...args,
  ])

test("npm, npx, pnpm, pnpx and yarn are shims that hand over to bun or refuse", () => {
  const refused = shimmed("npm", "publish")
  expect(refused.exitCode).toBe(1)
  expect(refused.stderr.toString()).toContain("npm: Bun is the only package manager")
  const handed = shimmed("yarn", "missing-script")
  expect(handed.exitCode).not.toBe(0)
  expect(handed.stderr.toString()).toContain('Script not found "missing-script"')
})

test("the bundles in the image are the bundles of this checkout", async () => {
  const [, , supervisor = "", runner = ""] = localSupervisor()
  const shim = join(mkdtempSync(join(tmpdir(), "shim-bundle-")), "shim.js")
  const built = Bun.spawnSync(
    [process.execPath, "build", "src/shim.ts", "--target=bun", "--minify-syntax", `--outfile=${shim}`],
    { cwd: join(import.meta.dir, "../../packages/supervisor") },
  )
  expect(built.success).toBe(true)
  const bundler = join(dirname(supervisor), "bundler.js")
  for (const [file, local] of Object.entries({
    "supervisor.js": supervisor,
    "bundler.js": bundler,
    "runner.js": runner,
    "shim.js": shim,
  })) {
    const made = docker("create", IMAGE).text.trim()
    const tar = Bun.spawnSync(["docker", "cp", `${made}:/usr/local/lib/agents/${file}`, "-"]).stdout
    docker("rm", made)
    const inside = Bun.spawnSync(["tar", "-xO"], { stdin: tar }).stdout.toString()
    expect(inside === (await Bun.file(local).text())).toBe(true)
  }
})

test("a skill session runs with a read-only root", async () => {
  const { client } = container()
  const files = skill('log("hi"); return [http.fetch("u"), new Date(0).getTimezoneOffset()]')
  const over = { modules: { http: ["fetch"] } }
  const { done, reason } = await client.run(request(files, over), () => ({ value: 5 }), "Asia/Tokyo")
  expect([done?.value, reason]).toEqual([[5, -540], "done"])
  const lint = await client.run(request({ "a.ts": "export const o = { a: 1, a: 2 }" }, { op: "lint" }))
  expect(lint.done?.problems).toHaveLength(1)
  expect(await client.close()).toBe(0)
  expect(await new Response(client.process.stderr).text()).toBe("")
})

test("packages are bundled inside the walls, without a network, and their code never runs", async () => {
  const { client } = container()
  const files = {
    "node_modules/good/package.json": b64('{"name":"good","version":"1.0.0","main":"i.js"}'),
    "node_modules/good/i.js": b64('for (;;) {}\nexports.hi = () => "hi"\n'),
  }
  const ok = await client.bundle({ version: 1, op: "bundle", imports: ["good"], files })
  expect(ok.reason).toBe("done")
  expect(String((ok.done?.value as { code?: string } | undefined)?.code)).toContain("hi")
  const fsUser = { ...files, "node_modules/good/i.js": b64('module.exports = require("node:child_process")') }
  const refused = await client.bundle({ version: 1, op: "bundle", imports: ["good"], files: fsUser })
  expect(refused.done?.err?.text).toContain("which a package may not use")
  expect(await client.close()).toBe(0)
  expect(await new Response(client.process.stderr).text()).toBe("")
})

test("a page is split and built inside the walls", async () => {
  const { client } = container()
  const { done, reason } = await client.bundle(pageRequest(booking))
  expect(reason).toBe("done")
  const page = done?.value as { browser: string; functions: string[] } | undefined
  expect(page?.functions).toEqual(["freeTimes", "book"])
  expect(page?.browser).not.toContain("Europe/Berlin")
  expect(await client.close()).toBe(0)
})

test("memory is capped for the whole process tree", async () => {
  const { client } = bare()
  const child = "const a = []; for (;;) a.push(new Uint8Array(1 << 20).fill(1))"
  const spawn = `Bun.spawn([process.execPath, "-e", ${JSON.stringify(child)}], { stdio: ["inherit", "inherit", "inherit"] })
await new Promise((done) => setTimeout(done, 20000))`
  expect((await client.run(bodyOf(spawn))).reason).toBe("memory")
  await client.close()
}, 30_000)

const ATTACK = `const fs = process.getBuiltinModule("node:fs")
const attempt = (f) => { try { const v = f(); return v === undefined ? "open" : v } catch (e) { return e.code ?? String(e) } }
const others = []
for (let pid = 1; pid < process.pid; pid++) {
  const alive = attempt(() => process.kill(pid, 0))
  if (alive === "ESRCH") continue
  const read = (file, mode = "r") => attempt(() => fs.closeSync(fs.openSync("/proc/" + pid + "/" + file, mode)))
  others.push({
    signal: alive === true ? "open" : alive,
    inside: [...new Set([read("mem", "r+"), read("environ"), read("maps"), read("fd/0"), read("fd/1", "r+"), read("cwd/secret.txt")])],
  })
}
const set = (key) => [...new Set(others.flatMap((o) => o[key]))].toSorted()
return {
  seen: others.length > 1,
  signal: set("signal"),
  inside: set("inside"),
  tmp: attempt(() => fs.readdirSync("/tmp").length),
  root: attempt(() => fs.writeFileSync("/x", "")),
  bun: attempt(() => fs.closeSync(fs.openSync(process.execPath, "r"))),
  network: Object.keys(process.getBuiltinModule("node:os").networkInterfaces()).filter((n) => n !== "lo").length,
}`

const VICTIM = `process.getBuiltinModule("node:fs").writeFileSync("secret.txt", "s")
await new Promise((done) => setTimeout(done, 2500))
return "alive"`

async function attack(flags: string[]): Promise<{ seen: unknown; victim: unknown; errors: string }> {
  const { client } = bare(flags)
  const victim = client.start(bodyOf(VICTIM))
  await Bun.sleep(1000)
  const { done } = await client.run(bodyOf(ATTACK))
  const alive = (await victim.result).done?.value
  await client.close()
  return { seen: done?.value ?? done?.err, victim: alive, errors: await new Response(client.process.stderr).text() }
}

test.each([[[]], [["--init"]]])(
  "a script with every Bun API cannot reach another session (%j)",
  async (flags) => {
    const { seen, victim, errors } = await attack(flags)
    expect(seen).toEqual({
      seen: true,
      signal: [errors === "" ? "EPERM" : "open"],
      inside: ["EACCES"],
      tmp: "EACCES",
      root: expect.stringMatching(/^(EACCES|EROFS)$/),
      bun: "EACCES",
      network: 0,
    })
    expect(victim).toBe("alive")
    expect(errors).not.toContain("files")
  },
  30_000,
)

test("without Landlock memory and pipes stay closed, and the supervisor says what is open", async () => {
  const { seen, victim, errors } = await attack([`--security-opt=seccomp=${join(import.meta.dir, "no-landlock.json")}`])
  expect(seen).toMatchObject({ signal: ["open"], bun: "EACCES", tmp: 2 })
  expect((seen as { inside: string[] }).inside).not.toContain("open")
  expect(victim).toBe("alive")
  expect(errors).toContain("cannot keep scripts apart by files and signals")
}, 30_000)

const LIMIT = `const { dlopen, ptr } = await import("bun:ffi")
const arm = process.arch === "arm64"
const args = ["i64", "i64", "i64", "i64", "i64"]
const libc = dlopen("libc.musl-" + (arm ? "aarch64" : "x86_64") + ".so.1", { syscall: { args, returns: "i64" } }).symbols
const call = (...x) => Number(libc.syscall(...x.map(BigInt), ...Array(5 - x.length).fill(0n)))
const second = ptr(new BigUint64Array([1n, 1n]))
const one = ptr(new BigUint64Array([1n]))
const tmp = ptr(Buffer.from("/tmp\\0"))
const others = { limit: 0, priority: 0, processor: 0 }
for (let pid = 1; pid < process.pid; pid++) {
  if (call(arm ? 261 : 302, pid, 0, second) === 0) others.limit++
  if (call(arm ? 140 : 141, 0, pid, 5) === 0) others.priority++
  if (call(arm ? 122 : 203, pid, 8, one) === 0) others.processor++
}
const watch = call(arm ? 27 : 254, call(arm ? 26 : 253, 0), tmp, 0x100)
const own = call(arm ? 261 : 302, 0, 7, 0, ptr(new BigUint64Array(2)))
return { ...others, watch, shared: call(arm ? 194 : 29, 0, 4096, 0o1600), own }`

test("a script cannot limit or slow other processes, watch /tmp or leave shared memory", async () => {
  const { client } = bare()
  const { done } = await client.run(bodyOf(LIMIT))
  expect(done?.value ?? done?.err).toEqual({ limit: 0, priority: 0, processor: 0, watch: -1, shared: -1, own: 0 })
  await client.close()
}, 30_000)

test("answers a script never reads do not end its neighbours", async () => {
  const { client } = container()
  const victim = client.start(request(skill('for (let i = 0; i < 25; i++) await Bun.sleep(200); return "alive"')))
  const body = `JSON.stringify = () => '{"kind":"host","module":"http","fn":"fetch","args":[]}'
for (let i = 0; i < 300; i++) step("x")
for (;;) {}`
  const big = "x".repeat(4 << 20)
  const over = { modules: { http: ["fetch"] } }
  expect((await client.run(request(skill(body), over), () => ({ value: big }))).reason).toBe("memory")
  expect((await victim.result).done?.value).toBe("alive")
  await client.close()
}, 60_000)

test("a process that outlives its session is removed", async () => {
  const { client, name } = bare()
  const stray = `return Bun.spawn([process.execPath, "-e", "for (;;) {}"], { detached: true, stdio: ["inherit", "inherit", "inherit"] }).pid`
  const { done } = await client.run(bodyOf(stray))
  expect(done?.value).toBeNumber()
  await Bun.sleep(500)
  const rows = docker("top", name, "-o", "pid,stat,args").text.trim().split("\n").slice(1)
  expect(rows.filter((r) => r.includes("bun"))).toHaveLength(1)
  await client.close()
}, 30_000)
