import { dlopen, ptr } from "bun:ffi"

const args = ["i64", "i64", "i64", "i64", "i64"] as const
const CALLS = {
  syscall: { args, returns: "i64" },
  prctl: { args, returns: "i32" },
} as const
const LIMITS = {
  getrlimit: { args: ["i32", "ptr"], returns: "i32" },
  setrlimit: { args: ["i32", "ptr"], returns: "i32" },
} as const

const RLIMIT_STACK = 3
const STACK_BYTES = 8n << 20n

const NAMES = [`libc.musl-${process.arch === "arm64" ? "aarch64" : "x86_64"}.so.1`, "libc.so.6"]

function first<T>(open: (name: string) => T): T {
  let last: unknown
  for (const name of NAMES) {
    try {
      return open(name)
    } catch (e) {
      last = e
    }
  }
  throw last
}

export const libc = () => first((name) => dlopen(name, CALLS).symbols)

export const address = (memory: DataView | BigUint64Array): bigint => BigInt(ptr(memory))

export function limitStack(): void {
  const c = first((name) => dlopen(name, LIMITS).symbols)
  const limit = new BigUint64Array(2)
  if (c.getrlimit(RLIMIT_STACK, limit) !== 0) throw new Error("the stack limit cannot be read")
  if ((limit[0] ?? 0n) <= STACK_BYTES) return
  limit[0] = STACK_BYTES
  if (c.setrlimit(RLIMIT_STACK, limit) !== 0) throw new Error("the stack limit cannot be set")
}
