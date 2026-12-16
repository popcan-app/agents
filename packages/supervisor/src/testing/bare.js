import { readSync, writeSync } from "node:fs"

const fill = (size) => {
  const buf = Buffer.alloc(size)
  for (let n = 0; n < size;) n += readSync(0, buf, n, size - n, null)
  return buf
}
const request = JSON.parse(fill(fill(4).readUInt32BE(0)).toString())
let message
try {
  const run = new (async () => {}).constructor(request.files["index.ts"])
  message = { kind: "done", value: await run() }
} catch (e) {
  message = { kind: "done", err: { text: String(e) } }
}
const body = Buffer.from(JSON.stringify(message))
const head = Buffer.alloc(4)
head.writeUInt32BE(body.length)
writeSync(1, Buffer.concat([head, body]))
process.exit(0)
