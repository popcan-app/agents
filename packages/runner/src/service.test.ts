import { expect, test } from "bun:test"
import { analyze } from "./analyze"
import { type Answer, play, request } from "./testing"
import type { LintSpec, Request } from "./wire"

const HEAD = 'import { defineDatabase, defineService, http, s, schedule, tool } from "popcan/service"'
const LIBRARY = `${HEAD}

export default defineService({
  title: "Library",
  description: "Search the city library",
  hosts: ["library.example.com"],
  check: { tool: "search", input: { query: "a" } },
})

const db = defineDatabase({ migrations: ["create table loans (id text primary key)"], tables: { loans: { columns: { id: "text" } } } })

export const search = tool(
  { description: "Search by title", input: s.object({ query: s.string() }), output: s.array(s.string()), needs: ["net"] },
  async ({ query }) => (await fetch("https://library.example.com/" + query, { key: { slot: "library" } })).json(),
)

export const refresh = schedule({ every: "6h" }, () => { http.fetch("https://library.example.com/loans"); return "not kept" })
`
const MODULES = { modules: { http: ["fetch"], db: ["query", "exec", "migrate"] } }
const page: Answer = (m) => ({ value: m.kind === "host" ? { status: 200, body: '["Emma"]', headers: {} } : null })

const run = (src: string, over: Partial<Request>, answer = page) =>
  play(request({ "index.ts": src }, { ...MODULES, ...over }), answer)

test("a service is described by its default export and its tools", async () => {
  const { done } = await run(LIBRARY, { op: "describe" })
  expect(done?.err).toBeUndefined()
  expect(done?.meta).toEqual({
    name: "Library",
    description: "Search the city library",
    hosts: ["library.example.com"],
    service: { check: { tool: "search", input: { query: "a" } } },
  })
  const [refresh, search] = done?.functions ?? []
  expect(search).toMatchObject({ name: "search", why: "Search by title", needs: ["db", "net"], tool: true })
  expect(search?.params).toMatchObject({ type: "object" })
  expect(refresh).toMatchObject({ name: "refresh", needs: ["db", "net"], source: { every: "6h", minutes: 360 } })
  expect(refresh?.tool).toBeUndefined()
})

test("a tool fetches, and names a key without its value", async () => {
  const { done, messages } = await run(LIBRARY, { fn: "search", params: '{"query":"emma"}' })
  expect(done?.value).toEqual(["Emma"])
  expect(messages.find((m) => m.kind === "host")).toEqual({
    kind: "host",
    module: "http",
    fn: "fetch",
    args: ["https://library.example.com/emma", { key: { slot: "library" } }],
  })
})

test("what a schedule answers is not kept", async () => {
  expect((await run(LIBRARY, { fn: "refresh" })).done?.value).toBeNull()
})

test("the tests of a service call its tools", async () => {
  const files = {
    "index.ts": LIBRARY,
    "index.test.ts": `import { test, expect } from "popcan/test"
import { search } from "./index"
test("finds", async () => { expect(await search({ query: "emma" })).toEqual(["Emma"]) })`,
  }
  const { done } = await play(request(files, { ...MODULES, op: "test", entry: "index.test.ts" }), page)
  expect(done?.outcomes?.map((o) => [o.name, o.ok, o.error])).toEqual([["finds", true, undefined]])
})

test.each([
  ["no title", 'export default defineService({ description: "x" })', "title is a text"],
  [
    "an unknown option",
    'export default defineService({ title: "x", description: "x", port: 1 })',
    "does not take port",
  ],
  [
    "a check that is no object",
    'export default defineService({ title: "x", description: "x", check: "a" })',
    "check is",
  ],
  [
    "a meta beside it",
    'export const meta = {}; export default defineService({ title: "x", description: "x" })',
    "no meta",
  ],
  [
    "a tool without output",
    'export const a = tool({ description: "x", input: s.object({}) }, () => 1)',
    "input and output",
  ],
  ["a tool without words", "export const a = tool({ input: s.object({}), output: s.any() }, () => 1)", "description"],
  [
    "a tool without code",
    'export const a = tool({ description: "x", input: s.object({}), output: s.any() })',
    "a function",
  ],
  ["a schedule without a period", "export const a = schedule({}, () => 1)", "every"],
])("%s is refused", async (_, src, why) => {
  expect((await run(`${HEAD}\n${src}`, { op: "describe" })).done?.err?.text).toContain(why)
})

test("the lints read the code of tools and schedules", () => {
  const spec: LintSpec = {
    hosts: ["library.example.com"],
    hostArgs: { "http.fetch": 0 },
    packages: {},
    sources: [],
    sinks: [],
    actions: [],
    modules: { http: { fetch: { need: "net" } } },
    functions: [
      { name: "search", needs: ["db"], mutates: false },
      { name: "refresh", needs: ["db"], mutates: false },
    ],
  }
  const limits = { hostCalls: 1, valueBytes: 1 << 20, sourceBytes: 1 << 20, files: 5, logLines: 1 }
  const found = analyze({ "index.ts": LIBRARY }, spec, limits).map((p) => p.message)
  expect(found.some((m) => m.startsWith("search calls http.fetch, which needs"))).toBe(true)
  expect(found.some((m) => m.startsWith("refresh calls http.fetch, which needs"))).toBe(true)
})
