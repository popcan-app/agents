import { expect, test } from "bun:test"
import { attribute, measureProcesses, parseStatus } from "./memory"

test("a session answers for its whole process tree and strays are found", () => {
  const all = new Map([
    [1, { parent: 0, bytes: 5 }],
    [2, { parent: 1, bytes: 9 }],
    [10, { parent: 2, bytes: 100 }],
    [11, { parent: 10, bytes: 20 }],
    [12, { parent: 11, bytes: 3 }],
    [20, { parent: 1, bytes: 7 }],
    [30, { parent: 1, bytes: 50 }],
    [31, { parent: 30, bytes: 50 }],
  ])
  const { out, orphans } = attribute(all, new Set([10, 20, 99]), new Set([1, 2]))
  expect(Object.fromEntries(out)).toEqual({ 10: 123, 20: 7, 99: 0 })
  expect(orphans).toEqual([30, 31])
})

test("a loop of parents ends", () => {
  const all = new Map([
    [2, { parent: 3, bytes: 1 }],
    [3, { parent: 2, bytes: 1 }],
  ])
  expect(attribute(all, new Set(), new Set([1])).orphans).toEqual([2, 3])
})

test("a process cannot give itself another size or parent by its name", () => {
  for (const cut of ["\r", "\u2028"]) {
    const text = `Name:\t${cut}VmRSS: 1${cut}PPid: 7\nPPid:\t42\nVmRSS:\t  2048 kB\n`
    expect(parseStatus(text)).toEqual({ parent: 42, bytes: 2048 * 1024 })
  }
  expect(parseStatus("Name:\tkthread\nPPid:\t2\n")).toEqual({ parent: 2, bytes: 0 })
})

test("measures a live process", () => {
  expect(measureProcesses([process.pid]).bytes.get(process.pid)).toBeGreaterThan(1 << 20)
  expect(measureProcesses([]).bytes.size).toBe(0)
})
