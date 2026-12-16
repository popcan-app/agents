import { closeSync, constants, openSync, statSync } from "node:fs"
import { address, libc } from "./libc"

const CREATE_RULESET = 444n
const ADD_RULE = 445n
const RESTRICT_SELF = 446n
const CREATE_RULESET_VERSION = 1n
const RULE_PATH_BENEATH = 1n
const O_PATH = 0o10000000
const PR_SET_NO_NEW_PRIVS = 38n

const EXECUTE = 1n << 0n
const WRITE_FILE = 1n << 1n
const READ_FILE = 1n << 2n
const READ_DIR = 1n << 3n
const FIRST_ABI = (1n << 13n) - 1n
const REFER = 1n << 13n
const TRUNCATE = 1n << 14n
const IOCTL_DEV = 1n << 15n
const FILE_ONLY = EXECUTE | WRITE_FILE | READ_FILE | TRUNCATE | IOCTL_DEV
const ALL_TCP = 3n
const ALL_SCOPES = 3n

export const SIGNALS_ABI = 6

export type Access = "own" | "read" | "run"

export function landlockAbi(): number {
  if (process.platform !== "linux") return 0
  try {
    return Math.max(Number(libc().syscall(CREATE_RULESET, 0n, 0n, CREATE_RULESET_VERSION, 0n)), 0)
  } catch {
    return 0
  }
}

function handled(abi: number): bigint {
  return FIRST_ABI | (abi >= 2 ? REFER : 0n) | (abi >= 3 ? TRUNCATE : 0n) | (abi >= 5 ? IOCTL_DEV : 0n)
}

export function confine(paths: Record<string, Access>): void {
  const abi = landlockAbi()
  if (abi < 1) throw new Error("landlock is not available")
  const c = libc()
  const all = handled(abi)
  const allowed: Record<Access, bigint> = {
    own: all & ~EXECUTE,
    read: READ_FILE | READ_DIR,
    run: READ_FILE | READ_DIR | EXECUTE,
  }
  const rules = new BigUint64Array([all, abi >= 4 ? ALL_TCP : 0n, abi >= SIGNALS_ABI ? ALL_SCOPES : 0n])
  const size = abi >= SIGNALS_ABI ? 24n : abi >= 4 ? 16n : 8n
  const ruleset = c.syscall(CREATE_RULESET, address(rules), size, 0n, 0n)
  if (ruleset < 0n) throw new Error("landlock refused the rule set")
  for (const [path, access] of Object.entries(paths)) {
    const stat = statSync(path, { throwIfNoEntry: false })
    if (!stat) continue
    const fd = openSync(path, constants.O_RDONLY | O_PATH)
    const rule = new DataView(new ArrayBuffer(12))
    rule.setBigUint64(0, allowed[access] & (stat.isDirectory() ? all : FILE_ONLY & all), true)
    rule.setInt32(8, fd, true)
    const added = c.syscall(ADD_RULE, ruleset, RULE_PATH_BENEATH, address(rule), 0n)
    closeSync(fd)
    if (added !== 0n) throw new Error("landlock refused a rule")
  }
  if (c.prctl(PR_SET_NO_NEW_PRIVS, 1n, 0n, 0n, 0n) !== 0) throw new Error("no_new_privs was refused")
  if (c.syscall(RESTRICT_SELF, ruleset, 0n, 0n, 0n) !== 0n) throw new Error("landlock refused to restrict the process")
}
