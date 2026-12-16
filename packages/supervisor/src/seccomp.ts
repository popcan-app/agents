import { address, libc } from "./libc"

const CALLS = {
  x64: {
    arch: 0xc000003e,
    limits: 302,
    closed: {
      shmget: 29,
      semget: 64,
      msgget: 68,
      setpriority: 141,
      sched_setparam: 142,
      sched_setscheduler: 144,
      sched_setaffinity: 203,
      mq_open: 240,
      ioprio_set: 251,
      inotify_add_watch: 254,
      sched_setattr: 314,
    },
  },
  arm64: {
    arch: 0xc00000b7,
    limits: 261,
    closed: {
      inotify_add_watch: 27,
      ioprio_set: 30,
      sched_setparam: 118,
      sched_setscheduler: 119,
      sched_setaffinity: 122,
      setpriority: 140,
      mq_open: 180,
      msgget: 186,
      semget: 190,
      shmget: 194,
      sched_setattr: 274,
    },
  },
} as const

const LOAD = 0x20
const EQUAL = 0x15
const AT_LEAST = 0x35
const RETURN = 0x06
const ALLOW = 0x7fff0000
const REFUSE = 0x00050001
const X32 = 0x40000000

const CALL_OFFSET = 0
const ARCH_OFFSET = 4
const PROCESS_OFFSET = 16

const PR_SET_SECCOMP = 22n
const MODE_FILTER = 2n
const PR_SET_NO_NEW_PRIVS = 38n

type Step = [code: number, yes: number, no: number, value: number]

function filter(arch: keyof typeof CALLS): DataView {
  const { arch: id, limits, closed } = CALLS[arch]
  const numbers = Object.values(closed)
  const refuse = numbers.length + 8
  const steps: Step[] = [
    [LOAD, 0, 0, ARCH_OFFSET],
    [EQUAL, 0, refuse - 2, id],
    [LOAD, 0, 0, CALL_OFFSET],
    [AT_LEAST, refuse - 4, 0, X32],
    ...numbers.map((n, i): Step => [EQUAL, refuse - 5 - i, 0, n]),
    [EQUAL, 0, 2, limits],
    [LOAD, 0, 0, PROCESS_OFFSET],
    [EQUAL, 0, 1, 0],
    [RETURN, 0, 0, ALLOW],
    [RETURN, 0, 0, REFUSE],
  ]
  const out = new DataView(new ArrayBuffer(steps.length * 8))
  steps.forEach(([code, yes, no, value], i) => {
    out.setUint16(i * 8, code, true)
    out.setUint8(i * 8 + 2, yes)
    out.setUint8(i * 8 + 3, no)
    out.setUint32(i * 8 + 4, value, true)
  })
  return out
}

export function closeCalls(): boolean {
  const { arch } = process
  if (arch !== "x64" && arch !== "arm64") return false
  const steps = filter(arch)
  const program = new DataView(new ArrayBuffer(16))
  program.setUint16(0, steps.byteLength / 8, true)
  program.setBigUint64(8, address(steps), true)
  const c = libc()
  if (c.prctl(PR_SET_NO_NEW_PRIVS, 1n, 0n, 0n, 0n) !== 0) throw new Error("no_new_privs was refused")
  return c.prctl(PR_SET_SECCOMP, MODE_FILTER, address(program), 0n, 0n) === 0
}
