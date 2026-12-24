import { fn } from "./functions"
import {
  type Bag,
  configOf,
  declared,
  isBag,
  isPart,
  kindOf,
  leaf,
  misplaced,
  type Node,
  part,
  signals,
  viewOf,
  widgetOf,
} from "./views"
import { PAGE_PARTS } from "./mdx"
import { frameOf, pageParams, paramsOf, rendering, type States, statesOf } from "./hooks"

const PAGE = Symbol("popcan.page")
const LITERAL = Symbol("popcan.literal")
const MAX_DEPTH = 50
const MODES = ["document", "qr", "photo"]
const NAME = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,63}$/

type Body = (input: Bag) => unknown
type Literal = { [LITERAL]: string }

const isLiteral = (v: unknown): v is Literal => typeof v === "object" && v !== null && LITERAL in v

/** Text from the data, so that nothing in it is read as Markdown. */
export function escaped(v: string | number | bigint): string {
  return String(v)
    .replaceAll(/\s+/g, " ")
    .replaceAll(/[\\`*_[\]<>~|#]/g, "\\$&")
    .replace(/^(\s*)([-+]|\d+(?=[.)]))(\s|[.)])/, (_, gap: string, mark: string, next: string) =>
      /\d/.test(mark) ? `${gap}${mark}\\${next}` : `${gap}\\${mark}${next}`,
    )
}

const plain = (v: unknown): v is string | number | bigint => ["string", "number", "bigint"].includes(typeof v)

function dedent(text: string): string {
  const rows = text.split("\n")
  const gaps = rows.slice(1).flatMap((r) => (r.trim() === "" ? [] : [/^[ \t]*/.exec(r)?.[0].length ?? 0]))
  const gap = gaps.length === 0 ? 0 : Math.min(...gaps)
  return [(rows[0] ?? "").trimStart(), ...rows.slice(1).map((r) => r.slice(gap))].join("\n").trim()
}

/** A run of Markdown with values between its words; parts among the values end one text and start another. */
function md(...parts: unknown[]): unknown[] {
  const out: unknown[] = []
  let text = ""
  const flush = (): void => {
    const body = dedent(text)
    if (body !== "") out.push(make("Text", { md: body }))
    text = ""
  }
  const add = (v: unknown, depth: number): void => {
    if (depth > MAX_DEPTH) throw new TypeError("the page is nested too deeply")
    if (isLiteral(v)) text += v[LITERAL]
    else if (plain(v)) text += escaped(v)
    else if (Array.isArray(v)) for (const x of v) add(x, depth + 1)
    else if (isPart(v)) {
      flush()
      out.push(v)
    } else if (v !== undefined && v !== null && typeof v !== "boolean")
      throw new TypeError("a page shows text, numbers and parts, not an object; name the field you want")
  }
  for (const p of parts) add(p, 0)
  flush()
  return out
}

const make = (kind: string, props: Bag): unknown => part(kind)(props)

export const pageComponents: Bag = Object.fromEntries(PAGE_PARTS.map((name) => [name, part(name)]))

/** Children as parts; plain words become text. */
function inside(v: unknown, where: string, out: Node[] = [], depth = 0): Node[] {
  if (depth > MAX_DEPTH) throw new TypeError(`${where} is nested too deeply`)
  if (Array.isArray(v)) for (const x of v) inside(x, where, out, depth + 1)
  else if (isPart(v)) out.push(v)
  else if (plain(v)) {
    if (String(v).trim() !== "") out.push(make("Text", { md: escaped(v) }) as Node)
  } else if (v !== undefined && v !== null && typeof v !== "boolean")
    throw new TypeError(`${where} holds an object; name the field you want to show`)
  return out
}

const words = (n: Node): string =>
  inside(n.children, `<${kindOf(n)}>`)
    .map((c) => (kindOf(c) === "Text" ? textOf(c) : misplaced(c, n)))
    .join(" ")

function textOf(n: Node): string {
  if (typeof n.props.md === "string") return n.props.md
  return words(n)
}

const unescaped = (s: string): string => s.replaceAll(/\\([!-/:-@[-`{-~])/g, "$1")

function only(n: Node, kind: string): Node[] {
  return inside(n.children, `<${kindOf(n)}>`).map((c) => (kindOf(c) === kind ? c : misplaced(c, n)))
}

function buttonOf(n: Node): Bag {
  return { label: unescaped(words(n)) || undefined, ...n.props }
}

/** Plain widget blocks without a card around them. */
const bare = (title: unknown, blocks: unknown[]): Bag => ({
  type: "widget",
  widget: { title: typeof title === "string" && title !== "" ? title.slice(0, 80) : "Data", hideHeader: true, blocks },
})

const BUILD: Record<string, (n: Node) => Bag> = {
  Text: (n) => ({ type: "text", text: textOf(n) }),
  Heading: (n) => ({ type: "heading", level: 2, text: unescaped(words(n)) || undefined, ...n.props }),
  Table: (n) => {
    // JSX keeps key for itself.
    const { id, select, rowKey, ...table } = leaf(n)
    return { type: "table", id, select, table: { ...table, key: rowKey } }
  },
  Grid: (n) => {
    const { items, ...props } = n.props
    const own = only(n, "Item").map((c) => {
      const [button, ...more] = only(c, "Button")
      if (more.length > 0) throw new TypeError("<Item> takes one <Button>")
      return button === undefined ? c.props : Object.assign({}, c.props, { button: buttonOf(button) })
    })
    return { type: "grid", ...props, items: [...(Array.isArray(items) ? (items as unknown[]) : []), ...own] }
  },
  Chart: (n) => {
    const props = leaf(n)
    return bare(props.label, [{ type: "chart", ...props }])
  },
  Stats: (n) => {
    const { label, ...rest } = n.props
    const [odd] = Object.keys(rest)
    if (odd !== undefined) throw new TypeError(`<Stats> takes label and <Stat> parts, not ${odd}`)
    return bare(label, [
      { type: "row", blocks: only(n, "Stat").map((c) => Object.assign({}, leaf(c), { type: "stat" })) },
    ])
  },
  Blocks: (n) => {
    const { label, blocks } = leaf(n)
    if (!Array.isArray(blocks)) throw new TypeError("<Blocks> needs blocks, a list of widget blocks")
    return bare(label, blocks)
  },
  Widget: (n) => {
    const { definition, table } = widgetOf(n)
    if (table !== undefined) throw new TypeError("a widget on a page has no table; put a <Table> beside it")
    return { type: "widget", widget: definition }
  },
  Tabs: (n) => ({
    type: "tabs",
    ...n.props,
    tabs: only(n, "Tab").map((c) => Object.assign({}, c.props, { blocks: blocksOf(c.children, "<Tab>") })),
  }),
  Image: (n) => ({ type: "image", ...leaf(n) }),
  Button: (n) => ({ type: "button", ...buttonOf(n) }),
  Ask: (n) => ({ type: "ask", ...buttonOf(n) }),
  Capture: (n) => {
    const { mode, action, label } = leaf(n)
    const odd = Object.keys(n.props).find((k) => !["mode", "action", "label"].includes(k))
    if (odd !== undefined) throw new TypeError(`<Capture> takes mode, onResult and label, not ${odd}`)
    if (!MODES.includes(String(mode))) throw new TypeError(`<Capture> needs mode, one of ${MODES.join(", ")}`)
    if (typeof action !== "string") throw new TypeError("<Capture> needs onResult, the action that gets the picture")
    return { type: "capture", mode, action, ...(label === undefined ? {} : { label }) }
  },
}

function blocksOf(v: unknown, where: string): Bag[] {
  return inside(v, where).map((n) => {
    const build = BUILD[kindOf(n)]
    if (build === undefined) throw new TypeError(`<${kindOf(n)}> does not go into ${where}`)
    return build(n)
  })
}

const captures = (blocks: Bag[]): number =>
  blocks.reduce(
    (n, b) =>
      n +
      (b.type === "capture" ? 1 : 0) +
      (Array.isArray(b.tabs) ? b.tabs.reduce((m: number, t: Bag) => m + captures(t.blocks as Bag[]), 0) : 0),
    0,
  )

function pageOf(spec: Bag, shown: unknown): Bag {
  const { icon, description } = spec
  const blocks = blocksOf(shown, "the page")
  if (captures(blocks) > 1) throw new TypeError("a page holds at most one <Capture>")
  return { title: spec.title ?? spec.name, icon, description, blocks }
}

function checked(input: unknown): Bag {
  if (!isBag(input)) throw new TypeError("definePage needs { title }")
  if (input.name !== undefined && (typeof input.name !== "string" || !NAME.test(input.name)))
    throw new TypeError("definePage: name is letters, digits, dashes and underscores")
  const titled = typeof input.title === "string" && input.title.trim() !== ""
  if (!titled && (input.title !== undefined || input.name === undefined))
    throw new TypeError("definePage needs { title }")
  if (input.load !== undefined && typeof input.load !== "function")
    throw new TypeError("definePage: load must be a function")
  return input
}

export function pages(db: () => unknown, primary: () => unknown): Bag {
  const view = (spec: Bag, render: Body, load?: Body): unknown => {
    const declaredParams = paramsOf(spec.params)
    const described = declared(spec, "page", [])
    const shape = described.view as Bag
    if (typeof spec.name === "string") shape.name = spec.name
    if (declaredParams !== undefined) shape.params = declaredParams
    return fn(described, async (params) => {
      const config = configOf(spec, (params as Bag).config)
      const given = pageParams(declaredParams, (params as Bag).params, String(spec.name ?? spec.title))
      const input: Bag = { db: spec.db ?? db(), config, ...signals(params), params: given }
      const states: States = new Map()
      return rendering(frameOf(params, spec.db ?? primary() ?? db(), config, states), async () => {
        const data = load === undefined ? undefined : await load(input)
        const page = pageOf(spec, await render({ ...input, data }))
        return Object.assign(page, statesOf(states))
      })
    })
  }
  const definePage = (input: unknown): unknown => {
    const spec = checked(input)
    const load = spec.load as Body | undefined
    if (spec.render === undefined) return { [PAGE]: spec }
    return view(spec, viewOf("definePage", spec).render as unknown as Body, load)
  }
  const $page = (page: unknown, render: Body): unknown => {
    if (!isBag(page) || !(PAGE in page))
      throw new TypeError("a page starts with: export const page = definePage({ title }), without render")
    const spec = (page as unknown as { [PAGE]: Bag })[PAGE]
    if (spec.config !== undefined && !isBag(spec.config)) throw new TypeError("definePage: config must be an object")
    return view(spec, render, spec.load as Body | undefined)
  }
  return { definePage, $page }
}

/** What popcan/pages holds over the rest of the SDK. $ names are what a page file is turned into. */
export const pageParts = (widgetParts: Bag): Bag => ({
  ...pageComponents,
  $md: md,
  $lit: (text: string): Literal => ({ [LITERAL]: text }),
  $ui: { ...widgetParts, ...pageComponents },
})

type Checking = { page?: (tree: unknown) => unknown }

export function pageTester(host: () => Checking | undefined) {
  return async (page: unknown, options?: unknown): Promise<unknown> => {
    if (typeof page !== "function") throw new TypeError("testPage takes a page made with definePage")
    const tree: unknown = await (page as (p: unknown) => unknown)(isBag(options) ? options : {})
    const check = host()?.page
    if (!check) throw new Error("testPage works in tests only")
    return check(tree)
  }
}
