import { expect, test } from "bun:test"
import { type Answer, play, request } from "./testing"
import type { Message, Request } from "./wire"

const INDEX = `import { defineDatabase, defineWidget, definePage, source, action, useSource, useRows, useState, useAction, openPage, Face, Figure, Draw, Row, Button, Heading, Capture } from "popcan/widgets"

export const meta = { title: "Documents", hosts: ["api.example.com"] }

export const db = defineDatabase([\`create table docs (id integer primary key, asset text not null, code text)\`])

export const forecast = source({ every: "30m", hosts: ["api.example.com"] }, async ({ config }) => {
  const r = await fetch(\`https://api.example.com/v1?lat=\${config.lat}\`, { headers: { accept: "application/json" } })
  const body = await r.json()
  return { temp: body.temp, status: r.status, url: r.url }
})

export const save = action({ mutates: true }, async ({ db }, { asset, code }) => {
  db.run("insert into docs (asset, code) values (?, ?)", [asset, code ?? null])
  return asset
})

export const scan = definePage({
  name: "scan",
  params: { mode: ["document", "qr"] },
  render({ params }) {
    return (
      <>
        <Heading>{params.mode === "qr" ? "Scan a code" : "Scan a document"}</Heading>
        <Capture mode={params.mode ?? "document"} onResult={save} />
      </>
    )
  },
})

export default defineWidget({
  title: "Documents",
  sizes: ["s", "m"],
  render({ size }) {
    const { data, stale } = useSource(forecast)
    const [{ n }] = useRows(db, "select count(*) n from docs")
    const [open, setOpen] = useState("open", false)
    return (
      <Face layout="scene" big={data ? \`\${data.temp}°\` : String(n)} note={stale ? "earlier" : undefined}
        picture={size === "m" ? <Figure kind="curve" values={[1, 2]} /> : { icon: "ms:document_scanner" }}
        onTap={openPage("scan", { mode: "document" })}>
        <Row title="Saved" action={save} />
        <Button label={open ? "Close" : "Open"} action={setOpen(!open)} />
        <Button label="Add" action={useAction(save)} />
      </Face>
    )
  },
})
`

const DB_HOST = { modules: { db: ["query", "exec", "batch", "migrate"], http: ["fetch"] } }
const MODULE: Partial<Request> = { layout: "module", slug: "scan-docs", ...DB_HOST }

const answer: Answer = (m) => {
  if (m.kind !== "host") return { value: null }
  if (m.module === "http") {
    const body = JSON.stringify({ temp: 4 })
    return { value: { status: 200, url: "https://api.example.com/v1?lat=1", headers: {}, body, encoding: "text" } }
  }
  if (m.fn === "query") return { value: { columns: ["n"], rows: [[3]], truncated: false } }
  return { value: null }
}

const run = async (files: Record<string, string>, over: Partial<Request> = {}) =>
  await play(request(files, { entry: "index.tsx", ...MODULE, ...over }), answer)

const hosts = (messages: Message[]) => messages.filter((m) => m.kind === "host")

test("describe reports the widget, its page, sources and actions of a module", async () => {
  const { done } = await run({ "index.tsx": INDEX }, { op: "describe" })
  expect(done?.err).toBeUndefined()
  const fns = Object.fromEntries((done?.functions ?? []).map((f) => [f.name, f]))
  expect(Object.keys(fns)).toEqual(["forecast", "save", "scan", "widget"])
  expect(fns.forecast?.source).toEqual({
    every: "30m",
    minutes: 30,
    retry: "transient",
    hosts: ["api.example.com"],
  })
  expect(fns.forecast?.needs).toEqual(["db", "net"])
  expect(fns.forecast?.mutates).toBe(false)
  expect([fns.save?.action, fns.save?.mutates, fns.save?.needs]).toEqual([{ pays: false, hosts: [] }, true, ["db"]])
  expect(fns.scan?.view).toEqual({ kind: "page", sizes: [], name: "scan", params: { mode: ["document", "qr"] } })
  expect(fns.widget?.view).toEqual({ kind: "widget", sizes: ["s", "m"] })
  expect(done?.databases?.[0]?.migrations).toHaveLength(1)
})

test("a widget reads its sources, rows and state, and its taps become refs and links", async () => {
  const sources = { forecast: { data: { temp: 7 }, updatedAt: 1, stale: true } }
  const params = JSON.stringify({ sources, state: { open: true } })
  const { done, messages } = await run({ "index.tsx": INDEX }, { fn: "widget", params })
  expect(done?.err).toBeUndefined()
  const [s, m] = (done?.value ?? []) as { size: string; definition: { face: Record<string, unknown> } }[]
  expect(s?.definition.face).toEqual({
    layout: "scene",
    big: "7°",
    note: "earlier",
    picture: { kind: "icon", icon: "ms:document_scanner" },
    action: "open:page:scan-docs/scan?mode=document",
    rows: [{ title: "Saved", action: "scan-docs#save" }],
    buttons: [
      { label: "Close", action: "state:open=false" },
      { label: "Add", action: "scan-docs#save" },
    ],
  })
  expect(m?.definition.face.picture).toEqual({ kind: "figure", figure: "curve", values: [1, 2] })
  expect(hosts(messages).map((x) => x.kind === "host" && `${x.module}.${x.fn}`)).toEqual([
    "db.migrate",
    "db.query",
    "db.query",
  ])
})

test("a widget without source data still draws", async () => {
  const { done } = await run({ "index.tsx": INDEX }, { fn: "widget" })
  const [s] = (done?.value ?? []) as { definition: { face: { big: string; buttons: { action: string }[] } } }[]
  expect(s?.definition.face.big).toBe("3")
  expect(s?.definition.face.buttons[0]?.action).toBe("state:open=true")
})

test("a source fetches through the host and answers its data", async () => {
  const { done, messages } = await run({ "index.tsx": INDEX }, { fn: "forecast", params: '{"config":{"lat":1}}' })
  expect(done?.err).toBeUndefined()
  expect(done?.value).toEqual({ temp: 4, status: 200, url: "https://api.example.com/v1?lat=1" })
  const [call] = hosts(messages)
  expect(call?.kind === "host" && [call.module, call.fn, call.args]).toEqual([
    "http",
    "fetch",
    ["https://api.example.com/v1?lat=1", { headers: { accept: "application/json" } }],
  ])
})

test("an action gets its input and writes", async () => {
  const params = JSON.stringify({ input: { asset: "asset:ab", code: "X1" } })
  const { done, messages } = await run({ "index.tsx": INDEX }, { fn: "save", params })
  expect(done?.value).toBe("asset:ab")
  const exec = hosts(messages).find((x) => x.kind === "host" && x.fn === "exec")
  expect(exec?.kind === "host" && exec.args).toEqual([
    "main",
    "insert into docs (asset, code) values (?, ?)",
    ["asset:ab", "X1"],
  ])
})

test("a page takes the params it declares and one capture", async () => {
  const { done } = await run({ "index.tsx": INDEX }, { fn: "scan", params: '{"params":{"mode":"qr"}}' })
  expect(done?.value).toEqual({
    title: "scan",
    blocks: [
      { type: "heading", level: 2, text: "Scan a code" },
      { type: "capture", mode: "qr", action: "scan-docs#save" },
    ],
  })
  const odd = await run({ "index.tsx": INDEX }, { fn: "scan", params: '{"params":{"mode":"x"}}' })
  expect(odd.done?.err?.text).toContain("takes mode as one of document, qr")
  const extra = await run({ "index.tsx": INDEX }, { fn: "scan", params: '{"params":{"where":"x"}}' })
  expect(extra.done?.err?.text).toContain("has no param where")
  const twice = INDEX.replace("</>", '<Capture mode="photo" onResult={save} /></>')
  expect((await run({ "index.tsx": twice }, { fn: "scan" })).done?.err?.text).toContain("at most one <Capture>")
})

test("pages in pages/ are found and their actions are callable", async () => {
  const page = `import { definePage, action, Capture } from "popcan/widgets"
export const store = action({ mutates: true }, () => "kept")
export default definePage({ title: "Keep", render: () => <Capture mode="photo" onResult={store} /> })`
  const main = INDEX.replace('openPage("scan", { mode: "document" })', 'openPage("keep")')
  const files = { "index.tsx": main, "pages/keep.tsx": page }
  const { done } = await run(files, { fn: "widget" })
  const [s] = (done?.value ?? []) as { definition: { face: { action: string } } }[]
  expect(s?.definition.face.action).toBe("open:page:scan-docs/keep")
  expect((await run(files, { fn: "store" })).done?.value).toBe("kept")
  const described = await run(files, { op: "describe" })
  expect(described.done?.functions?.map((f) => f.name)).toEqual(["forecast", "keep", "save", "scan", "store", "widget"])
})

const refusedLinks: [string, string, RegExp][] = [
  ["an undeclared page", 'openPage("nope")', /no page named nope/],
  ["an undeclared param", 'openPage("scan", { where: "x" })', /has no param where/],
  ["a value out of the list", 'openPage("scan", { mode: "photo" })', /takes mode as one of/],
  ["a web address", 'openPage("https://example.com")', /needs the name of a page/],
  ["a long value", 'openPage("scan", { mode: "a".repeat(65) })', /1 to 64 letters/],
  ["a source as a tap", "forecast", /takes an action or a function/],
]

test.each(refusedLinks)("a tap to %s is refused", async (_, tap, why) => {
  const files = { "index.tsx": INDEX.replace('openPage("scan", { mode: "document" })', tap) }
  expect((await run(files, { fn: "widget" })).done?.err?.text).toMatch(why)
})

const impure: [string, string, string][] = [
  ["fetch", 'await fetch("https://api.example.com/")', "fetch works in a source or an action"],
  ["a write", 'db.run("delete from docs")', "a render only reads; db.exec"],
  ["http", 'http.fetch("https://api.example.com/")', "a render only reads; http.fetch"],
]

test.each(impure)("a render cannot reach %s", async (_, code, why) => {
  const src = INDEX.replace("render({ size }) {", `async render({ size }) {\n${code}`).replace(
    "import {",
    "import { http } from 'popcan'\nimport {",
  )
  const { done, messages } = await run({ "index.tsx": src }, { fn: "widget" })
  expect(done?.err?.text).toContain(why)
  expect(hosts(messages).some((m) => m.kind === "host" && (m.module === "http" || m.fn === "exec"))).toBe(false)
})

test("a plain function of a skill still has no fetch", async () => {
  const files = { "index.ts": 'import { fn } from "popcan"\nexport const run = fn(() => fetch("https://a.example/"))' }
  const { done } = await play(request(files, DB_HOST), answer)
  expect(done?.err?.text).toContain("fetch works in a source or an action")
})

test("hooks outside a render are refused", async () => {
  const src = INDEX.replace("export default", 'useState("a")\nexport default')
  expect((await run({ "index.tsx": src }, { op: "describe" })).done?.err?.text).toContain(
    "useState works only inside render",
  )
})

const badSpecs: [string, string, RegExp][] = [
  ["a period not in the list", 'source({ every: "5m" }, () => 1)', /every, one of 10m, 15m/],
  ["around with hourly", 'source({ every: "hourly", around: "07:00" }, () => 1)', /around goes with daily/],
  ["a wrong time", 'source({ every: "daily", around: "25:00" }, () => 1)', /a time such as/],
  ["around and window", 'source({ every: "daily", around: "07:00", window: "service" }, () => 1)', /not both/],
  ["a host with a path", 'source({ every: "daily", hosts: ["a.example/x"] }, () => 1)', /not a host name/],
  ["an action without mutates", "action({}, () => 1)", /needs mutates/],
  ["an unknown option", 'action({ mutates: false, every: "daily" }, () => 1)', /does not take every/],
  [
    "a page param without values",
    'definePage({ name: "a", params: { mode: [] }, render: () => null })',
    /"text" or a list/,
  ],
]

test.each(badSpecs)("%s is refused when the module is read", async (_, code, why) => {
  const src = `import { source, action, definePage } from "popcan/widgets"\nexport const x = ${code}`
  expect((await run({ "index.tsx": src }, { op: "describe" })).done?.err?.text).toMatch(why)
})

test("source data over 256 KiB is refused", async () => {
  const src = `import { source } from "popcan/widgets"
export const big = source({ every: "daily" }, () => "x".repeat(300 << 10))`
  expect((await run({ "index.tsx": src }, { fn: "big" })).done?.err?.kinds).toEqual(["tooLarge"])
})

const draws: [string, string, RegExp | null][] = [
  ["a drawing", '[{ d: "M0 0L256 256Z", tone: "ink" }]', null],
  ["a raw colour", '[{ d: "M0 0", tone: "#ff0000" }]', /colours come from the palette/],
  ["seventeen paths", 'Array.from({ length: 17 }, () => ({ d: "M0 0" }))', /1 to 16 paths/],
  ["too much path data", '[{ d: "M0 0 ".repeat(1100) }]', /at most 4096 bytes/],
  ["markup in a path", '[{ d: "<script>" }]', /path commands/],
]

test.each(draws)("<Draw> with %s", async (_, paths, why) => {
  const src = `import { defineWidget, Widget, Face, Draw } from "popcan/widgets"
export default defineWidget({ sizes: ["s"], render: () => <Widget title="A"><Face><Draw paths={${paths}} /></Face></Widget> })`
  const { done } = await run({ "index.tsx": src }, { fn: "widget" })
  if (why === null)
    expect(((done?.value ?? []) as { definition: { face: unknown } }[])[0]?.definition.face).toEqual({
      picture: { kind: "draw", paths: [{ d: "M0 0L256 256Z", tone: "ink" }] },
    })
  else expect(done?.err?.text).toMatch(why)
})

test("a module's tests see its exports by name", async () => {
  const spec = `import { test, expect } from "popcan/test"
import widget from "./index"
test("draws the forecast", async () => {
  const [s] = await widget({ sources: { forecast: { data: { temp: 2 } } } })
  expect(s.definition.face.big).toBe("2°")
})`
  const { done } = await run({ "index.tsx": INDEX, "test.ts": spec }, { op: "test", entry: "test.ts" })
  expect(done?.outcomes?.map((o) => [o.ok, o.error])).toEqual([[true, undefined]])
})

test("a skill without a layout keeps its default export and needs no slug", async () => {
  const src = INDEX.replace('onTap={openPage("scan", { mode: "document" })}', "")
  const { done } = await play(request({ "index.tsx": src }, { entry: "index.tsx", op: "describe", ...DB_HOST }))
  expect(done?.functions?.map((f) => f.name)).toContain("default")
  const drawn = await play(request({ "index.tsx": src }, { entry: "index.tsx", fn: "default", ...DB_HOST }), answer)
  const [s] = (drawn.done?.value ?? []) as { definition: { face: { rows: { action: string }[] } } }[]
  expect(s?.definition.face.rows[0]?.action).toBe("#save")
})
