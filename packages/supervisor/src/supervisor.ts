import { chmodSync, mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs"
import { join } from "node:path"
import { BUNDLE, CLOSE, DATA, encode, type Frame, MAX_DATA, OPEN } from "./frames"
import type { Measure } from "./memory"

export type Options = {
  command: string[]
  bundle: string[]
  dir: string
  maxSessions: number
  maxBytes: number
  everyMs: number
  measure: Measure
  send: (frame: Uint8Array) => Promise<void>
}

type Child = Bun.Subprocess<"pipe", "pipe", "ignore">
type Session = { child: Child; dir: string; unread: number; reason: "done" | "crash" | "memory" }

const MAX_UNREAD = 33 << 20
const FRAME_COST = 1 << 10
const QUIET_LOOKS = 20

const ENV = { BUN_JSC_useTailCalls: "0", DO_NOT_TRACK: "1", PATH: "" }

export class Supervisor {
  readonly #o: Options
  readonly #sessions = new Map<number, Session>()
  #timer: ReturnType<typeof setInterval> | undefined
  #quiet = 0

  constructor(o: Options) {
    this.#o = o
  }

  get size(): number {
    return this.#sessions.size
  }

  stop(): void {
    this.#rest()
    for (const s of this.#sessions.values()) {
      kill(s.child.pid)
      remove(s.dir)
    }
  }

  async handle({ session, type, data }: Frame): Promise<void> {
    if (type === OPEN) {
      await this.#open(session, new TextDecoder().decode(data), this.#o.command)
    } else if (type === BUNDLE) {
      await this.#open(session, "", this.#o.bundle)
    } else if (type === CLOSE) {
      this.#kill(session)
    } else if (type === DATA) {
      const s = this.#sessions.get(session)
      if (s) await this.#feed(s, data)
    }
  }

  async #feed(s: Session, data: Uint8Array): Promise<void> {
    const size = data.length + FRAME_COST
    if (s.unread + size > MAX_UNREAD) {
      s.reason = "memory"
      kill(s.child.pid)
      return
    }
    s.unread += size
    try {
      void s.child.stdin.write(data)
      await s.child.stdin.flush()
      s.unread -= size
    } catch {
      kill(s.child.pid)
    }
  }

  async #open(id: number, timeZone: string, command: string[]): Promise<void> {
    if (this.#sessions.has(id)) return
    if (this.#sessions.size >= this.#o.maxSessions) {
      await this.#end(id, "busy")
      return
    }
    let s: Session
    try {
      s = this.#spawn(timeZone, command)
    } catch {
      await this.#end(id, "failed")
      return
    }
    this.#sessions.set(id, s)
    this.#quiet = 0
    this.#timer ??= setInterval(() => this.#weigh(), this.#o.everyMs)
    void this.#relay(id, s)
  }

  #spawn(timeZone: string, command: string[]): Session {
    const dir = realpathSync(mkdtempSync(join(this.#o.dir, "run-")))
    const tz = /^[A-Za-z0-9_+/-]{0,64}$/.test(timeZone) ? timeZone : ""
    try {
      const child = Bun.spawn(command, {
        cwd: dir,
        env: { ...ENV, TMPDIR: dir, TZ: tz },
        stdin: "pipe",
        stdout: "pipe",
        stderr: "ignore",
        detached: true,
      })
      return { child, dir, unread: 0, reason: "done" }
    } catch (e) {
      remove(dir)
      throw e
    }
  }

  async #relay(id: number, s: Session): Promise<void> {
    const ended = s.child.exited.finally(() => kill(s.child.pid))
    try {
      for await (const chunk of s.child.stdout) {
        for (let at = 0; at < chunk.length; at += MAX_DATA) {
          await this.#o.send(encode(id, DATA, chunk.subarray(at, at + MAX_DATA)))
        }
      }
    } catch {
      s.reason = "crash"
      kill(s.child.pid)
    }
    const code = await ended
    if (code !== 0 && s.reason === "done") s.reason = "crash"
    this.#sessions.delete(id)
    remove(s.dir)
    await this.#end(id, s.reason)
  }

  async #end(id: number, reason: string): Promise<void> {
    await this.#o.send(encode(id, CLOSE, new TextEncoder().encode(reason))).catch(() => {})
  }

  #kill(id: number): void {
    const s = this.#sessions.get(id)
    if (s) kill(s.child.pid)
  }

  #rest(): void {
    clearInterval(this.#timer)
    this.#timer = undefined
  }

  #weigh(): void {
    const sessions = [...this.#sessions.values()]
    const { bytes, strays } = this.#o.measure(sessions.map((s) => s.child.pid))
    this.#quiet = sessions.length === 0 && strays === 0 ? this.#quiet + 1 : 0
    if (this.#quiet >= QUIET_LOOKS) this.#rest()
    for (const s of sessions) {
      if ((bytes.get(s.child.pid) ?? 0) <= this.#o.maxBytes) continue
      s.reason = "memory"
      kill(s.child.pid)
    }
  }
}

function kill(pid: number): void {
  try {
    process.kill(-pid, "SIGKILL")
  } catch {
    return
  }
}

function remove(dir: string): void {
  try {
    rmSync(dir, { recursive: true, force: true })
  } catch {
    try {
      unlock(dir)
      rmSync(dir, { recursive: true, force: true })
    } catch {
      return
    }
  }
}

function unlock(dir: string): void {
  chmodSync(dir, 0o700)
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) unlock(join(dir, entry.name))
  }
}
