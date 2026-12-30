import { expect, test } from "bun:test"
import { play, request } from "./testing"
import type { Request } from "./wire"

const INDEX = 'import { fn } from "popcan"\nexport const meta = { name: "Shop" }\nexport const sync = fn(() => 1)\n'

const DB = `import { defineDatabase } from "popcan"
export const data = defineDatabase({
  migrations: ["CREATE TABLE orders(id TEXT PRIMARY KEY)", ["ALTER TABLE orders ADD COLUMN sum REAL", "DELETE FROM orders"]],
  tables: { orders: { columns: { id: "text", sum: "real" } } },
})
`

const WIDGET = `import { defineWidget } from "popcan"
import { Widget, Face, Picture, Row, Size, Check, Button } from "popcan/widgets"
import { data } from "../db"
const Lines = ({ rows }) => <>{rows.map((r) => <Row title={r} />)}</>
export const orders = defineWidget({
  db: data, sizes: ["s", "l"], config: { top: 2 }, reads: ["travel"],
  render: ({ db, size, config }) => (
    <Widget title="Orders" table={{ table: "orders" }}>
      <Face big={String(db.query("SELECT 1"))} note={size + config.top}>
        <Picture kind="icon" icon="tag" />
        {size === "l" && <Lines rows={["a", "b"]} />}
        <Button label="Sync" action="shop#sync" />
        <Size at="s" title="Short"><Row title="one" /></Size>
      </Face>
      <Check id="c" items={[]} />
    </Widget>
  ),
})
`

const files = { "index.ts": INDEX, "db.ts": DB, "widgets/orders.tsx": WIDGET }
const DB_HOST = { modules: { db: ["query", "exec", "batch", "migrate"] } }
const JS = { db: { table: "function (file, name, spec) { spec.migrate(); return { file, name } }" } }

const call = async (body: Record<string, string>, over: Partial<Request> = {}) =>
  await play(request(body, { ...DB_HOST, js: JS, ...over }), (m) => ({
    value: m.kind === "host" && m.fn === "query" ? 7 : null,
  }))

test("describe finds the views beside the entry and the databases", async () => {
  const { done } = await call(files, { op: "describe" })
  expect(done?.err).toBeUndefined()
  expect(done?.functions?.map((f) => [f.name, f.needs, f.view])).toEqual([
    ["orders", ["db", "widgets", "db:read:travel"], { kind: "widget", sizes: ["s", "l"], config: { top: 2 } }],
    ["sync", [], undefined],
  ])
  expect(done?.databases).toEqual([
    {
      file: "main",
      migrations: [
        "CREATE TABLE orders(id TEXT PRIMARY KEY)",
        "ALTER TABLE orders ADD COLUMN sum REAL;\nDELETE FROM orders",
      ],
      tables: { orders: { id: "text", sum: "real" } },
    },
  ])
})

test("a widget is rendered to a definition for every size", async () => {
  const { done, messages } = await call(files, { fn: "orders", params: '{"config":{"top":3}}' })
  expect(done?.err).toBeUndefined()
  const face = {
    big: "7",
    picture: { kind: "icon", icon: "tag" },
    buttons: [{ label: "Sync", action: "shop#sync" }],
    s: { title: "Short", rows: [{ title: "one" }] },
  }
  const blocks = [{ id: "c", items: [], type: "check" }]
  expect(done?.value).toEqual([
    { size: "s", definition: { title: "Orders", face: { ...face, note: "s3" }, blocks }, table: { table: "orders" } },
    {
      size: "l",
      definition: { title: "Orders", face: { ...face, note: "l3", rows: [{ title: "a" }, { title: "b" }] }, blocks },
      table: { table: "orders" },
    },
  ])
  expect(messages.filter((m) => m.kind === "host" && m.fn === "migrate")).toHaveLength(1)
})

test("a wallet view returns its items", async () => {
  const wallet = `import { defineWallet } from "popcan"
export default defineWallet({ render: ({ config }) => [{ key: "card", config }] })`
  const { done } = await call(
    { "index.ts": INDEX, "wallet.ts": wallet },
    { fn: "wallet", params: '{"config":{"a":1}}' },
  )
  expect(done?.value).toEqual([{ key: "card", config: { a: 1 } }])
})

test("a typed table migrates the database first", async () => {
  const body = `import { fn } from "popcan"
import { data } from "./db"
export const run = fn(() => [data.tables.orders, data.tables.orders, data.file])`
  const { done, messages } = await call({ "index.ts": body, "db.ts": DB })
  expect(done?.value).toEqual([{ file: "main", name: "orders" }, { file: "main", name: "orders" }, "main"])
  expect(messages.filter((m) => m.kind === "host").map((m) => m.kind === "host" && m.fn)).toEqual(["migrate"])
})

const refused: [string, string, RegExp][] = [
  ["html", '<div style="color:red" />', /<div> is HTML/],
  ["text in a part", '<Widget title="A">words</Widget>', /words go in props/],
  ["a part out of place", '<Widget title="A"><Row title="x" /></Widget>', /<Row> does not go into <Widget>/],
  ["two widgets", '<><Widget title="A" /><Widget title="B" /></>', /one <Widget>/],
  ["nothing", "null", /must return a <Widget>/],
]

test.each(refused)("a render with %s is refused", async (_, jsx, why) => {
  const src = `import { defineWidget } from "popcan"
import { Widget, Row } from "popcan/widgets"
export const bad = defineWidget({ sizes: ["s"], render: () => ${jsx} })`
  const { done } = await call({ "index.ts": INDEX, "widgets.tsx": src }, { fn: "bad" })
  expect(done?.err?.text).toMatch(why)
})

test("files that declare nothing are left alone and a name is used once", async () => {
  const quiet = { "index.ts": INDEX, "wallet.ts": "import { nothing } from './gone'" }
  expect((await call(quiet, { op: "describe" })).done?.functions?.map((f) => f.name)).toEqual(["sync"])
  const twice = {
    "index.ts": INDEX,
    "widgets.tsx": WIDGET.replace("orders = ", "sync = ").replace("../db", "./db"),
    "db.ts": DB,
  }
  expect((await call(twice, { op: "describe" })).done?.err?.text).toContain("two exports are named sync")
})

test("React is not there", async () => {
  const src = 'import React from "react"\nimport { defineWidget } from "popcan"\nexport const a = defineWidget({})'
  expect((await call({ "index.ts": INDEX, "widgets.tsx": src }, { op: "describe" })).done?.err?.text).toContain(
    '"react"',
  )
})

const bad: [string, string][] = [
  ["no sizes", "defineWidget({ render: () => null })"],
  ["an unknown size", 'defineWidget({ sizes: ["xl"], render: () => null })'],
  ["no migration", "defineDatabase({ migrations: [] })"],
  ["an empty migration", 'defineDatabase({ migrations: [" "] })'],
  ["two of one file", 'defineDatabase({ migrations: ["a"] }); defineDatabase({ migrations: ["a"] })'],
]

test.each(bad)("%s is refused when the skill is read", async (_, code) => {
  const src = `import { defineWidget, defineDatabase } from "popcan"\n${code}`
  expect((await call({ "index.ts": INDEX, "db.ts": src }, { op: "describe" })).done?.err?.kinds).toEqual(["script"])
})

test("testWidget checks and measures every size", async () => {
  const src = `import { test, testWidget } from "popcan/test"
import { orders } from "./widgets/orders"
test("fits", async () => { await testWidget(orders) })
test("cut", async () => { await testWidget(orders, { config: { top: 99 } }) })`
  const js = {
    ...JS,
    fit: { problems: "function (def, size) { return def.face.note === 'l99' ? ['cut \"Orders\" in 5'] : [] }" },
  }
  const over: Partial<Request> = { op: "test", entry: "a.test.ts", js, modules: { ...DB_HOST.modules, fit: ["check"] } }
  const { done } = await play(request({ ...files, "a.test.ts": src }, over), (m) => ({
    value: m.kind === "host" && m.module === "fit" ? m.args[0] : null,
  }))
  expect(done?.outcomes?.map((o) => [o.ok, o.error])).toEqual([
    [true, undefined],
    [false, expect.stringContaining('size l: cut "Orders" in 5')],
  ])
})

test("describe finds the settings although nothing imports them, and a run reads them", async () => {
  const settings = `import { defineSettings } from "popcan"
export const settings = defineSettings({ days: { label: "Days", default: 3 } })`
  const read =
    'import { settings } from "./settings"\nimport { fn } from "popcan"\nexport const n = fn(() => settings.get("days"))'
  expect((await call({ "index.ts": INDEX, "settings.ts": settings }, { op: "describe" })).done?.settings).toEqual([
    { name: "days", label: "Days", kind: "number", default: 3 },
  ])
  const over: Partial<Request> = { op: "call", fn: "n", modules: { settings: ["get"] }, js: {} }
  const { done } = await play(request({ "index.ts": read, "settings.ts": settings }, over), () => ({ value: 8 }))
  expect(done?.value).toBe(8)
})
