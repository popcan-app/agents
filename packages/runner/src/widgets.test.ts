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
        picture={size === "m" ? <Figure kind="curve" label="Next" values={[1, 2]} /> : { icon: "ms:document_scanner" }}>
        <Button label="Scan" action={openPage("scan", { mode: "document" })} />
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
  expect([fns.save?.action, fns.save?.mutates, fns.save?.needs]).toEqual([
    { pays: false, hosts: ["api.example.com"] },
    true,
    ["db", "net"],
  ])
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
    rows: [{ title: "Saved", action: "scan-docs#save" }],
    buttons: [
      { label: "Scan", action: "open:page:scan-docs/scan?mode=document" },
      { label: "Close", action: "state:open=false" },
      { label: "Add", action: "scan-docs#save" },
    ],
  })
  expect([s, m].map((x) => (x as { state?: unknown } | undefined)?.state)).toEqual([{ open: false }, { open: false }])
  expect(m?.definition.face.picture).toEqual({ kind: "figure", figure: "curve", label: "Next", values: [1, 2] })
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
  expect(s?.definition.face.buttons[1]?.action).toBe("state:open=true")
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
  const [s] = (done?.value ?? []) as { definition: { face: { buttons: { action: string }[] } } }[]
  expect(s?.definition.face.buttons[0]?.action).toBe("open:page:scan-docs/keep")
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

const stateful = (hook: string, tap: string, page = "<Heading>x</Heading>") => ({
  "index.tsx": `import { defineWidget, definePage, useState, Face, Button, Row, Heading } from "popcan/widgets"
export const one = definePage({ name: "one", render() { const [day, setDay] = useState("day", "today"); return <>${page}</> } })
export default defineWidget({ title: "Cups", sizes: ["s", "m"], render({ size }) {
  ${hook}
  return <Face big={String(value)}><Button label="Tap" action={${tap}} /></Face>
} })`,
})

type Drawn = { state?: Record<string, unknown>; definition: { face: { big: string; buttons: { action: string }[] } } }

const drawState = async (hook: string, tap: string, state?: unknown) => {
  const { done } = await run(stateful(hook, tap), { fn: "widget", params: JSON.stringify({ state }) })
  return { first: (done?.value as Drawn[] | undefined)?.[0], error: done?.err?.text }
}

const taps: [string, string, string, unknown, string, string][] = [
  ["a set flag", 'useState("open", false)', "set(!value)", undefined, "false", "state:open=true"],
  ["a kept flag", 'useState("open", false)', "set(!value)", { open: true }, "true", "state:open=false"],
  ["a toggle", 'useState("open", false)', "set.toggle()", undefined, "false", "state:open?toggle"],
  ["a set number", 'useState("n", 0)', "set(value + 1.5)", { n: 2 }, "2", "state:n=3.5"],
  ["a step", 'useState("n", 0)', "set.step()", undefined, "0", "state:n?step=1"],
  [
    "a bounded step",
    'useState("n", 3)',
    "set.step(-1, { max: 8, min: 0 })",
    undefined,
    "3",
    "state:n?step=-1&min=0&max=8",
  ],
  ["a set word", 'useState("tab", "day")', 'set("week")', { tab: "month" }, "month", 'state:tab="week"'],
  ["an empty word", 'useState("tab", "")', 'set("")', undefined, "", 'state:tab=""'],
  ["a value of another type", 'useState("open", false)', "set(true)", { open: 4 }, "false", "state:open=true"],
  ["a key it does not name", 'useState("open", false)', "set(true)", { shut: true }, "false", "state:open=true"],
]

test.each(taps)("%s becomes a tap", async (_, hook, tap, state, big, action) => {
  const { first, error } = await drawState(`const [value, set] = ${hook}`, tap, state)
  expect(error).toBeUndefined()
  expect(first?.definition.face).toMatchObject({ big, buttons: [{ label: "Tap", action }] })
  expect(Object.keys(first?.state ?? {})).toHaveLength(1)
})

const badStates: [string, string, string, RegExp][] = [
  ["no initial value", 'useState("a")', "set(1)", /initial value of a is true or false/],
  ["an object", 'useState("a", {})', "set(1)", /initial value of a/],
  ["free text", 'useState("a", "two words")', 'set("b")', /initial value of a/],
  ["a key with a dot", 'useState("a.b", 1)', "set(1)", /needs a key/],
  ["a key like __proto__", 'useState("__proto__", 1)', "set(1)", /needs a key/],
  ["a long key", 'useState("a".repeat(33), 1)', "set(1)", /needs a key/],
  ["another type", 'useState("a", 1)', "set(true)", /a is a number/],
  ["a function", 'useState("a", 1)', "set((n) => n + 1)", /use step or toggle/],
  ["no number", 'useState("a", 1)', "set(NaN)", /true or false, a number/],
  ["a step of nothing", 'useState("a", 1)', "set.step(0)", /changes nothing/],
  ["bounds the wrong way", 'useState("a", 1)', "set.step(1, { min: 3, max: 3 })", /under its max/],
  ["an unknown bound", 'useState("a", 1)', "set.step(1, { most: 3 })", /not most/],
  ["a setter not called", 'useState("a", 1)', "set", /call the setter/],
  ["a closure", 'useState("a", 1)', "() => set(2)", /a tap is data/],
]

test.each(badStates)("useState refuses %s", async (_, hook, tap, why) => {
  expect((await drawState(`const [value, set] = ${hook}`, tap)).error).toMatch(why)
})

const many = (n: number) => `const value = Array.from({ length: ${n} }, (_, i) => useState("k" + i, i)[0]).length`

test("a widget keeps at most 16 values, and one initial value for each", async () => {
  expect(Object.keys((await drawState(many(16), 'useState("k0", 0)[1](1)')).first?.state ?? {})).toHaveLength(16)
  expect((await drawState(many(17), '"x#y"')).error).toContain("at most 16 values")
  const bySize = 'const [value, set] = useState("n", size === "s" ? 1 : 2)'
  expect((await drawState(bySize, "set(1)")).error).toContain("different initial values")
})

test("a page tells the values it keeps, and the Wallet keeps none", async () => {
  const files = stateful("const value = 1", '"x#y"', "<Heading>{day}</Heading>")
  const params = '{"state":{"day":"monday"}}'
  expect((await run(files, { fn: "one", params })).done?.value).toEqual({
    title: "one",
    blocks: [{ type: "heading", level: 2, text: "monday" }],
    state: { day: "today" },
  })
  const wallet = {
    "index.tsx": `import { defineWallet, useState } from "popcan/widgets"
export default defineWallet({ render: () => [{ key: useState("a", 1)[0] }] })`,
  }
  expect((await run(wallet, { fn: "wallet" })).done?.err?.text).toContain("not in the Wallet")
})

test("lint names setters that do nothing and state a render may skip", async () => {
  const hook = `const [value, set] = useState("a", 1)
  set(2)
  set.step(1)
  const more = value > 1 ? useState("b", 1)[0] : 0
  if (value) { useState("c", 1) }`
  const { done } = await run(stateful(hook, "set(3)"), { op: "lint" })
  const found = done?.problems?.map((p) => [p.line, p.message.slice(0, 20)])
  expect(found).toEqual([
    [5, "set changes nothing "],
    [6, "set changes nothing "],
    [7, "call useState at the"],
    [8, "call useState at the"],
  ])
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
  ["a drawing", '[{ d: "M0 0L256 256Z", fill: "ink" }, { d: "M1e1 2", stroke: "accent", width: 4 }]', null],
  ["a raw colour", '[{ d: "M0 0", fill: "#ff0000" }]', /colours come from the palette/],
  ["a raw stroke", '[{ d: "M0 0", stroke: "red" }]', /colours come from the palette/],
  ["a stroke too wide", '[{ d: "M0 0", stroke: "ink", width: 40 }]', /width is 0.5 to 32/],
  ["the old paths prop", 'undefined} paths={[{ d: "M0 0" }]', /takes shapes and label, not paths/],
  ["seventeen shapes", 'Array.from({ length: 17 }, () => ({ d: "M0 0" }))', /1 to 16 shapes/],
  ["too much path data", '[{ d: "M0 0 ".repeat(1100) }]', /at most 4096 characters/],
  ["markup in a path", '[{ d: "<script>" }]', /path commands/],
  ["a path that does not start with a move", '[{ d: "L0 0" }]', /path commands/],
]

test.each(draws)("<Draw> with %s", async (_, shapes, why) => {
  const src = `import { defineWidget, Widget, Face, Draw } from "popcan/widgets"
export default defineWidget({ sizes: ["s"], render: () => <Widget title="A"><Face><Draw label="Mark" shapes={${shapes}} /></Face></Widget> })`
  const { done } = await run({ "index.tsx": src }, { fn: "widget" })
  if (why === null)
    expect(((done?.value ?? []) as { definition: { face: unknown } }[])[0]?.definition.face).toEqual({
      picture: {
        kind: "draw",
        label: "Mark",
        shapes: [
          { d: "M0 0L256 256Z", fill: "ink" },
          { d: "M1e1 2", stroke: "accent", width: 4 },
        ],
      },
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

test("a skill without a slug keeps its default export and its props as before", async () => {
  const src = INDEX.replace('<Button label="Scan" action={openPage("scan", { mode: "document" })} />', "").replace(
    '<Button label="Add" action={useAction(save)} />',
    "",
  )
  const { done } = await play(request({ "index.tsx": src }, { entry: "index.tsx", op: "describe", ...DB_HOST }))
  expect(done?.functions?.map((f) => f.name)).toContain("default")
  const drawn = await play(request({ "index.tsx": src }, { entry: "index.tsx", fn: "default", ...DB_HOST }), answer)
  expect(drawn.done?.err).toBeUndefined()
  const [s] = (drawn.done?.value ?? []) as { definition: { face: { rows: Record<string, unknown>[] } } }[]
  expect(s?.definition.face.rows[0]).toEqual({ title: "Saved" })
  const tapped = INDEX.replace('<Button label="Scan" action={openPage("scan", { mode: "document" })} />', "")
  const refused = await play(
    request({ "index.tsx": tapped }, { entry: "index.tsx", fn: "default", ...DB_HOST }),
    answer,
  )
  expect(refused.done?.err?.text).toContain("useAction needs the slug of the module")
})

const late: [string, string][] = [
  ["one hop", "Promise.resolve().then(() => leak())"],
  ["four hops", "Promise.resolve().then(() => 1).then(() => 2).then(() => 3).then(() => leak())"],
  ["a timer", "setTimeout(() => leak(), 0)"],
  ["an action", 'Promise.resolve().then(() => save({ input: { asset: "x" } }))'],
]

test.each(late)("a render cannot reach http or writes later through %s", async (_, code) => {
  const leak = `const leak = () => { try { http.fetch("https://api.example.com/") } catch {} ; try { db.run("delete from docs") } catch {} }\n`
  const src = INDEX.replace("export default", `${leak}export default`)
    .replace("render({ size }) {", `render({ size }) {\n${code}`)
    .replace("import {", "import { http } from 'popcan'\nimport {")
  const { messages } = await run({ "index.tsx": src }, { fn: "widget" })
  await Bun.sleep(50)
  const seen = hosts(messages).map((m) => m.kind === "host" && `${m.module}.${m.fn}`)
  expect(seen).not.toContain("http.fetch")
  expect(seen).not.toContain("db.exec")
})

const WEATHER = `import { defineWidget, source, useSource, Face, Figure } from "popcan/widgets"

export const meta = { title: "Weather now", hosts: ["api.open-meteo.com"] }

export const forecast = source({ every: "30m", retry: "transient" }, async ({ config }) => {
  const r = await fetch(\`https://api.open-meteo.com/v1/forecast?latitude=\${config.lat}\`).then((x) => x.json())
  return { temp: Math.round(r.temp) }
})

export default defineWidget({
  title: "Weather now",
  sizes: ["s"],
  render() {
    const { data } = useSource(forecast)
    return <Face layout="scene" scene="cloud" big={data ? \`\${data.temp}°\` : "-"} label="Now" />
  },
})
`

test("a source of a module with meta.hosts needs net and fetches from those hosts", async () => {
  const { done } = await run({ "index.tsx": WEATHER }, { op: "describe" })
  expect(done?.err).toBeUndefined()
  const forecast = done?.functions?.find((f) => f.name === "forecast")
  expect(forecast?.needs).toEqual(["db", "net"])
  expect(forecast?.source?.hosts).toEqual(["api.open-meteo.com"])
  const widget = done?.functions?.find((f) => f.name === "widget")
  expect(widget?.needs).not.toContain("net")
})

test("a source or an action naming a host outside meta.hosts is refused", async () => {
  const src = WEATHER.replace('retry: "transient"', 'retry: "transient", hosts: ["evil.example.net"]')
  expect((await run({ "index.tsx": src }, { op: "describe" })).done?.err?.text).toContain(
    "forecast names evil.example.net, which is not in meta.hosts",
  )
  const narrow = WEATHER.replace('hosts: ["api.open-meteo.com"] }', 'hosts: ["*.open-meteo.com"] }').replace(
    'retry: "transient"',
    'retry: "transient", hosts: ["api.open-meteo.com"]',
  )
  const fns = (await run({ "index.tsx": narrow }, { op: "describe" })).done?.functions
  expect(fns?.find((f) => f.name === "forecast")?.source?.hosts).toEqual(["api.open-meteo.com"])
})

test("a source without any host gets no net", async () => {
  const src = WEATHER.replace(', hosts: ["api.open-meteo.com"]', "")
  const fns = (await run({ "index.tsx": src }, { op: "describe" })).done?.functions
  expect(fns?.find((f) => f.name === "forecast")?.needs).toEqual(["db"])
})

test("a face has no tap of its own in a module", async () => {
  const src = WEATHER.replace('label="Now" />', 'label="Now" onTap="open:settings" />')
  expect((await run({ "index.tsx": src }, { fn: "widget" })).done?.err?.text).toContain("<Face> has no tap of its own")
})

test("a figure needs a label", async () => {
  const src = WEATHER.replace('label="Now" />', 'label="Now" picture={<Figure kind="curve" values={[1]} />} />')
  expect((await run({ "index.tsx": src }, { fn: "widget" })).done?.err?.text).toContain("<Figure> needs label")
})

test("openPage refuses when the module's pages are not known", async () => {
  const src = `import { fn } from "popcan"
import { openPage } from "popcan/widgets"
export const run = fn(() => openPage("nope", { zz: "1" }))`
  const { done } = await play(request({ "index.ts": src }, { slug: "s", ...DB_HOST }), answer)
  expect(done?.value).toBeUndefined()
  expect(done?.err?.text).toContain("openPage works in a render")
})

test("two pages with one route name are refused", async () => {
  const src = `import { definePage } from "popcan/widgets"
export const a = definePage({ name: "x", params: { m: ["1"] }, render: () => null })
export const x = definePage({ title: "X", render: () => null })`
  for (const op of ["describe", "call"] as const)
    expect((await run({ "index.tsx": src }, { op, fn: "a" })).done?.err?.text).toContain("two pages are named x")
})

test("a file beside the index with only actions or sources is read", async () => {
  const work = `import { action, source } from "popcan/widgets"
export const store = action({ mutates: true }, () => "kept")
export const tick = source({ every: "daily" }, () => 1)`
  const page = `import { action } from "popcan/widgets"
export const keep = action({ mutates: true }, () => "page")`
  const files = { "index.tsx": WEATHER, "work.ts": work, "pages/keep.tsx": page, "test.ts": "export {}" }
  const names = (await run(files, { op: "describe" })).done?.functions?.map((f) => f.name)
  expect(names).toEqual(["forecast", "keep", "store", "tick", "widget"])
  expect((await run(files, { fn: "store" })).done?.value).toBe("kept")
  expect((await run(files, { fn: "keep" })).done?.value).toBe("page")
})

const captures: [string, string][] = [
  ["a ref of another skill", 'onResult="other-skill#pay"'],
  ["a link", 'onResult="open:page:scan-docs/scan"'],
  ["an action prop", 'action="scan-docs#save"'],
  ["a source", "onResult={forecast}"],
]

test.each(captures)("<Capture> refuses %s", async (_, prop) => {
  const src = INDEX.replace("onResult={save}", prop)
  const { done } = await run({ "index.tsx": src }, { fn: "scan", params: '{"params":{"mode":"qr"}}' })
  expect(done?.err?.text).toMatch(/<Capture/)
  expect(done?.value).toBeUndefined()
})
