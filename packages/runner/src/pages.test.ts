import { expect, test } from "bun:test"
import { toTsx } from "./mdx"
import { escaped } from "./pages"
import { play, request } from "./testing"
import type { Request } from "./wire"

const INDEX = 'import { fn } from "popcan"\nexport const meta = { name: "Shop" }\nexport const sync = fn(() => 1)\n'

const DB = `import { defineDatabase } from "popcan"
export const data = defineDatabase({ migrations: ["CREATE TABLE orders(id TEXT)"] })
`

const PAGE = `import { definePage } from "popcan"
import { data as shop } from "../db"

export const page = definePage({
  title: "Orders",
  icon: "receipt",
  db: shop,
  reads: ["travel"],

  config: { top: 2 },
  dependsOn: { clock: "5m", weather: true },
  ttl: "2h",
  load: ({ db, config }) => ({ total: db.query("SELECT 1"), name: "*Bread* [x](https://a.example)", top: config.top }),
})

# All orders

You spent **{data.total}** on {data.name}, {config.top === 2 ? "two" : "more"}.
It's {clock ? clock.time : "late"}.

{/* not shown { */}

<Table id="all" table="orders" rowKey="id" columns={["id", { name: "sum", kind: "number" }]} select />

<Tabs>
  <Tab label="Items">
    <Grid id="g" select>
      {[1, 2].map((n) => <Item id={"p" + n} title={"Item " + n}><Button label="Add" action="shop#add" params={{ n }} /></Item>)}
    </Grid>
  </Tab>
  <Tab label="Chart">
    - one
    - two

    <Chart kind="bar" label="Sums" values={[1, 2]} />
    <Stats label="All"><Stat value="3" caption="orders" /></Stats>
  </Tab>
</Tabs>

<Button action="shop#sync" from="all">Get them</Button>
<Ask label="Ask the agent" from="g" text="Which is cheaper?" />
<Image src="asset:x" alt="A shop" />
<Widget title="Now"><Face big="1"><Button label="Go" action="shop#sync" /></Face></Widget>

\`\`\`
{raw} <div>
\`\`\`
`

const files = { "index.ts": INDEX, "db.ts": DB, "pages/all-orders.mdx": PAGE }

const call = async (body: Record<string, string>, over: Partial<Request> = {}) =>
  await play(request(body, { modules: { db: ["query", "migrate"] }, ...over }), (m) => ({
    value: m.kind === "host" && m.fn === "query" ? 7 : null,
  }))

const item = (n: number) => ({
  id: `p${n}`,
  title: `Item ${n}`,
  button: { label: "Add", action: "shop#add", params: { n } },
})

test("describe finds pages with what they depend on", async () => {
  const { done } = await call(files, { op: "describe" })
  expect(done?.err).toBeUndefined()
  expect(done?.functions?.find((f) => f.view)).toMatchObject({
    name: "page_all_orders",
    needs: ["db", "widgets", "db:read:travel"],
    view: { kind: "page", sizes: [], clock: 5, weather: true, ttl: 120, config: { top: 2 } },
  })
})

test("a page file becomes a tree of blocks", async () => {
  const { done } = await call(files, { fn: "page_all_orders", params: '{"clock":{"time":"09:30"}}' })
  expect(done?.err).toBeUndefined()
  const bare = { hideHeader: true }
  expect(done?.value).toEqual({
    title: "Orders",
    icon: "receipt",
    blocks: [
      {
        type: "text",
        text: "# All orders\n\nYou spent **7** on \\*Bread\\* \\[x\\](https://a.example), two.\nIt's 09:30.",
      },
      {
        type: "table",
        id: "all",
        select: true,
        table: { table: "orders", key: "id", columns: ["id", { name: "sum", kind: "number" }] },
      },
      {
        type: "tabs",
        tabs: [
          { label: "Items", blocks: [{ type: "grid", id: "g", select: true, items: [item(1), item(2)] }] },
          {
            label: "Chart",
            blocks: [
              { type: "text", text: "- one\n- two" },
              {
                type: "widget",
                widget: {
                  title: "Sums",
                  ...bare,
                  blocks: [{ type: "chart", kind: "bar", label: "Sums", values: [1, 2] }],
                },
              },
              {
                type: "widget",
                widget: {
                  title: "All",
                  ...bare,
                  blocks: [{ type: "row", blocks: [{ type: "stat", value: "3", caption: "orders" }] }],
                },
              },
            ],
          },
        ],
      },
      { type: "button", label: "Get them", action: "shop#sync", from: "all" },
      { type: "ask", label: "Ask the agent", from: "g", text: "Which is cheaper?" },
      { type: "image", src: "asset:x", alt: "A shop" },
      {
        type: "widget",
        widget: { title: "Now", face: { big: "1", buttons: [{ label: "Go", action: "shop#sync" }] }, blocks: [] },
      },
      { type: "text", text: "```\n{raw} <div>\n```" },
    ],
  })
})

test("a page may be a .tsx file with render", async () => {
  const src = `import { definePage } from "popcan"
import { Heading, Text, Button } from "popcan/pages"
const Line = ({ n }) => <Text>Line {n} *as it is*</Text>
export const about = definePage({ title: "About", load: () => 3, render: ({ data }) => <><Heading level={3}>It's here</Heading><Line n={data} /></> })`
  const { done } = await call({ "index.ts": INDEX, "pages/about.tsx": src }, { fn: "about" })
  expect(done?.err).toBeUndefined()
  expect(done?.value).toEqual({
    title: "About",
    blocks: [
      { type: "heading", level: 3, text: "It's here" },
      { type: "text", text: "Line  3  \\*as it is\\*" },
    ],
  })
})

test("a widget gets the clock and the weather, and nothing when it did not ask", async () => {
  const src = `import { defineWidget } from "popcan"
export const w = defineWidget({ sizes: ["s"], render: (input) => ({ title: Object.keys(input).join() }) })`
  const body = { "index.ts": INDEX, "widgets.tsx": src }
  const title = async (params: string) => (await call(body, { fn: "w", params })).done?.value
  expect(await title("{}")).toEqual([{ size: "s", definition: { title: "db,size,config" } }])
  expect(await title('{"clock":{},"weather":null}')).toEqual([
    { size: "s", definition: { title: "db,size,config,clock,weather" } },
  ])
})

const start = 'import { definePage } from "popcan"\n\nexport const page = definePage({ title: "A" })\n\n'

const refused: [string, string, RegExp, number][] = [
  ["html", `${start}<div>x</div>`, /HTML is not drawn/, 5],
  ["a script", `${start}a\n<script>1</script>`, /HTML is not drawn/, 6],
  ["an open expression", `${start}a\n\n{data.`, /Unexpected/, 7],
  ["an open tag", `${start}<Table`, /not closed/, 5],
  ["a tag that is not closed", `${start}<Tabs>\n`, /./, 6],
  [
    "broken code at the top",
    'import { definePage } from "popcan"\n\nexport const page = definePage({ title: \n\ntext',
    /./,
    4,
  ],
  ["no page", "# Hello", /a page starts with/, 1],
  ["front matter", "---\ntitle: A\n---\n", /front matter/, 1],
  ["a page that is too large", `${start}${"a".repeat(140_000)}`, /128 KiB/, 1],
]

test.each(refused)("a page with %s is refused where it stands", async (_, src, why, line) => {
  const { done } = await call({ "index.ts": INDEX, "pages/a.mdx": src }, { op: "describe" })
  expect(done?.err?.kinds).toEqual(["compile"])
  const [p] = done?.err?.compile?.problems ?? []
  expect(p?.file).toBe("pages/a.mdx")
  expect(p?.message).toMatch(why)
  expect(p?.line).toBe(line)
  const linted = await call({ "index.ts": INDEX, "pages/a.mdx": src }, { op: "lint" })
  expect(linted.done?.problems?.[0]?.file).toBe("pages/a.mdx")
})

const broken: [string, string, RegExp][] = [
  ["an object as text", "{data}", /not an object/],
  ["a part out of place", "<Item id='a' title='b' />", /<Item> does not go into the page/],
  ["words in a grid", "<Grid>hello</Grid>", /<Text> does not go into <Grid>/],
  ["two buttons of an item", "<Grid><Item id='a'><Button/><Button/></Item></Grid>", /one <Button>/],
]

test.each(broken)("%s fails when it is drawn", async (_, body, why) => {
  const src = start.replace('"A"', '"A", load: () => ({ a: 1 })') + body
  const { done } = await call({ "index.ts": INDEX, "pages/a.mdx": src }, { fn: "page_a" })
  expect(done?.err?.text).toMatch(why)
})

test("a page is checked by the server in a test", async () => {
  const src = `import { test, expect, testPage } from "popcan/test"
import orders from "./pages/all-orders.mdx"
test("draws", async () => { expect((await testPage(orders)).title).toBe("Orders") })`
  const over: Partial<Request> = {
    op: "test",
    entry: "a.test.ts",
    modules: { db: ["query", "migrate"], fit: ["page"] },
  }
  const { done } = await play(request({ ...files, "a.test.ts": src }, over), (m) => ({
    value: m.kind === "host" && m.module === "fit" ? m.args[0] : null,
  }))
  expect(done?.outcomes?.map((o) => [o.ok, o.error])).toEqual([[true, undefined]])
})

test("the code of a page is looked at like any code", async () => {
  const src = `${start}${"\n".repeat(3)}{eval("1")}`
  const spec = {
    functions: [],
    modules: {},
    hosts: [],
    hostArgs: {},
    packages: {},
    sources: [],
    sinks: [],
    actions: [],
  }
  const { done } = await call({ "index.ts": INDEX, "pages/a.mdx": src }, { op: "analyze", spec })
  expect(done?.problems?.map((p) => [p.file, p.line])).toEqual([["pages/a.mdx", 8]])
})

const spans = ["5", "0x5m", "", "99999m"]

test.each(spans)("a step of %s is refused", async (clock) => {
  const src = `import { defineWidget } from "popcan"
defineWidget({ sizes: ["s"], dependsOn: { clock: ${JSON.stringify(clock)} }, render: () => null })`
  expect((await call({ "index.ts": INDEX, "widgets.tsx": src }, { op: "describe" })).done?.err?.text).toContain("5m")
})

test("any text ends as a page or a problem", () => {
  const pieces = [
    "<A>",
    "</A>",
    "{",
    "}",
    "`",
    "```\n",
    "\n",
    "\\",
    "'",
    "<",
    ">",
    "{/*",
    "*/}",
    "text",
    "<Table x={",
    '"',
  ]
  let seed = 7
  const next = (n: number): number => (seed = (seed * 48271) % 2147483647) % n
  for (let round = 0; round < 400; round++) {
    const body = Array.from({ length: 12 }, () => pieces[next(pieces.length)]).join("")
    try {
      const out = toTsx(start + body, () => [])
      expect(out.split("\n").length).toBeGreaterThanOrEqual((start + body).split("\n").length)
    } catch (e) {
      expect((e as { problems?: unknown[] }).problems?.length).toBe(1)
    }
  }
})

test("values never become Markdown", () => {
  expect(escaped("- a\n1. *b* [c](d)")).toBe("\\- a 1. \\*b\\* \\[c\\](d)")
  expect(escaped("1. a")).toBe("1\\. a")
  expect(escaped(-5)).toBe("-5")
  expect(escaped("<b>|`#")).toBe("\\<b\\>\\|\\`\\#")
})

test.each(['"0m"', '"0d"'])("a step of nothing is refused, not left out: %s", async (clock) => {
  const src = `import { defineWidget } from "popcan"
export const now = defineWidget({ sizes: ["s"], dependsOn: { clock: ${clock} }, render: () => null })`
  expect((await call({ "index.ts": INDEX, "widgets.tsx": src }, { op: "describe" })).done?.err?.text).toContain("5m")
})

test.each(['"Vienna"', "1", "{}"])("weather is declared, not asked for of a place: %s", async (weather) => {
  const src = `import { defineWidget } from "popcan"
export const now = defineWidget({ sizes: ["s"], dependsOn: { weather: ${weather} }, render: () => null })`
  const text = (await call({ "index.ts": INDEX, "widgets.tsx": src }, { op: "describe" })).done?.err?.text
  expect(text).toContain("weather is true or false")
})

const page = (body: string) => `export const page = definePage({ title: "A" })\n\n${body}\n`

test("comments without an end to them are read at once", () => {
  const at = performance.now()
  toTsx(page(`{${"/**/".repeat(27)}1}`), () => [])
  expect(performance.now() - at).toBeLessThan(200)
  toTsx(page(`{${"/* a * b **/ ".repeat(500)}}`), () => [])
  expect(performance.now() - at).toBeLessThan(1000)
})
