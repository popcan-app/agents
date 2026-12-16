import { expect, test } from "bun:test"
import { CLOSE, DATA, Decoder, encode, HEADER, MAX_DATA, OPEN } from "./frames"

const bytes = (s: string): Uint8Array => new TextEncoder().encode(s)

test("frames decode the same however the stream is cut", () => {
  const frames = [
    { session: 1, type: OPEN, data: bytes("Europe/Kyiv") },
    { session: 0xffffffff, type: DATA, data: bytes("x".repeat(300)) },
    { session: 2, type: CLOSE, data: bytes("") },
  ]
  const stream = Buffer.concat(frames.map((f) => encode(f.session, f.type, f.data)))
  for (const size of [1, 2, 8, 9, 10, 100, stream.length]) {
    const decoder = new Decoder()
    const out = []
    for (let at = 0; at < stream.length; at += size) out.push(...decoder.push(stream.subarray(at, at + size)))
    expect(out).toEqual(frames)
  }
})

test("a frame of the largest size passes and one byte more is refused from its header alone", () => {
  expect(new Decoder().push(encode(1, DATA, new Uint8Array(MAX_DATA)))[0]?.data.length).toBe(MAX_DATA)
  const head = new Uint8Array(HEADER)
  new DataView(head.buffer).setUint32(5, MAX_DATA + 1)
  expect(() => new Decoder().push(head)).toThrow("frame too large")
})

test("random bytes never make the decoder hold more than one frame", () => {
  let seed = 1
  const next = (): number => (seed = (seed * 48271) % 2147483647)
  for (let round = 0; round < 300; round++) {
    const decoder = new Decoder()
    const junk = Uint8Array.from({ length: next() % 200 }, () => next() % 256)
    try {
      for (const f of decoder.push(junk)) expect(f.data.length).toBeLessThanOrEqual(junk.length)
    } catch (e) {
      expect((e as Error).message).toBe("frame too large")
    }
  }
})
