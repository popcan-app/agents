import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { serve } from "./bundle"
import { Decoder } from "./frames"
import { confine, landlockAbi, SIGNALS_ABI } from "./landlock"
import { limitStack } from "./libc"
import { measureContainer, measureProcesses } from "./memory"
import { closeCalls } from "./seccomp"
import { Supervisor } from "./supervisor"

const MAX_SESSIONS = 32
const MAX_BYTES = 512 << 20
const CHECK_EVERY_MS = 50
const RUNNER_FLAGS = ["--smol", "--no-macros", "--no-install", "--no-addons"]
const START = "--start"
const START_BUNDLE = "--start-bundle"
const BUNDLE = "--bundle"
const CONTAINER = "--container"

function start(program: string[]): never {
  limitStack()
  if (landlockAbi() > 0) {
    confine({
      [process.cwd()]: "own",
      [process.execPath]: "run",
      [dirname(program[0] ?? "")]: "read",
      "/lib": "run",
      "/lib64": "run",
      "/usr/lib": "run",
      "/proc/self": "read",
    })
  }
  closeCalls()
  process.execve?.(process.execPath, [process.execPath, ...RUNNER_FLAGS, ...program], process.env)
  throw new Error("the session did not start")
}

function command(program: string[], first: string): string[] {
  if (process.platform === "linux") return [process.execPath, "--smol", import.meta.path, first, ...program]
  return [
    "/bin/sh",
    "-c",
    'ulimit -Ss 8176; exec /usr/bin/env -u PWD -u OLDPWD -u SHLVL -u _ "$0" "$@"',
    process.execPath,
    ...RUNNER_FLAGS,
    ...program,
  ]
}

function warn(): void {
  const abi = landlockAbi()
  if (abi >= SIGNALS_ABI) return
  const missing = abi === 0 ? "files and signals" : "signals"
  console.error(`agents: this kernel cannot keep scripts apart by ${missing} (Landlock ABI ${abi})`)
}

async function supervise(runner: string, container: boolean): Promise<void> {
  warn()
  const out = Bun.stdout.writer()
  let last = Promise.resolve()
  const supervisor = new Supervisor({
    command: command([runner], START),
    bundle: command([import.meta.path, BUNDLE], START_BUNDLE),
    dir: tmpdir(),
    maxSessions: MAX_SESSIONS,
    maxBytes: MAX_BYTES,
    everyMs: CHECK_EVERY_MS,
    measure: container ? measureContainer : measureProcesses,
    send: (frame) => {
      last = last.then(async () => {
        void out.write(frame)
        await out.flush()
      })
      return last
    },
  })
  const decoder = new Decoder()
  let code = 0
  try {
    for await (const chunk of Bun.stdin.stream()) {
      for (const frame of decoder.push(chunk)) void supervisor.handle(frame)
    }
  } catch {
    code = 1
  }
  supervisor.stop()
  process.exit(code)
}

const args = process.argv.slice(2)
if (args[0] === START) start([args[1] ?? ""])
if (args[0] === START_BUNDLE) start(args.slice(1))
if (args[0] === BUNDLE) await serve(process.cwd())
const container = args[0] === CONTAINER
const runner = args[container ? 1 : 0] ?? join(dirname(import.meta.path), "runner.js")
await supervise(runner, container)
