import { fn, specOf } from "./functions"
import { actionOf, frameOf, rendering, slugged, type States, statesOf, tapOf } from "./hooks"
import type { Database, FnSpec } from "./wire"

const NODE = Symbol("popcan.node")
const SIZES = ["s", "m", "l", "w"]
const VIEW_FILE = /^(db|settings|wallet|widgets)\.(ts|tsx)$|^widgets\/[^/]+\.(ts|tsx)$|^pages\/[^/]+\.(mdx|ts|tsx)$/
const MODULE_FILE = /^[^/]+\.(ts|tsx)$|^pages\/[^/]+\.(mdx|ts|tsx)$/
const TEST_FILE = /(^|\/|\.)test\.\w+$/
const DECLARES = /\bdefine(Widget|Wallet|Database|Page|Settings)\b|\b(source|action)\s*\(/
const MAX_DEPTH = 50
const SPAN = /^(\d{1,4})(m|h|d)$/
const MINUTES = { m: 1, h: 60, d: 1440 }
const TONES = ["accent", "mid", "soft", "ink", "pill"]
const MAX_SHAPES = 16
const MAX_PATH_CHARS = 4096
const MIN_WIDTH = 0.5
const MAX_WIDTH = 32
const PATH = /^\s*[Mm][MLHVCSQTAZmlhvcsqtaz0-9eE \t\n,.+-]*$/
const SHAPE_KEYS = ["d", "fill", "stroke", "width"]
const TAPS = ["onTap", "onResult"]

export type Bag = Record<string, unknown>
type Signals = { clock?: unknown; weather?: unknown }
type Render = (input: { db: unknown; size?: string; config: Bag } & Signals) => unknown
export type Node = { [NODE]: string; props: Bag; children: unknown }

export type View = NonNullable<FnSpec["view"]>

type DatabaseHost = {
  query: (file: string, sql: string, params?: unknown[]) => unknown
  exec: (file: string, sql: string, params?: unknown[]) => unknown
  batch: (file: string, stmts: unknown[]) => unknown
  migrate: (file: string, migrations: string[]) => unknown
  table: (file: string, name: string, spec: unknown) => unknown
}

export const isBag = (v: unknown): v is Bag => typeof v === "object" && v !== null && !Array.isArray(v)

/** Whether a file beside the entry declares views, a database or server work, so it is read although nothing imports it. */
export function declaresViews(name: string, src: string, module = false): boolean {
  const place = module ? MODULE_FILE.test(name) && !TEST_FILE.test(name) : VIEW_FILE.test(name)
  return place && (name.endsWith(".mdx") || DECLARES.test(src))
}

export class Databases {
  readonly all: Database[] = []
  readonly #host: () => DatabaseHost | undefined

  constructor(host: () => DatabaseHost | undefined) {
    this.#host = host
  }

  #handles = new Map<string, unknown>()

  /** The database a module's hooks and server work use when they name none. */
  primary(): unknown {
    return this.#handles.get("main") ?? (this.#handles.size === 1 ? [...this.#handles.values()][0] : undefined)
  }

  readonly define = (input: unknown): unknown => {
    const spec = Array.isArray(input) ? { migrations: input } : input
    if (!isBag(spec)) throw new TypeError("defineDatabase needs { migrations, tables }")
    const file = spec.file ?? "main"
    if (typeof file !== "string") throw new TypeError("defineDatabase: file must be a string")
    if (this.all.some((d) => d.file === file)) throw new TypeError(`defineDatabase: ${file} is defined twice`)
    const list = Array.isArray(spec.migrations) ? spec.migrations : []
    const migrations = list.map((m: unknown, i): string => {
      const text: unknown = Array.isArray(m) && m.every((s) => typeof s === "string") ? m.join(";\n") : m
      if (typeof text !== "string" || text.trim() === "")
        throw new TypeError(`defineDatabase: migration ${i + 1} must be SQL text or a list of it`)
      return text
    })
    if (migrations.length === 0) throw new TypeError("defineDatabase needs at least one migration")
    const specs = isBag(spec.tables) ? spec.tables : {}
    const tables: Database["tables"] = {}
    for (const [name, table] of Object.entries(specs)) {
      if (!isBag(table) || !isBag(table.columns)) throw new TypeError(`defineDatabase: table ${name} needs columns`)
      tables[name] = Object.fromEntries(Object.entries(table.columns).map(([c, t]) => [c, String(t)]))
    }
    this.all.push({ file, migrations, tables })
    const handle = this.#handle(file, migrations, specs)
    this.#handles.set(file, handle)
    return handle
  }

  #handle(file: string, migrations: string[], specs: Bag): unknown {
    let ready = false
    const host = (): DatabaseHost => {
      const h = this.#host()
      if (!h) throw new Error("the database is not available here")
      return h
    }
    const ensure = (): DatabaseHost => {
      const h = host()
      if (!ready) h.migrate(file, migrations)
      ready = true
      return h
    }
    const tables: Bag = {}
    for (const [name, spec] of Object.entries(specs)) {
      let made: unknown
      Object.defineProperty(tables, name, {
        enumerable: true,
        get: () => (made ??= host().table(file, name, { ...(spec as Bag), migrate: ensure })),
      })
    }
    return Object.freeze({
      file,
      tables: Object.freeze(tables),
      query: (sql: string, params?: unknown[]) => ensure().query(file, sql, params),
      exec: (sql: string, params?: unknown[]) => ensure().exec(file, sql, params),
      run: (sql: string, params?: unknown[]) => ensure().exec(file, sql, params),
      batch: (stmts: unknown[]) => ensure().batch(file, stmts),
    })
  }
}

/** A step such as 5m, 2h or 1d in minutes. The server says which steps it takes. */
function span(what: string, v: unknown): number {
  const [, n, unit] = SPAN.exec(String(v)) ?? []
  if (n === undefined || Number(n) === 0) throw new TypeError(`${what} is a number and m, h or d, such as "5m"`)
  return Number(n) * MINUTES[unit as keyof typeof MINUTES]
}

function signalsOf(spec: Bag): Bag {
  const on = spec.dependsOn ?? {}
  if (!isBag(on)) throw new TypeError('dependsOn is an object, such as { clock: "5m", weather: true }')
  const other = Object.keys(on).find((k) => k !== "clock" && k !== "weather")
  if (other !== undefined) throw new TypeError(`dependsOn takes clock and weather, not ${other}`)
  if (on.weather !== undefined && typeof on.weather !== "boolean")
    throw new TypeError("dependsOn.weather is true or false; the owner picks the place")
  return {
    ...(on.clock === undefined ? {} : { clock: span("dependsOn.clock", on.clock) }),
    ...(on.weather === true ? { weather: true } : {}),
    ...(spec.ttl === undefined ? {} : { ttl: span("ttl", spec.ttl) }),
  }
}

export const signals = (params: unknown): Signals => {
  const { clock, weather } = params as Signals
  return { ...(clock === undefined ? {} : { clock }), ...(weather === undefined ? {} : { weather }) }
}

export function viewOf(what: string, spec: unknown): { spec: Bag; render: Render } {
  if (!isBag(spec) || typeof spec.render !== "function") throw new TypeError(`${what} needs { render }`)
  if (spec.config !== undefined && !isBag(spec.config)) throw new TypeError(`${what}: config must be an object`)
  return { spec, render: spec.render as Render }
}

const needOf = { widget: "widgets", page: "widgets", wallet: "wallet" }

export function declared(spec: Bag, kind: View["kind"], sizes: string[]): Bag {
  const reads = Array.isArray(spec.reads) ? spec.reads.map(String) : []
  const id = typeof spec.id === "string" ? { id: spec.id } : {}
  return {
    why: typeof spec.why === "string" ? spec.why : "",
    needs: ["db", needOf[kind], ...reads.map((m) => `db:read:${m}`)],
    view: { kind, sizes, ...id, ...signalsOf(spec), ...(spec.config === undefined ? {} : { config: spec.config }) },
  }
}

export const configOf = (spec: Bag, given: unknown): Bag => ({
  ...(spec.config as Bag | undefined),
  ...(isBag(given) ? given : undefined),
})

export function views(db: () => unknown, primary: () => unknown): { defineWidget: unknown; defineWallet: unknown } {
  const defineWidget = (input: unknown): unknown => {
    const { spec, render } = viewOf("defineWidget", input)
    const sizes = Array.isArray(spec.sizes) ? spec.sizes.map(String) : []
    if (sizes.length === 0 || sizes.some((s) => !SIZES.includes(s)) || new Set(sizes).size !== sizes.length)
      throw new TypeError(`defineWidget needs sizes, some of ${SIZES.join(", ")}`)
    return fn(declared(spec, "widget", sizes), async (params) => {
      const config = configOf(spec, (params as Bag).config)
      const states: States = new Map()
      const frame = frameOf(params, spec.db ?? primary() ?? db(), config, states)
      const out: Bag[] = []
      for (const size of sizes) {
        const shown = await rendering(frame, () => render({ db: spec.db ?? db(), size, config, ...signals(params) }))
        const made = widgetOf(shown)
        const def = made.definition as Bag
        if (def.title === undefined && typeof spec.title === "string") def.title = spec.title
        out.push({ size, ...made })
      }
      return out.map((o) => Object.assign(o, statesOf(states)))
    })
  }
  const defineWallet = (input: unknown): unknown => {
    const { spec, render } = viewOf("defineWallet", input)
    return fn(declared(spec, "wallet", []), async (params) => {
      const config = configOf(spec, (params as Bag).config)
      const frame = frameOf(params, spec.db ?? primary() ?? db(), config)
      const items = await rendering(frame, () => render({ db: spec.db ?? db(), config, ...signals(params) }))
      if (!Array.isArray(items)) throw new TypeError("render of defineWallet must return a list of items")
      return items
    })
  }
  return { defineWidget, defineWallet }
}

function element(type: unknown, props: Bag): unknown {
  if (typeof type === "string")
    throw new TypeError(
      `<${type}> is HTML; a widget is made of <Widget>, <Face> and the blocks of popcan/widgets, a page of popcan/pages`,
    )
  if (typeof type !== "function") throw new TypeError("an element is neither a component nor a part of a widget")
  return (type as (p: Bag) => unknown)(props)
}

export const jsxRuntime = {
  Fragment: (props: Bag): unknown => props.children,
  jsx: (type: unknown, props: unknown): unknown => element(type, (props ?? {}) as Bag),
  jsxs: (type: unknown, props: unknown): unknown => element(type, (props ?? {}) as Bag),
  jsxDEV: (type: unknown, props: unknown): unknown => element(type, (props ?? {}) as Bag),
}

/** A function in the props becomes the ref of the action it is, and onTap or onResult becomes action. */
function propsOf(kind: string, props: Bag): Bag {
  if (kind === "Capture") return captureProps(props)
  if (!slugged()) return props
  const out: Bag = {}
  for (const [k, v] of Object.entries(props)) {
    if (TAPS.includes(k)) {
      if (v === undefined || v === null) continue
      if (props.action !== undefined || TAPS.some((t) => t !== k && props[t] !== undefined))
        throw new TypeError(`<${kind}> takes one of action, onTap and onResult`)
      out.action = tapOf(v, `<${kind} ${k}>`)
    } else if (typeof v === "function" && (k === "action" || specOf(v) !== undefined))
      out[k] = tapOf(v, `<${kind} ${k}>`)
    else out[k] = v
  }
  return out
}

function captureProps(props: Bag): Bag {
  const { onResult, action, ...rest } = props
  if (action !== undefined) throw new TypeError("<Capture> takes onResult, an action of this module, not action")
  return { ...rest, action: actionOf(onResult, "<Capture onResult>") }
}

export const part =
  (kind: string) =>
  ({ children, ...props }: Bag): Node => ({ [NODE]: kind, props: propsOf(kind, props), children })

const BLOCKS: Record<string, string> = {
  Scroll: "scroll",
  Prompt: "prompt",
  Check: "check",
  Counter: "counter",
  Choice: "choice",
  Reveal: "reveal",
  Timer: "timer",
  Steps: "steps",
  Heatmap: "heatmap",
  Split: "split",
}

const PARTS = ["Widget", "Face", "Picture", "Figure", "Draw", "Code", "Row", "Button", "Size"]
const PICTURES = new Set(["Picture", "Figure", "Draw"])

export const kindOf = (n: Node): string => n[NODE]

export const components: Bag = Object.fromEntries([...PARTS, ...Object.keys(BLOCKS)].map((name) => [name, part(name)]))

export const isPart = (v: unknown): v is Node => typeof v === "object" && v !== null && NODE in v

function flat(v: unknown, where: string, out: Node[] = [], depth = 0): Node[] {
  if (depth > MAX_DEPTH) throw new TypeError(`${where} is nested too deeply`)
  if (Array.isArray(v)) for (const x of v) flat(x, where, out, depth + 1)
  else if (isPart(v)) out.push(v)
  else if (v !== undefined && v !== null && typeof v !== "boolean")
    throw new TypeError(`${where} holds ${typeof v === "object" ? "an object" : JSON.stringify(v)}; words go in props`)
  return out
}

export function leaf(n: Node): Bag {
  flat(n.children, `<${n[NODE]}>`).forEach((c) => misplaced(c, n))
  return n.props
}

export function misplaced(child: Node, parent: Node): never {
  throw new TypeError(`<${child[NODE]}> does not go into <${parent[NODE]}>`)
}

function lists(n: Node, into: Bag, other: (c: Node) => void): void {
  for (const c of flat(n.children, `<${n[NODE]}>`)) {
    const key = c[NODE] === "Row" ? "rows" : c[NODE] === "Button" ? "buttons" : undefined
    if (key === undefined) other(c)
    else into[key] = [...((into[key] as unknown[] | undefined) ?? []), leaf(c)]
  }
}

function toneOf(v: unknown, what: string): string | undefined {
  if (v === undefined) return undefined
  if (typeof v !== "string" || !TONES.includes(v))
    throw new TypeError(`<Draw>: ${what} is one of ${TONES.join(", ")}; colours come from the palette`)
  return v
}

function shapeOf(p: unknown): Bag {
  if (!isBag(p) || typeof p.d !== "string" || !PATH.test(p.d))
    throw new TypeError("<Draw>: a shape is { d, fill?, stroke?, width? } with d in path commands on a 256 grid")
  const other = Object.keys(p).find((k) => !SHAPE_KEYS.includes(k))
  if (other !== undefined) throw new TypeError(`<Draw>: a shape takes ${SHAPE_KEYS.join(", ")}, not ${other}`)
  const fill = toneOf(p.fill, "fill")
  const stroke = toneOf(p.stroke, "stroke")
  if (p.width !== undefined && (typeof p.width !== "number" || !(p.width >= MIN_WIDTH && p.width <= MAX_WIDTH)))
    throw new TypeError(`<Draw>: width is ${MIN_WIDTH} to ${MAX_WIDTH} on the 256 grid`)
  return {
    d: p.d,
    ...(fill === undefined ? {} : { fill }),
    ...(stroke === undefined ? {} : { stroke }),
    ...(p.width === undefined ? {} : { width: p.width }),
  }
}

function drawOf(props: Bag): Bag {
  const { shapes, label, ...rest } = props
  const odd = Object.keys(rest)[0]
  if (odd !== undefined) throw new TypeError(`<Draw> takes shapes and label, not ${odd}`)
  if (label !== undefined && typeof label !== "string") throw new TypeError("<Draw>: label is text")
  if (!Array.isArray(shapes) || shapes.length === 0 || shapes.length > MAX_SHAPES)
    throw new TypeError(`<Draw> needs 1 to ${MAX_SHAPES} shapes`)
  const out = (shapes as unknown[]).map(shapeOf)
  if (out.reduce((n, p) => n + (p.d as string).length, 0) > MAX_PATH_CHARS)
    throw new TypeError(`<Draw>: at most ${MAX_PATH_CHARS} characters of path data`)
  return { kind: "draw", shapes: out, ...(label === undefined ? {} : { label }) }
}

function figureOf(props: Bag): Bag {
  const { kind, label, ...rest } = props
  if (typeof kind !== "string" || kind === "") throw new TypeError('<Figure> needs kind, such as "ring" or "curve"')
  if (typeof label !== "string" || label.trim() === "")
    throw new TypeError("<Figure> needs label, the words a screen reader says for it")
  return { kind: "figure", figure: kind, label, ...rest }
}

/** The picture of a face from <Picture>, <Figure kind="ring">, <Draw> or an object. */
export function pictureOf(v: unknown): unknown {
  if (isPart(v)) {
    if (!PICTURES.has(v[NODE])) throw new TypeError(`<${v[NODE]}> is not a picture`)
    const props = leaf(v)
    if (v[NODE] === "Draw") return drawOf(props)
    if (v[NODE] === "Figure") return figureOf(props)
    return props
  }
  if (isBag(v) && v.kind === undefined && typeof v.icon === "string") return { kind: "icon", ...v }
  return v
}

function faceOf(n: Node): Bag {
  const face: Bag = { ...n.props }
  if (slugged() && face.action !== undefined)
    throw new TypeError("<Face> has no tap of its own; put the tap on a <Button> or a <Row> inside it")
  if (face.picture !== undefined) face.picture = pictureOf(face.picture)
  lists(n, face, (c) => {
    if (PICTURES.has(c[NODE])) face.picture = pictureOf(c)
    else if (c[NODE] === "Code") face.code = leaf(c)
    else if (c[NODE] === "Size") {
      const { at, ...words } = c.props
      if (at !== "s" && at !== "m" && at !== "l") throw new TypeError('<Size> needs at="s", "m" or "l"')
      const size: Bag = { ...words }
      lists(c, size, (x) => misplaced(x, c))
      face[at] = size
    } else misplaced(c, n)
  })
  return face
}

/** The definition and the table of what a render returned: elements, or the definition itself. */
export function widgetOf(shown: unknown): { definition: unknown; table?: unknown } {
  const [root, ...more] = isPart(shown) || Array.isArray(shown) ? flat(shown, "the widget") : []
  let def: Bag
  if (root === undefined) {
    if (!isBag(shown)) throw new TypeError("render of defineWidget must return a <Widget> or a definition")
    def = { ...shown }
  } else if (root[NODE] === "Face" && more.length === 0) {
    def = { face: faceOf(root), blocks: [] }
  } else {
    if (root[NODE] !== "Widget" || more.length > 0) throw new TypeError("render must return one <Widget> or <Face>")
    def = { ...root.props }
    const blocks: unknown[] = []
    for (const c of flat(root.children, "<Widget>")) {
      const type = BLOCKS[c[NODE]]
      if (c[NODE] === "Face" && def.face === undefined) def.face = faceOf(c)
      else if (type !== undefined) blocks.push({ ...leaf(c), type })
      else misplaced(c, root)
    }
    def.blocks = blocks
  }
  const { table, ...definition } = def
  return table === undefined ? { definition } : { definition, table }
}

type Fitting = { check?: (definition: unknown) => unknown; problems?: (definition: unknown, size: string) => string[] }

export function widgetTester(fitting: () => Fitting | undefined) {
  return async (widget: unknown, options?: unknown): Promise<void> => {
    if (typeof widget !== "function") throw new TypeError("testWidget takes a widget made with defineWidget")
    const shown: unknown = await (widget as (p: unknown) => unknown)(isBag(options) ? options : {})
    const host = fitting()
    if (!Array.isArray(shown) || shown.some((v) => !isBag(v) || typeof v.size !== "string"))
      throw new TypeError("testWidget takes a widget made with defineWidget")
    if (!host?.check || !host.problems) throw new Error("testWidget works in tests only")
    const bad: string[] = []
    for (const v of shown as { size: string; definition: unknown }[]) {
      const view = host.check(v.definition)
      bad.push(...host.problems(view, v.size).map((p) => `size ${v.size}: ${p}`))
    }
    if (bad.length > 0) throw new Error(`the widget does not fit: ${[...new Set(bad)].slice(0, 10).join("; ")}`)
  }
}
