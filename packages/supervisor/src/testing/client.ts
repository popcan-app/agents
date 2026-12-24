import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type Answer, build, Conversation, type Done, frame, runnerBundle } from "@popcan/runner/testing"
import type { Message, Request } from "@popcan/runner/wire"
import { BUNDLE, CLOSE, DATA, Decoder, encode, MAX_DATA, OPEN } from "../frames"

type Open = { talk: Conversation; ended: (reason: string) => void }

export type Result = { messages: Message[]; done: Done | undefined; reason: string }

const PACKAGE = join(import.meta.dir, "../..")

let bundle: string | undefined

function built(): string {
  if (bundle !== undefined) return bundle
  const dir = mkdtempSync(join(tmpdir(), "supervisor-bundle-"))
  build(PACKAGE, join(dir, "bundler.js"), "src/bundler.ts")
  bundle = build(PACKAGE, join(dir, "supervisor.js"))
  return bundle
}

export function localSupervisor(runner = runnerBundle()): string[] {
  return [process.execPath, "--smol", built(), runner]
}

export class Client {
  readonly process: Bun.Subprocess<"pipe", "pipe", "pipe">
  readonly #sessions = new Map<number, Open>()
  #next = 0

  constructor(command: string[]) {
    this.process = Bun.spawn(command, { stdin: "pipe", stdout: "pipe", stderr: "pipe" })
    void this.#read()
  }

  raw(bytes: Uint8Array): void {
    void this.process.stdin.write(bytes)
    void this.process.stdin.flush()
  }

  #send(id: number, bytes: Uint8Array): void {
    for (let at = 0; at < bytes.length; at += MAX_DATA) this.raw(encode(id, DATA, bytes.subarray(at, at + MAX_DATA)))
  }

  async #read(): Promise<void> {
    const decoder = new Decoder()
    for await (const chunk of this.process.stdout) {
      for (const { session, type, data } of decoder.push(chunk)) {
        const s = this.#sessions.get(session)
        if (type === DATA) s?.talk.push(data)
        if (type !== CLOSE) continue
        this.#sessions.delete(session)
        s?.ended(new TextDecoder().decode(data))
      }
    }
    for (const s of this.#sessions.values()) s.ended("link")
  }

  start(
    req: Request,
    answer: Answer = () => ({ value: null }),
    timeZone = "",
  ): { id: number; talk: Conversation; result: Promise<Result> } {
    return this.#start(encode(0, OPEN, new TextEncoder().encode(timeZone)), req, answer)
  }

  /** A bundle session: the supervisor's own bundler instead of a runner. */
  bundle(req: unknown): Promise<Result> {
    return this.#start(encode(0, BUNDLE), req, () => ({ value: null })).result
  }

  #start(open: Uint8Array, req: unknown, answer: Answer): { id: number; talk: Conversation; result: Promise<Result> } {
    const id = ++this.#next
    const talk = new Conversation(answer, (bytes) => this.#send(id, bytes))
    const { promise, resolve } = Promise.withResolvers<Result>()
    const ended = (reason: string): void => resolve({ messages: talk.messages, done: talk.done, reason })
    this.#sessions.set(id, { talk, ended })
    new DataView(open.buffer).setUint32(0, id)
    this.raw(open)
    this.#send(id, frame(req))
    return { id, talk, result: promise }
  }

  run(req: Request, answer?: Answer, timeZone?: string): Promise<Result> {
    return this.start(req, answer, timeZone).result
  }

  kill(id: number): void {
    this.raw(encode(id, CLOSE))
  }

  async close(): Promise<number> {
    await this.process.stdin.end()
    return this.process.exited
  }
}
