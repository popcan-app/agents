import { expect, test } from "bun:test"
import { play, request } from "@popcan/runner/testing"

const source = `import { ai, kv, mail, notify, s, server, sms } from "popcan/public"
const io = { input: s.object({}), output: s.any() }
export const meta = { title: "Page" }
export const think = server({ ...io, needs: ["ai"] }, () => ai.text({ prompt: "Hi" }))
export const count = server({ ...io, needs: ["kv"], mutates: true }, () => { kv.set("n", 1); return kv.get("n") })
export const write = server({ ...io, needs: ["mail.send"] }, () => mail.send({ to: "a@example.com", subject: "Hi", text: "Hi" }))
export const text = server({ ...io, needs: ["sms.send"] }, () => sms.send({ to: "+15550142", text: "Hi" }))
export const tell = server({ ...io, needs: ["notify"] }, () => notify.send("Hi", "there"))
export const read = server({ ...io, needs: ["mail"] }, () => mail.search({}))
export const draw = server({ ...io, needs: ["ai"] }, () => ai.image({ prompt: "Hi" }))
`
const files = { "index.ts": source }
const modules = {
  ai: ["text", "image"],
  kv: ["get", "set"],
  mail: ["send", "search"],
  sms: ["send"],
  notify: ["send"],
}

test("a function that sends says so without more words", async () => {
  const told = await play(request(files, { op: "describe" }))
  expect(told.done?.functions?.filter((f) => f.risk.length > 0).map((f) => [f.name, f.risk, f.mutates])).toEqual([
    ["text", ["sends"], true],
    ["write", ["sends"], true],
  ])
})

test.each([
  ["think", ["ai.text"]],
  ["count", ["kv.set", "kv.get"]],
  ["write", ["mail.send"]],
  ["text", ["sms.send"]],
  ["tell", ["notify.send"]],
])("%s asks the host", async (fn, asked) => {
  const call = await play(request(files, { fn, modules }), () => ({ value: 7 }))
  expect(call.done?.err).toBeUndefined()
  expect(call.messages.flatMap((m) => (m.kind === "host" ? [`${m.module}.${m.fn}`] : []))).toEqual(asked)
  expect(call.done?.value).toBe(7)
})

test("without the module a call is refused, and no part offers more than a page may have", async () => {
  expect((await play(request(files, { fn: "think" }))).done?.err?.kinds).toEqual(["capability"])
  for (const fn of ["read", "draw"]) {
    const call = await play(request(files, { fn, modules }), () => ({ value: 7 }))
    expect(call.done?.err?.text).toContain("is not a function")
    expect(call.messages.map((m) => m.kind)).toEqual(["done"])
  }
})

test("a function fetches through the host, and not without the right", async () => {
  const page = `import { s, server } from "popcan/public"
export const meta = { title: "Page", hosts: ["api.example.com"] }
const load = async (path) => (await fetch("https://api.example.com/" + path)).json()
export const read = server({ input: s.object({ path: s.string() }), output: s.any(), needs: ["net"] }, async ({ path }) => (await load(path)).n)
`
  const over = { fn: "read", params: '{"path":"v1"}', modules: { http: ["fetch"] } }
  const call = await play(request({ "index.ts": page }, over), () => ({
    value: { status: 200, url: "https://api.example.com/v1", headers: {}, body: '{"n":3}' },
  }))
  expect(call.done?.err).toBeUndefined()
  expect(call.done?.value).toBe(3)
  expect(call.messages.find((m) => m.kind === "host")).toEqual({
    kind: "host",
    module: "http",
    fn: "fetch",
    args: ["https://api.example.com/v1", {}],
  })
  const without = await play(request({ "index.ts": page }, { ...over, modules: {} }))
  expect(without.done?.err?.text).toContain('fetch needs "net"')
})
