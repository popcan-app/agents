export const CLOSED = [
  "bun:ffi",
  "bun:sqlite",
  "child_process",
  "cluster",
  "fs",
  "fs/promises",
  "module",
  "v8",
  "vm",
  "wasi",
  "worker_threads",
]

const GLOBALS = ["BroadcastChannel", "ShadowRealm", "WebSocket", "Worker", "alert", "confirm", "prompt"]

const BUN = new Set([
  "deepEquals",
  "deepMatch",
  "escapeHTML",
  "hash",
  "nanoseconds",
  "peek",
  "randomUUIDv5",
  "randomUUIDv7",
  "revision",
  "semver",
  "sleep",
  "sleepSync",
  "stringWidth",
  "stripANSI",
  "version",
])

const PROCESS = new Set([
  "_exiting",
  "_tickCallback",
  "arch",
  "argv",
  "cwd",
  "emitWarning",
  "env",
  "exit",
  "exitCode",
  "hrtime",
  "isBun",
  "memoryUsage",
  "nextTick",
  "pid",
  "platform",
  "reallyExit",
  "release",
  "uptime",
  "version",
  "versions",
])

function strip(target: object, keep: ReadonlySet<PropertyKey> = new Set()): void {
  for (const key of Reflect.ownKeys(target)) {
    if (keep.has(key)) continue
    if (!Reflect.deleteProperty(target, key)) {
      try {
        Reflect.set(target, key, undefined)
      } catch {
        continue
      }
    }
  }
}

export type Write = (level: "info" | "warn", args: unknown[]) => void

function quietConsole(write: Write): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const name of Object.keys(console)) out[name] = () => {}
  for (const name of ["log", "info", "debug", "trace", "dir", "dirxml", "table", "group", "groupCollapsed"]) {
    out[name] = (...args: unknown[]) => write("info", args)
  }
  for (const name of ["warn", "error"]) out[name] = (...args: unknown[]) => write("warn", args)
  out.assert = (ok: unknown, ...args: unknown[]) => {
    if (!ok) write("warn", ["Assertion failed", ...args])
  }
  return out
}

export function lockdown(write: Write): void {
  const stream = {
    write: (chunk: unknown) => {
      write("info", [typeof chunk === "string" ? chunk.trimEnd() : "[bytes]"])
      return true
    },
  }
  const quiet = quietConsole(write)
  const modules: unknown[] = CLOSED.map((name) => process.getBuiltinModule(name))
  strip(process, PROCESS)
  strip(Bun, BUN)
  for (const found of modules) {
    if ((typeof found === "object" && found !== null) || typeof found === "function") strip(found)
  }
  Object.assign(process, { stdout: stream, stderr: stream })
  for (const name of GLOBALS) Reflect.deleteProperty(globalThis, name)
  Object.assign(globalThis, {
    console: quiet,
    fetch: () => Promise.reject(new Error('there is no network here; use http from "popcan"')),
  })
}
