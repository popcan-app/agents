import { expect, test } from "bun:test"
import { attribute, measureProcesses, parseStatus } from "./memory"

test("a session answers for its whole process tree and strays are found", () => {
  const all = new Map([
    [1, { parent: 0, bytes: 5, zombie: false }],
    [2, { parent: 1, bytes: 9, zombie: false }],
    [10, { parent: 2, bytes: 100, zombie: false }],
    [11, { parent: 10, bytes: 20, zombie: false }],
    [12, { parent: 11, bytes: 3, zombie: false }],
    [20, { parent: 1, bytes: 7, zombie: false }],
    [30, { parent: 1, bytes: 50, zombie: false }],
    [31, { parent: 30, bytes: 50, zombie: false }],
  ])
  const { out, orphans } = attribute(all, new Set([10, 20, 99]), new Set([1, 2]))
  expect(Object.fromEntries(out)).toEqual({ 10: 123, 20: 7, 99: 0 })
  expect(orphans).toEqual([30, 31])
})

test("a zombie nobody collects is not a stray left to end", () => {
  const status = parseStatus("Name:\tsleep\nState:\tZ (zombie)\nPPid:\t1\n")
  const { orphans, strays } = attribute(new Map([[30, status]]), new Set(), new Set([1]))
  expect(orphans).toEqual([30])
  expect(strays).toBe(0)
  expect(attribute(new Map([[30, { ...status, zombie: false }]]), new Set(), new Set([1])).strays).toBe(1)
})

test("a loop of parents ends", () => {
  const all = new Map([
    [2, { parent: 3, bytes: 1, zombie: false }],
    [3, { parent: 2, bytes: 1, zombie: false }],
  ])
  expect(attribute(all, new Set(), new Set([1])).orphans).toEqual([2, 3])
})

test("a process cannot give itself another size or parent by its name", () => {
  for (const cut of ["\r", "\u2028"]) {
    const text = `Name:\t${cut}VmRSS: 1${cut}PPid: 7\nPPid:\t42\nVmRSS:\t  2048 kB\n`
    expect(parseStatus(text)).toEqual({ parent: 42, bytes: 2048 * 1024, zombie: false })
  }
  expect(parseStatus("Name:\tkthread\nPPid:\t2\n")).toEqual({ parent: 2, bytes: 0, zombie: false })
})

test("measures a live process", () => {
  expect(measureProcesses([process.pid]).bytes.get(process.pid)).toBeGreaterThan(1 << 20)
  expect(measureProcesses([]).bytes.size).toBe(0)
})
