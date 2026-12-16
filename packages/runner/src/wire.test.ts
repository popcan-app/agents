import { expect, test } from "bun:test"
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { frame } from "./testing"
import { Channel, failure, MAX_FRAME } from "./wire"

function channel(input: Uint8Array): { wire: Channel; sent: () => Buffer; end: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "wire-"))
  writeFileSync(join(dir, "in"), input)
  const [a, b] = [openSync(join(dir, "in"), "r"), openSync(join(dir, "out"), "w")]
  const end = (): void => {
    closeSync(a)
    closeSync(b)
    rmSync(dir, { recursive: true })
  }
  return { wire: new Channel(a, b), sent: () => readFileSync(join(dir, "out")), end }
}

test("frames round trip and a remote error is thrown as it came", () => {
  const c = channel(Buffer.concat([frame({ value: "😀" }), frame({ err: { text: "no", kinds: ["capability"] } })]))
  expect(c.wire.ask({ kind: "now" })).toEqual({ value: "😀" })
  expect(() => c.wire.ask({ kind: "rand" })).toThrow("no")
  expect(c.sent()).toEqual(Buffer.concat([frame({ kind: "now" }), frame({ kind: "rand" })]))
  c.end()
})

test("an oversized frame is refused before it is read", () => {
  const head = new Uint8Array(4)
  new DataView(head.buffer).setUint32(0, MAX_FRAME + 1)
  const c = channel(head)
  expect(() => c.wire.read()).toThrow("internal failure: frame")
  expect(() => c.wire.send({ kind: "log", level: "info", text: "x".repeat(MAX_FRAME) })).toThrow("limit exceeded")
  c.end()
})

test("a failure names every kind it has", () => {
  expect(failure(["script", "notFound"], "x").wire).toEqual({
    text: "scripthost: script error: scripthost: not found: x",
    kinds: ["script", "notFound"],
  })
})
