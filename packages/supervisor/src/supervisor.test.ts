import { afterAll, beforeAll, expect, test } from "bun:test"
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { request, skill } from "@popcan/runner/testing"
import { CLOSE, DATA, Decoder, encode, type Frame, OPEN } from "./frames"
import { landlockAbi, SIGNALS_ABI } from "./landlock"
import { type Measure, measureProcesses } from "./memory"
import { Supervisor } from "./supervisor"
import { Client, localSupervisor } from "./testing/client"

let client: Client

beforeAll(() => {
  client = new Client(localSupervisor())
})

afterAll(async () => {
  expect(await client.close()).toBe(0)
})

test("a session runs, gets its time zone and ends as done", async () => {
  const { done, reason } = await client.run(
    request(skill("return new Date(0).getTimezoneOffset()")),
    undefined,
    "Asia/Tokyo",
  )
  expect([done?.value, reason]).toEqual([-540, "done"])
})

test("a hostile time zone is dropped", async () => {
  const { done } = await client.run(request(skill('return process.env.TZ ?? ""')), undefined, "../../etc/passwd\0")
  expect(done?.value).toBe("")
})

test("a script sees nothing of the supervisor's environment", async () => {
  const { done } = await client.run(request(skill("return Object.keys(process.env).toSorted()")))
  const fixed = new Set(["BUN_JSC_useTailCalls", "DO_NOT_TRACK", "PATH", "TMPDIR", "TZ"])
  const seen = (done?.value ?? ["nothing came back"]) as string[]
  expect(seen.filter((name) => !fixed.has(name))).toEqual([])
})

test("two sessions at once do not see each other", async () => {
  const body = `globalThis.mark = (globalThis.mark ?? 0) + 1
const before = http.fetch("a"); await Bun.sleep(30); const after = http.fetch("b")
return [globalThis.mark, before, after, process.cwd()]`
  const run = (id: number) =>
    client.run(request(skill(body), { modules: { http: ["fetch"] } }), (m) => ({
      value: [id, m.kind === "host" && m.args[0]],
    }))
  const [a, b] = await Promise.all([run(1), run(2)])
  const [first, second] = [a.done?.value ?? [], b.done?.value ?? []] as unknown[][]
  expect(first?.slice(0, 3)).toEqual([1, [1, "a"], [1, "b"]])
  expect(second?.slice(0, 3)).toEqual([1, [2, "a"], [2, "b"]])
  expect(first?.[3]).not.toBe(second?.[3])
})

test("a script that eats memory is killed and its neighbour goes on", async () => {
  const neighbour = client.start(
    request(skill('for (let i = 0; i < 200 && !http.fetch(); i++) await Bun.sleep(20); return "alive"'), {
      modules: { http: ["fetch"] },
    }),
    () => ({ value: over }),
  )
  let over = false
  const eater = await client.run(request(skill("const a = []; for (;;) a.push(new Uint8Array(1 << 20).fill(1))")))
  over = true
  expect([eater.done, eater.reason]).toEqual([undefined, "memory"])
  expect((await neighbour.result).done?.value).toBe("alive")
}, 30_000)

test("sources nested without end are an error under any stack limit", async () => {
  const own = new Client(["/bin/sh", "-c", 'ulimit -Ss 65520; exec "$0" "$@"', ...localSupervisor()])
  for (const src of ["(".repeat(200_000), "{".repeat(200_000) + "}".repeat(200_000)]) {
    const { done, reason } = await own.run(request({ "index.ts": src }, { op: "describe" }))
    expect([done?.err?.kinds, reason]).toEqual([["compile"], "done"])
  }
  expect(await own.close()).toBe(0)
})

test("process.exit is a crash unless the code is zero", async () => {
  expect((await client.run(request(skill("process.exit(3)")))).reason).toBe("crash")
  const quiet = await client.run(request(skill("process.exit(0)")))
  expect([quiet.done, quiet.reason]).toEqual([undefined, "done"])
})

test("a loop without end stops when the server closes the session", async () => {
  const { id, talk, result } = client.start(request(skill('log("on"); for (;;) {}')))
  while (talk.messages.length === 0) await Bun.sleep(5)
  client.kill(id)
  expect((await result).reason).toBe("crash")
})

test("frames of unknown types and for closed sessions change nothing", async () => {
  client.raw(encode(7777, DATA, new Uint8Array(100)))
  client.raw(encode(7777, CLOSE))
  client.raw(encode(7777, 9, new Uint8Array(100)))
  expect((await client.run(request(skill("return 1")))).done?.value).toBe(1)
})

test("an oversized frame ends the supervisor and everything under it", async () => {
  const own = new Client(localSupervisor())
  const { talk, result } = own.start(request(skill('log("on"); for (;;) {}')))
  while (talk.messages.length === 0) await Bun.sleep(5)
  own.raw(new Uint8Array([0, 0, 0, 1, DATA, 255, 255, 255, 255]))
  expect((await result).reason).toBe("link")
  expect(await own.process.exited).toBe(1)
})

test("a session more than the limit is refused as busy", async () => {
  const own = new Client(localSupervisor())
  const held = Array.from({ length: 32 }, () => own.start(request(skill("return http.fetch()"), { modules: {} })))
  const waiting = held.map((h) => h.id)
  const extra = await own.run(request(skill("return 1")))
  expect(extra.reason).toBe("busy")
  for (const id of waiting) own.kill(id)
  expect(await own.close()).toBe(0)
})

function supervise(
  command: string[],
  over: { maxSessions?: number; dir?: string; bundle?: string[]; measure?: Measure } = {},
) {
  const dir = over.dir ?? mkdtempSync(join(tmpdir(), "supervisor-"))
  const frames: Frame[] = []
  const ended = Promise.withResolvers<string>()
  const decoder = new Decoder()
  const supervisor = new Supervisor({
    command,
    bundle: over.bundle ?? ["/bin/sh", "-c", "exit 3"],
    dir,
    maxSessions: over.maxSessions ?? 2,
    maxBytes: 512 << 20,
    everyMs: 50,
    measure: over.measure ?? measureProcesses,
    send: (bytes) => {
      for (const f of decoder.push(bytes)) {
        frames.push(f)
        if (f.type === CLOSE) ended.resolve(new TextDecoder().decode(f.data))
      }
      return Promise.resolve()
    },
  })
  return { supervisor, dir, frames, ended: ended.promise }
}

const open = (session: number): Frame => ({ session, type: OPEN, data: new Uint8Array() })

test("what a session leaves behind is removed, locked folders too", async () => {
  const leave = "PATH=/bin; mkdir -p a/b; echo x > a/b/c; chmod 000 a/b; chmod 000 a"
  const s = supervise(["/bin/sh", "-c", leave])
  await s.supervisor.handle(open(1))
  expect(await s.ended).toBe("done")
  expect(readdirSync(s.dir)).toEqual([])
  expect(s.supervisor.size).toBe(0)
  s.supervisor.stop()
  rmSync(s.dir, { recursive: true })
})

function running(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return process.platform !== "linux" || !/^State:\s+Z/m.test(readFileSync(`/proc/${pid}/status`, "utf8"))
  } catch {
    return false
  }
}

test("answers nobody reads end the session before they fill the memory", async () => {
  const s = supervise(["/bin/sleep", "1000"])
  await s.supervisor.handle(open(1))
  const frames = Array.from({ length: 34 }, () => ({ session: 1, type: DATA, data: new Uint8Array(1 << 20) }))
  for (const f of frames) void s.supervisor.handle(f)
  expect(await s.ended).toBe("memory")
  await s.supervisor.handle(open(2))
  for (let i = 0; i < 40_000; i++) void s.supervisor.handle({ session: 2, type: DATA, data: new Uint8Array(1) })
  while (s.supervisor.size > 0) await Bun.sleep(5)
  expect(s.frames.map((f) => new TextDecoder().decode(f.data))).toEqual(["memory", "memory"])
  s.supervisor.stop()
  rmSync(s.dir, { recursive: true })
})

test("the largest answers pass as long as they are read", async () => {
  const big = "x".repeat((32 << 20) - 100)
  const body = "let n = 0; for (let i = 0; i < 3; i++) n += http.fetch().length; return n"
  const { done, reason } = await client.run(request(skill(body), { modules: { http: ["fetch"] } }), () => ({
    value: big,
  }))
  expect([done?.value, reason]).toEqual([3 * big.length, "done"])
}, 30_000)

test("code a script makes at run time cannot run a macro", async () => {
  const inner = 'import { cpus } from "node:os" with { type: "macro" }; export const n = cpus()'
  const body = `return await import("data:text/typescript," + encodeURIComponent(${JSON.stringify(inner)})).then(() => "ran", String)`
  expect((await client.run(request(skill(body)))).done?.value).toContain("Macros are disabled")
})

test("a child the script started dies with the session", async () => {
  const s = supervise(["/bin/sh", "-c", "/bin/sleep 1000 & echo $!"])
  await s.supervisor.handle(open(1))
  expect(await s.ended).toBe("done")
  const pid = Number(Buffer.concat(s.frames.filter((f) => f.type === DATA).map((f) => f.data)).toString())
  expect(pid).toBeGreaterThan(1)
  await Bun.sleep(50)
  expect(running(pid)).toBe(false)
  s.supervisor.stop()
  rmSync(s.dir, { recursive: true })
})

test("processes are looked at only while a session or a stray is left", async () => {
  let looks = 0
  let strays = 0
  const s = supervise(["/bin/sleep", "0.3"], {
    measure: () => {
      looks++
      return { bytes: new Map(), strays }
    },
  })
  await Bun.sleep(1000)
  expect(looks).toBe(0)
  await s.supervisor.handle(open(1))
  await Bun.sleep(150)
  expect(looks).toBeGreaterThan(0)
  strays = 1
  await s.ended
  await Bun.sleep(1500)
  let before = looks
  await Bun.sleep(300)
  expect(looks).toBeGreaterThan(before)
  strays = 0
  await Bun.sleep(1500)
  before = looks
  await Bun.sleep(300)
  expect(looks).toBe(before)
  await s.supervisor.handle(open(2))
  await Bun.sleep(150)
  expect(looks).toBeGreaterThan(before)
  s.supervisor.stop()
  rmSync(s.dir, { recursive: true })
}, 10_000)

test("a session that cannot start ends as failed", async () => {
  const gone = supervise(["/bin/sh"], { dir: "/nonexistent" })
  await gone.supervisor.handle(open(1))
  expect(await gone.ended).toBe("failed")
  gone.supervisor.stop()
  const missing = supervise(["/nonexistent/program"])
  await missing.supervisor.handle(open(1))
  expect(await missing.ended).toBe("failed")
  expect(readdirSync(missing.dir)).toEqual([])
  missing.supervisor.stop()
  rmSync(missing.dir, { recursive: true })
})

test.skipIf(process.platform !== "linux")("a script cannot slow or limit other processes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bare-"))
  const bare = join(dir, "runner.js")
  writeFileSync(bare, await Bun.file(join(import.meta.dir, "testing/bare.js")).text())
  const own = new Client(localSupervisor(bare))
  const body = `const os = process.getBuiltinModule("node:os")
try { os.setPriority(${process.pid}, 5); return "open" } catch (e) { return e.info?.code ?? e.code }`
  expect((await own.run(request({ "index.ts": body }))).done?.value).toMatch(/^(EPERM|EACCES)$/)
  await own.close()
  rmSync(dir, { recursive: true })
})

test.skipIf(landlockAbi() < SIGNALS_ABI)(
  "without the script-level locks the kernel still keeps sessions apart",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "bare-"))
    mkdirSync(join(dir, "runner"))
    writeFileSync(join(dir, "secret.txt"), "secret")
    chmodSync(dir, 0o755)
    const bare = join(dir, "runner", "runner.js")
    writeFileSync(bare, await Bun.file(join(import.meta.dir, "testing/bare.js")).text())
    const own = new Client(localSupervisor(bare))
    const body = `const fs = process.getBuiltinModule("node:fs")
const attempt = (f) => { try { f(); return "open" } catch (e) { return e.code } }
return [
  attempt(() => fs.writeFileSync("own.txt", "x")),
  attempt(() => fs.readFileSync(${JSON.stringify(join(dir, "secret.txt"))})),
  attempt(() => fs.writeFileSync(${JSON.stringify(join(dir, "new.txt"))}, "x")),
  attempt(() => process.kill(${process.pid}, 0)),
]`
    const { done } = await own.run(request({ "index.ts": body }))
    expect(done?.value).toEqual(["open", "EACCES", "EACCES", "EPERM"])
    expect(existsSync(join(dir, "new.txt"))).toBe(false)
    await own.close()
    rmSync(dir, { recursive: true })
  },
)
