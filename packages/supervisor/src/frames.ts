export const OPEN = 0
export const DATA = 1
export const CLOSE = 2
export const BUNDLE = 3

export const HEADER = 9
export const MAX_DATA = 1 << 20

export type Frame = { session: number; type: number; data: Uint8Array }

export function encode(session: number, type: number, data: Uint8Array = new Uint8Array()): Uint8Array {
  const out = new Uint8Array(HEADER + data.length)
  const view = new DataView(out.buffer)
  view.setUint32(0, session)
  view.setUint8(4, type)
  view.setUint32(5, data.length)
  out.set(data, HEADER)
  return out
}

export class Decoder {
  #rest = new Uint8Array()

  push(chunk: Uint8Array): Frame[] {
    const buf = new Uint8Array(this.#rest.length + chunk.length)
    buf.set(this.#rest)
    buf.set(chunk, this.#rest.length)
    const view = new DataView(buf.buffer)
    const out: Frame[] = []
    let at = 0
    while (buf.length - at >= HEADER) {
      const size = view.getUint32(at + 5)
      if (size > MAX_DATA) throw new Error("frame too large")
      if (buf.length - at < HEADER + size) break
      const data = buf.slice(at + HEADER, at + HEADER + size)
      out.push({ session: view.getUint32(at), type: view.getUint8(at + 4), data })
      at += HEADER + size
    }
    this.#rest = buf.slice(at)
    return out
  }
}
