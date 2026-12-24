import { readdirSync, readFileSync } from "node:fs"

export type Measured = { bytes: Map<number, number>; strays: number }
export type Measure = (pids: number[]) => Measured

type Status = { parent: number; bytes: number; zombie: boolean }

const DEPTH = 64

export function parseStatus(text: string): Status {
  const rows = new Map(text.split("\n").map((row) => [row.split(":", 1)[0], row]))
  const field = (name: string): number => Number(/^\w+:\s+(\d+)/.exec(rows.get(name) ?? "")?.[1] ?? 0)
  const zombie = /^State:\s+Z/.test(rows.get("State") ?? "")
  return { parent: field("PPid"), bytes: field("VmRSS") * 1024, zombie }
}

function status(pid: number): Status | undefined {
  try {
    return parseStatus(readFileSync(`/proc/${pid}/status`, "utf8"))
  } catch {
    return undefined
  }
}

export function measureProcesses(pids: number[]): Measured {
  if (process.platform === "linux")
    return { bytes: new Map(pids.map((pid) => [pid, status(pid)?.bytes ?? 0])), strays: 0 }
  if (pids.length === 0) return { bytes: new Map(), strays: 0 }
  const ps = Bun.spawnSync(["/bin/ps", "-o", "pid=,rss=", "-p", pids.join(",")])
  const rows = ps.stdout.toString().trim().split("\n")
  const bytes = new Map(
    rows.map((row) => {
      const [pid = 0, kib = 0] = row.trim().split(/\s+/).map(Number)
      return [pid, kib * 1024]
    }),
  )
  return { bytes, strays: 0 }
}

export function measureContainer(pids: number[]): Measured {
  const all = new Map<number, Status>()
  for (const name of readdirSync("/proc")) {
    const s = /^\d+$/.test(name) ? status(Number(name)) : undefined
    if (s) all.set(Number(name), s)
  }
  const { out, orphans, strays } = attribute(all, new Set(pids), new Set([1, process.pid]))
  for (const pid of orphans) {
    try {
      process.kill(pid, "SIGKILL")
    } catch {
      continue
    }
  }
  return { bytes: out, strays }
}

export function attribute(
  all: ReadonlyMap<number, Status>,
  sessions: ReadonlySet<number>,
  roots: ReadonlySet<number>,
): { out: Map<number, number>; orphans: number[]; strays: number } {
  const out = new Map([...sessions].map((pid) => [pid, 0]))
  const orphans: number[] = []
  let strays = 0
  for (const [pid, { bytes, zombie }] of all) {
    if (roots.has(pid)) continue
    let at = pid
    for (let i = 0; i < DEPTH && !sessions.has(at); i++) at = all.get(at)?.parent ?? 0
    if (sessions.has(at)) out.set(at, (out.get(at) ?? 0) + bytes)
    else {
      orphans.push(pid)
      if (!zombie) strays++
    }
  }
  return { out, orphans, strays }
}
