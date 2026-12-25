import { afterAll, beforeAll, expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { play, request } from "@popcan/runner/testing"
import { buildPage } from "./bundle"
import { type Halves, split } from "./split"
import { Client, localSupervisor } from "./testing/client"
import { booking, pageRequest, react } from "./testing/page"

const dirs: string[] = []
const fresh = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "page-test-"))
  dirs.push(dir)
  return dir
}

let client: Client

beforeAll(() => {
  client = new Client(localSupervisor())
})

afterAll(async () => {
  expect(await client.close()).toBe(0)
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
})

const HEAD = `import { Component, useState } from "react"
import { ai, bookings, defineDatabase, kv, mail, notify, s, server, sms } from "popcan/public"
export const meta = { title: "Page" }
`

const page = (top: string, body = "return <p>{String(ask)}</p>"): string => `${HEAD}${top}
export default function Page() {
  ${body}
}
`

const make = (source: string): Promise<Halves> => buildPage(pageRequest(source), fresh())

async function refusal(source: string): Promise<string> {
  try {
    await make(source)
    return "built"
  } catch (e) {
    return (e as Error).message
  }
}

const ASK = "export const ask = server({ input: s.object({}), output: s.any() }, () => use())"

const PLACES: Record<string, string> = {
  "the body of a server function": `export const ask = server({}, () => "MARK")`,
  "the description of a server function": `export const ask = server({ why: "MARK", input: s.object({ MARK: s.string({ description: "MARK" }) }), needs: ["MARK"] }, () => 1)`,
  "a value it closes over": `const key = "MARK"\nconst use = () => key\n${ASK}`,
  "a chain of values": `const MARK1 = "MARK"\nconst two = [MARK1, \`MARK \${MARK1}\`]\nconst use = () => two.join("")\n${ASK}`,
  "a function it calls": `async function use() { const MARK = /MARK/g; return MARK.test("MARK") }\n${ASK}`,
  "a class it makes": `class Use { static MARK = "MARK"; #MARK = 1; MARK() { return this.#MARK } }\nconst use = () => new Use().MARK()\n${ASK}`,
  "an object spread into another": `const base = { MARK: "MARK" }\nconst all = { ...base, more: "MARK" }\nconst use = () => ({ ...all })\n${ASK}`,
  "the options of bookings": `const use = bookings({ zone: "MARK" }).free\n${ASK}`,
  "a question to a model": `const use = () => ai.text({ system: "MARK", prompt: "MARK" })\n${ASK}`,
  "a small value": `const use = () => kv.set("MARK", { MARK: kv.get("MARK") })\n${ASK}`,
  "a mail": `const MARK = "MARK"\nconst use = () => mail.send({ to: MARK, subject: "MARK", text: "MARK" })\n${ASK}`,
  "an SMS": `const use = () => sms.send({ to: "MARK", text: "MARK" })\n${ASK}`,
  "a notice": `const use = () => notify.send("MARK", \`MARK \${1}\`)\n${ASK}`,
  "a request with a key in it": `const use = () => fetch("https://MARK.example", { headers: { MARK: "MARK" } })\n${ASK}`,
  "a database": `export const MARKdb = defineDatabase("MARK", { migrations: ["create table MARK (id)"] })\nconst use = () => MARKdb\n${ASK}`,
  "a server function the page does not call": `${ASK}\nconst use = () => 1\nexport const MARK = server({ why: "MARK" }, () => "MARK")`,
  "a server function that is not exported": `const MARK = server({ why: "MARK" }, () => "MARK")\nconst use = () => MARK({})\n${ASK}`,
  "an import under another name": `import { server as MARKserver } from "popcan/public"\nexport const ask = MARKserver({ why: "MARK" }, () => "MARK")`,
  comments: `/* MARK */\n/*! MARK */\n// @license MARK\n/** @preserve MARK */\nconst use = () => 1 // MARK\n${ASK}`,
  types: `type MARK = "MARK"\ninterface MARKs { MARK: MARK }\nconst use = (): MARK | undefined => undefined\n${ASK}`,
  "names beside each other in one const": `const shown = "shown", MARK = "MARK", use = () => MARK\n${ASK}`,
  "taken apart at the top": `const { MARK, other } = { MARK: "MARK", other: ["MARK"] }\nconst use = () => [MARK, other]\n${ASK}`,
  "what nothing uses": `const MARK = "MARK"\nfunction MARKs() { return "MARK" }\nconst use = () => 1\n${ASK}`,
}

const BODIES: Record<string, string> = {
  "calls it": "return <p onClick={() => ask({})}>shown</p>",
  "has the same names of its own": `const [key, base, all, two, use, Use, other] = useState([]); const f = ({ key, use }, ...all) => { var two = key; { let base = two; for (const all of [base]) { try { use(all) } catch (base) { return base } } } return all }; return <p title={key}>{f(ask, base, all, two, use, Use, other)}</p>`,
  "names it without a use": `const o: { key?: string; use: typeof use } = { key: "k", use: ask, all: 1, base: 2, two() { return 3 } } as never; key: for (;;) { break key } return <all key="key" base="two" use={o.use}>{o.key}key use all {o.all}</all>`,
  "has comments": "/*! MARK */ // MARK\n  /** @license MARK */ return <p>{/* MARK */}{ask /* MARK */ && 1}</p>",
}

const leaks = Object.entries(PLACES).flatMap(([place, top]) =>
  Object.entries(BODIES).map(([body, code]): [string, string, string] => [place, body, page(top, code)]),
)

test.each(leaks)("nothing of %s reaches a page that %s", async (_place, _body, source) => {
  const halves = await make(source)
  expect(halves.browser).toContain("ask")
  expect(halves.browser).not.toContain("MARK")
  expect(split(source).browser).not.toContain("MARK")
  expect(halves.browser).not.toMatch(/popcan\/public|page-test-|\.tsx/)
})

test("the marks are in the server half, so the tests above look for something that is there", () => {
  const none = new Set(["comments", "a server function that is not exported", "what nothing uses", "types"])
  for (const [place, top] of Object.entries(PLACES)) {
    if (!none.has(place)) expect([place, split(page(top)).server.includes("MARK")]).toEqual([place, true])
  }
})

const closed = "stays on the server; the page may only call server functions"
const some = "but visitors would get all of"

test.each([
  [
    "a value of popcan/public",
    page(`const cal = bookings({})\nexport const ask = server({}, () => cal.free())`, "return <p>{cal.free()}</p>"),
    `7:14: cal ${closed}`,
  ],
  [
    "the same through a helper",
    page(
      `const cal = bookings({})\nconst times = () => cal.free()\nexport const ask = server({}, times)`,
      "return <p>{times()}</p>",
    ),
    `times ${closed}`,
  ],
  [
    "a closure in the component",
    page(
      `const cal = bookings({})\nexport const ask = server({}, () => 1)`,
      "return <p onClick={() => { const f = () => ({ cal }); f() }}>x</p>",
    ),
    `cal ${closed}`,
  ],
  [
    "a spread of it",
    page(`const cal = bookings({})\nexport const ask = server({}, () => 1)`, "return <p {...cal}>x</p>"),
    `cal ${closed}`,
  ],
  [
    "a tag of it",
    page(`const cal = bookings({})\nexport const ask = server({}, () => 1)`, "return <cal.free />"),
    `cal ${closed}`,
  ],
  [
    "a default of a parameter",
    page(
      `const cal = bookings({})\nexport const ask = server({}, () => 1)`,
      "const f = (x = cal) => { const cal = 1; return [x, cal] }; return <p>{f()}</p>",
    ),
    `cal ${closed}`,
  ],
  ["a database", page(`export const db = defineDatabase("x", {})`, "return <p>{db.query()}</p>"), `db ${closed}`],
  ...["ai", "kv", "mail", "notify", "sms"].map((part): [string, string, string] => [
    `${part} in the component`,
    page("", `return <p onClick={() => ${part}.send()}>x</p>`),
    `${part} ${closed}`,
  ]),
  ["server inside the component", page("", "const f = server({}, () => 1); return <p>{f}</p>"), `server ${closed}`],
  ["schemas in the component", page("", "return <p>{s.string()}</p>"), `s ${closed}`],
  [
    "a member of a shared object",
    page(
      `const all = { title: "x", key: "MARK" }\nexport const ask = server({}, () => all.key)`,
      "return <p>{all.title}</p>",
    ),
    some,
  ],
  [
    "a member taken apart",
    page(
      `const all = { title: "x", key: "MARK" }\nexport const ask = server({}, () => all.key)`,
      "const { title } = all; return <p>{title}</p>",
    ),
    some,
  ],
  [
    "a member of a spread object",
    page(
      `const key = { key: "MARK" }\nconst all = { title: "x", ...key }\nexport const ask = server({}, () => all)`,
      "return <p>{all.title}</p>",
    ),
    some,
  ],
  [
    "a member deeper in",
    page(
      `const all = { a: { title: "x", key: "MARK" } } as const\nexport const ask = server({}, () => all)`,
      "return <p>{all?.a!.title}</p>",
    ),
    some,
  ],
  [
    "a member beside a method",
    page(`const all = Object.freeze({ title: "x", key: "MARK" })`, "return <p>{all.title}{all.toString()}</p>"),
    some,
  ],
  [
    "an element of a list",
    page(`const all = ["x", "MARK"]\nexport const ask = server({}, () => all[1])`, "return <p>{all[0]}</p>"),
    some,
  ],
  [
    "a member taken apart in a parameter",
    page(
      `const all = { title: "x", key: "MARK" }\nconst show = ({ title } = all) => title\nexport const ask = server({}, () => all)`,
      "return <p>{show()}</p>",
    ),
    some,
  ],
  [
    "the length of a list",
    page(`const all = ["MARK"]\nexport const ask = server({}, () => all)`, "return <p>{all.length}</p>"),
    some,
  ],
  [
    "a member under another name",
    page(
      `const all = { title: "x", key: "MARK" }\nconst texts = all\nexport const ask = server({}, () => all)`,
      "return <p>{texts.title}</p>",
    ),
    some,
  ],
  [
    "a member of an object inside another",
    page(
      `const all = { title: "x", key: "MARK" }\nconst texts = { all }\nexport const ask = server({}, () => all)`,
      "return <p>{texts.all.title}</p>",
    ),
    some,
  ],
  [
    "a member of a class",
    page(`class All { static title = "x"; static key = "MARK" }`, "return <p>{All.title}</p>"),
    "from a class",
  ],
  [
    "a name taken apart at the top",
    page(`const { title, key } = { title: "x", key: "MARK" }`, "return <p>{title}</p>"),
    "a const of its own",
  ],
  ["a re-export", page(`export { ask } from "./other"`), "where it is declared"],
  ["a re-export of everything", page(`export * from "popcan/public"`), "only what it declares itself"],
  ["an export by list", page(`const ask = server({}, () => 1)\nexport { ask }`), "where it is declared"],
  ["another export", page(`export const key = "MARK"`), "a page exports"],
  ["another file", page(`import { key } from "./key"`), "a page may import"],
  ["a module of Node", page(`import { env } from "node:process"`), "a page may import"],
  ["all of popcan/public", page(`import * as all from "popcan/public"`), "by their names"],
  ["a macro", page(`import { cache } from "react" with { type: "macro" }`), "no attributes"],
  ["a package without a version", page(`import a from "a-pack"`), "the packages in meta.packages, not"],
  ["a package of React", page("").replace('"Page"', '"Page", packages: { react: "1.0.0" }'), "comes with every page"],
  ["versions that are no texts", page("").replace('"Page"', '"Page", packages: { a: 1 }'), "exact version"],
  ["packages that are a list", page("").replace('"Page"', '"Page", packages: ["a"]'), "exact version"],
  ["an import for its effect", page(`import "react"`), "names what it needs"],
  ["an import while it runs", page("", `return <p>{import("popcan/public")}</p>`), "one file"],
  ["require", page("", `return <p>{require("popcan/public")}</p>`), "no require"],
  ["import.meta", page("", "return <p>{import.meta.path}</p>"), "import.meta"],
  ["code at the top", page(`Object.assign(globalThis, { a: 1 })`), "may stand at the top"],
  ["let at the top", page("let count = 0"), "use const"],
  [
    "React in a server function",
    page(`export const ask = server({}, () => useState(1))`),
    "server functions do not have",
  ],
  ["elements in a server function", page(`export const ask = server({}, () => <p />)`), "draws nothing"],
  [
    "the component in a server function",
    page(`export const ask = server({}, () => Page)`),
    "does not use the component",
  ],
  ["meta that is computed", page("").replace('"Page"', "String(1)"), "plain values only"],
  [
    "bookings that are computed",
    page(`const zone = "x"\nconst cal = bookings({ zone })\nexport const ask = server({}, () => cal)`),
    "plain values only",
  ],
  ["no component", HEAD, "default export"],
  ["no meta", "export default () => null", "exports const meta"],
  ["a name of ours", page("const __popcan_call = 1"), "a name Popcan uses"],
  ["a name too long", page(`const ${"a".repeat(101)} = 1`), "longer than 100"],
  ["a broken file", page("const = 1"), "4:7: "],
])("refused: %s", async (_name, source, why) => {
  const text = await refusal(source)
  expect(text).toStartWith("page: ")
  expect(text).toContain(why)
})

test("a value both halves use is named, since visitors can read it", () => {
  const top = `const LIMIT = 5\nconst texts = { a: "a", b: "b" }\nconst hidden = "MARK"\nexport const ask = server({}, () => [LIMIT, hidden, texts])`
  const halves = split(page(top, "return <p>{LIMIT}{texts[ask]}</p>"))
  expect(halves.shared).toEqual(["LIMIT", "texts"])
  expect(halves.browser).not.toContain("MARK")
})

const line = (text: string, what: string): number => text.split("\n").findIndex((l) => l.includes(what))

test("what the page gets out of a value it cannot be seen in is named as shared", () => {
  const made = "const all = Math.random() > 1 ? { title: 1 } : { title: 2, key: 3 }"
  const top = `${made}\nexport const ask = server({}, () => all.key)`
  expect(split(page(top, "return <p>{all.title}</p>")).shared).toEqual(["all"])
})

test("each half keeps the lines of the file", () => {
  const { browser, server } = split(booking)
  for (const what of ["useEffect(() =>", "<h1>Book 30 minutes"]) expect(line(browser, what)).toBe(line(booking, what))
  for (const what of ['zone: "Europe', "calls.book(input)"]) expect(line(server, what)).toBe(line(booking, what))
})

test("comments go and what only looks like one stays", () => {
  const { browser } = split(
    page("", 'const u = `https://a.example/*x*/`; return <a href="https://b.example">// c /* d */ {/* gone */}</a>'),
  )
  for (const kept of ["https://a.example/*x*/", "https://b.example", "// c /* d */"]) expect(browser).toContain(kept)
  expect(browser).not.toContain("gone")
})

test("a class of the page and its helpers come along", async () => {
  const { browser } = await make(
    page(
      `const word = "caught"\nclass Guard extends Component { render() { return word } }\nconst ask = 1`,
      "return <Guard />",
    ),
  )
  expect(browser).toContain("caught")
})

const chain = Array.from({ length: 15_000 }, (_, i) => `const a${i} = () => a${i + 1}`).join("\n")

test.each([
  ["comments", page("", `return [${"0/**/,".repeat(80_000)}]`)],
  ["values that lead to each other", page(`${chain}\nconst a15000 = server`, "return 1")],
])(
  "a page of many %s is split in time",
  (_name, source) => {
    const started = performance.now()
    split(source)
    expect(performance.now() - started).toBeLessThan(5_000)
  },
  60_000,
)

test("names that stand for each other end", () => {
  expect(split(page("const a = b, b = a", "return <p>{a.x}</p>")).shared).toEqual([])
})

test("too deep and too large are refusals", async () => {
  expect(await refusal(page("", `return ${"[".repeat(50_000)}${"]".repeat(50_000)}`))).toContain("nested too deeply")
  expect(await refusal(`${page("")}//${"x".repeat(512 << 10)}`)).toContain("larger than 512 KiB")
})

test("the booking page: only its component and the names it calls reach the visitor", async () => {
  const got = await client.bundle(pageRequest(booking, react()))
  const halves = got.done?.value as Halves
  expect(got.done?.err).toBeUndefined()
  expect(halves.meta.title).toBe("Book a call")
  expect(halves.functions).toEqual(["freeTimes", "book"])
  expect((halves.bookings.calls as { perDay: number }).perDay).toBe(4)
  expect(halves.shared).toEqual([])
  for (const there of ["Book 30 minutes", "freeTimes"]) expect(halves.browser).toContain(there)
  for (const gone of ["Europe/Berlin", "calendar", "noticeHours", "requested", "popcan/public", "30 minutes, Tuesday"])
    expect(halves.browser).not.toContain(gone)
  expect(halves.server).not.toMatch(/react|useState|<form/)
  const again = await buildPage(pageRequest(booking, react()), fresh())
  expect(again.browser).toBe(halves.browser)
})

test("React's development and server files may stay behind", async () => {
  const all = react()
  const few = Object.fromEntries(Object.entries(all).filter(([p]) => !/\.development\.|server|profiling/.test(p)))
  expect(Object.keys(few).length).toBeLessThan(Object.keys(all).length / 2)
  const [whole, trimmed] = [
    await buildPage(pageRequest(booking, all), fresh()),
    await buildPage(pageRequest(booking, few), fresh()),
  ]
  expect(trimmed.browser).toBe(whole.browser)
})

test("the browser half calls the server half by name", async () => {
  const halves = await make(booking)
  const dir = fresh()
  writeFileSync(join(dir, "page.js"), halves.browser)
  const run = `const calls = []
globalThis.document = { getElementById: () => ({}) }
globalThis.fetch = async (url, o) => { calls.push([url, o.method, o.body]); return { ok: true, json: async () => [1] } }
await import("./page.js")
console.log(JSON.stringify({ calls, drawn: globalThis.drawn.type }))`
  writeFileSync(join(dir, "run.js"), run)
  const out = Bun.spawnSync([process.execPath, "run.js"], { cwd: dir })
  expect(JSON.parse(out.stdout.toString())).toEqual({ calls: [["call/freeTimes", "POST", "{}"]], drawn: "form" })
})

test("the server half runs as a skill does, with the calendar of the host", async () => {
  const files = { "index.ts": split(booking).server }
  const told = await play(request(files, { op: "describe" }))
  expect(told.done?.err).toBeUndefined()
  expect(told.done?.functions?.map((f) => [f.name, f.needs, f.mutates])).toEqual([
    ["book", ["calendar.book"], true],
    ["freeTimes", ["calendar.free"], false],
  ])
  const modules = { calendar: ["free", "book"] }
  const input = { start: 1_800_000_000, name: "Ada" }
  const call = await play(request(files, { fn: "book", params: JSON.stringify(input), modules }), () => ({
    value: { status: "requested" },
  }))
  expect(call.done?.value).toEqual({ status: "requested" })
  expect(call.messages[0]).toMatchObject({ kind: "host", module: "calendar", fn: "book" })
  expect((call.messages[0] as { args: unknown[] }).args[1]).toEqual(input)
  const without = await play(request(files, { fn: "freeTimes" }))
  expect(without.done?.err?.kinds).toEqual(["capability"])
})

test("a failed call rejects with one of the five words", async () => {
  const dir = fresh()
  const caller = page(
    "export const ask = server({}, () => 1)",
    "useEffect(() => { globalThis.ask = ask }); return null",
  ).replace("Component, useState", "useEffect")
  const { browser } = await make(caller)
  writeFileSync(join(dir, "page.js"), browser)
  const run = `const answers = [
  ...["input", "often", "day", "later", "failed", "SECRET"].map((error) => [500, JSON.stringify({ error })]),
  [404, "404 page not found"], [502, "<html>"], [200, "<html>"], [200, "null"],
]
globalThis.document = { getElementById: () => ({}) }
await import("./page.js")
const said = []
for (const [status, body] of [...answers, undefined].map((a) => a ?? [])) {
  globalThis.fetch = async () => {
    if (status === undefined) throw new TypeError("offline")
    return new Response(body, { status })
  }
  said.push(await globalThis.ask().catch((e) => [e.name, e.code, String(e).includes("SECRET")].join()))
}
console.log(JSON.stringify(said))`
  writeFileSync(join(dir, "run.js"), run)
  const out = Bun.spawnSync([process.execPath, "run.js"], { cwd: dir })
  expect(JSON.parse(out.stdout.toString())).toEqual([
    ...["input", "often", "day", "later", "failed", "failed", "failed", "later", "failed"].map(
      (code) => `CallError,${code},false`,
    ),
    null,
    "CallError,later,false",
  ])
})
