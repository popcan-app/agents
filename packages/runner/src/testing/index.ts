import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type Message, type Reply, type Request, VERSION } from "../wire"

export type Done = Extract<Message, { kind: "done" }>
export type Answer = (m: Message) => Reply

const LIMITS = { hostCalls: 100, valueBytes: 1 << 20, sourceBytes: 512 << 10, files: 50, logLines: 100 }
const STACK = 'ulimit -Ss 8176; exec "$0" "$@"'
const ASKS = new Set(["host", "now", "rand", "checkpoint", "stepBegin"])

export function request(files: Record<string, string>, over: Partial<Request> = {}): Request {
  return { version: VERSION, op: "call", entry: "index.ts", fn: "run", files, limits: LIMITS, modules: {}, ...over }
}

export function skill(body: string): Record<string, string> {
  const head = 'import { fn, http, log, step, warn } from "popcan"'
  return { "index.ts": `${head}\nexport const run = fn({}, async () => {\n${body}\n})\n` }
}

export function frame(v: unknown): Uint8Array {
  const body = new TextEncoder().encode(JSON.stringify(v))
  const out = new Uint8Array(4 + body.length)
  new DataView(out.buffer).setUint32(0, body.length)
  out.set(body, 4)
  return out
}

export class Conversation {
  readonly messages: Message[] = []
  readonly #answer: Answer
  readonly #reply: (bytes: Uint8Array) => void
  #rest = Buffer.alloc(0)

  constructor(answer: Answer, reply: (bytes: Uint8Array) => void) {
    this.#answer = answer
    this.#reply = reply
  }

  get done(): Done | undefined {
    return this.messages.find((m) => m.kind === "done")
  }

  push(chunk: Uint8Array): void {
    this.#rest = Buffer.concat([this.#rest, chunk])
    while (this.#rest.length >= 4) {
      const end = 4 + this.#rest.readUInt32BE(0)
      if (this.#rest.length < end) return
      const m = JSON.parse(this.#rest.toString("utf8", 4, end)) as Message
      this.#rest = this.#rest.subarray(end)
      this.messages.push(m)
      if (ASKS.has(m.kind)) this.#reply(frame(this.#answer(m)))
    }
  }
}

export function build(main: string, to: string, entry = "src/main.ts"): string {
  const made = Bun.spawnSync([process.execPath, "build", entry, "--target=bun", "--minify-syntax", `--outfile=${to}`], {
    cwd: main,
    stderr: "pipe",
  })
  if (!made.success) throw new Error(made.stderr.toString())
  return to
}

const RUNNER = join(import.meta.dir, "../..")
let bundle: string | undefined

export function runnerBundle(): string {
  bundle ??= build(RUNNER, join(mkdtempSync(join(tmpdir(), "runner-bundle-")), "runner.js"))
  return bundle
}

export async function play(
  req: Request,
  answer: Answer = () => ({ value: null }),
): Promise<{ messages: Message[]; done: Done | undefined; code: number }> {
  const dir = mkdtempSync(join(tmpdir(), "runner-test-"))
  const child = Bun.spawn(["/bin/sh", "-c", STACK, process.execPath, "--smol", "--no-macros", runnerBundle()], {
    cwd: dir,
    env: { BUN_JSC_useTailCalls: "0", PATH: "", TMPDIR: dir },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "ignore",
  })
  const send = (bytes: Uint8Array): void => {
    void child.stdin.write(bytes)
    void child.stdin.flush()
  }
  const talk = new Conversation(answer, send)
  send(frame(req))
  for await (const chunk of child.stdout) talk.push(chunk)
  const code = await child.exited
  rmSync(dir, { recursive: true, force: true })
  return { messages: talk.messages, done: talk.done, code }
}
