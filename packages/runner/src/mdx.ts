import { Parser } from "acorn"
import { tsPlugin } from "@sveltejs/acorn-typescript"
import type { Problem } from "./wire"

const MAX_PAGE = 128 << 10
const MAX_PARTS = 2000
const MAX_BLOCKS = 40

export const PAGE_PARTS = [
  "Ask",
  "Blocks",
  "Button",
  "Capture",
  "Chart",
  "Grid",
  "Heading",
  "Image",
  "Item",
  "Stat",
  "Stats",
  "Tab",
  "Table",
  "Tabs",
  "Text",
]
const WIDGET_PARTS = ["Widget", "Face", "Picture", "Figure", "Draw", "Code", "Row", "Size"]

const JSX = Parser.extend(tsPlugin({ jsx: {} }))

export class PageError extends Error {
  readonly problems: Problem[]

  constructor(problems: Problem[]) {
    super(problems[0]?.message ?? "the page cannot be read")
    this.problems = problems
  }
}

/** Braces around nothing but comments. No comment can be read in two ways, so it ends soon. */
const COMMENT = /^\{(?:\s|\/\*(?:[^*]|\*(?!\/))*\*\/)*\}/

type Check = (code: string, line: number) => Problem[]

const lines = (s: string): string => "\n".repeat(s.split("\n").length - 1)

class Page {
  readonly #src: string
  #at = 0
  #parts = 0

  constructor(src: string) {
    this.#src = src
  }

  fail(at: number, message: string): never {
    const before = this.#src.slice(0, at).split("\n")
    const column = (before.at(-1)?.length ?? 0) + 1
    throw new PageError([{ file: "", line: before.length, column, severity: "error", message }])
  }

  /** The imports and exports the file starts with. They end at the blank line before the first text. */
  head(check: Check): string {
    let end = 0
    for (let blocks = 0; ; blocks++) {
      const start = end + (/^\s*/.exec(this.#src.slice(end))?.[0].length ?? 0)
      if (!/^(import|export)\b/.test(this.#src.slice(start, start + 7))) break
      if (blocks === MAX_BLOCKS) this.fail(start, "a page starts with at most 40 blocks of code; import the rest")
      const line = this.#src.slice(0, start).split("\n").length
      let first: Problem[] | undefined
      let stop = start
      for (;;) {
        const gap = /\r?\n[ \t]*\r?\n/g
        gap.lastIndex = stop
        const blank = gap.exec(this.#src)
        stop = blank ? blank.index + blank[0].length : this.#src.length
        const problems = check(this.#src.slice(start, stop), line)
        if (problems.length === 0) break
        first ??= problems
        if (!blank || ++this.#parts > MAX_PARTS) throw new PageError(first)
      }
      end = stop
    }
    this.#at = end
    return this.#src.slice(0, end)
  }

  #expression(from: number): number {
    if (++this.#parts > MAX_PARTS) this.fail(from, "a page holds at most 2000 expressions")
    let node: { end: number }
    try {
      node = JSX.parseExpressionAt(this.#src, from, { ecmaVersion: "latest", sourceType: "module", locations: true })
    } catch (e) {
      const at = (e as { pos?: number }).pos ?? from
      return this.fail(Math.max(at, from), (e as Error).message.replace(/ \(\d+:\d+\)$/, ""))
    }
    const rest = /^(?:\s|\/\*[^]*?\*\/|\/\/[^\n]*)*/.exec(this.#src.slice(node.end))?.[0].length ?? 0
    if (this.#src[node.end + rest] !== "}") this.fail(node.end, "an expression ends with }")
    return node.end + rest + 1
  }

  /** The end of a tag that starts here. Its expressions are read by the parser, its strings as JSX has them. */
  #tag(from: number): number {
    for (let i = from + 1; i < this.#src.length; i++) {
      const c = this.#src[i]
      if (c === ">") return i + 1
      if (c === '"' || c === "'") {
        const end = this.#src.indexOf(c, i + 1)
        if (end < 0) break
        i = end
      } else if (c === "{") {
        const spread = /^\s*\.\.\./.exec(this.#src.slice(i + 1, i + 200))?.[0].length ?? 0
        i = this.#expression(i + 1 + spread) - 1
      }
    }
    return this.fail(from, "this tag is not closed with >")
  }

  body(): string {
    const src = this.#src
    let out = ""
    let run: string[] = []
    let text = ""
    let blank = true
    const say = (): void => {
      if (text !== "") run.push(`$lit(${JSON.stringify(text)})${lines(text)}`)
      blank &&= text.trim() === ""
      text = ""
    }
    const flush = (): void => {
      const gap = lines(text)
      say()
      out += blank ? gap : `{$md(${run.join(",")})}`
      run = []
      blank = true
    }
    let i = this.#at
    while (i < src.length) {
      const c = src[i] ?? ""
      const atStart = i === 0 || src[i - 1] === "\n"
      const fence = atStart ? /^[ \t]*(`{3,}|~{3,})[^\n]*(?:\n|$)/.exec(src.slice(i, i + 400)) : null
      if (fence) {
        const close = new RegExp(`\\n[ \\t]*${fence[1]}[ \\t]*(?=\\n|$)`, "g")
        close.lastIndex = i + fence[0].length - 1
        const end = close.exec(src)
        const stop = end ? end.index + end[0].length : src.length
        text += src.slice(i, stop)
        i = stop
      } else if (c === "`") {
        const ticks = /^`+/.exec(src.slice(i, i + 20))?.[0] ?? c
        const para = src.indexOf("\n\n", i)
        const end = src.indexOf(ticks, i + ticks.length)
        const stop = end < 0 || (para >= 0 && end > para) ? i + ticks.length : end + ticks.length
        text += src.slice(i, stop)
        i = stop
      } else if (c === "\\") {
        text += src.slice(i, i + 2)
        i += 2
      } else if (c === "{") {
        const comment = COMMENT.exec(src.slice(i))
        if (comment) {
          text += lines(comment[0])
          i += comment[0].length
          continue
        }
        const stop = this.#expression(i + 1)
        say()
        run.push(`(${src.slice(i + 1, stop - 1)})`)
        blank = false
        i = stop
      } else if (c === "<" && /^<(?:\/?[A-Z]|\/?>)/.test(src.slice(i, i + 3))) {
        flush()
        const stop = this.#tag(i)
        out += src.slice(i, stop)
        i = stop
      } else if (
        c === "<" &&
        /^<[/!]?[a-z!-]/.test(src.slice(i, i + 3)) &&
        !/^<[a-z]+:\/\//.test(src.slice(i, i + 20))
      ) {
        this.fail(
          i,
          "HTML is not drawn on a page; write Markdown or a part of popcan/pages, or \\< for the sign itself",
        )
      } else {
        text += c
        i++
      }
    }
    flush()
    return out
  }
}

/** A page as a module with elements, line for line, so a problem in it is where the author wrote it. */
export function toTsx(src: string, check: Check): string {
  const p = new Page(src)
  if (Buffer.byteLength(src) > MAX_PAGE) p.fail(0, "a page has at most 128 KiB")
  if (/^---\s*\n/.test(src))
    p.fail(0, "front matter is not read; export const page = definePage({ title }) says the same")
  const head = p.head(check)
  if (!/\bexport\s+const\s+page\b/.test(head))
    p.fail(0, "a page starts with: export const page = definePage({ title })")
  const body = p.body()
  const parts = [...PAGE_PARTS, ...WIDGET_PARTS].filter((name) => !new RegExp(`\\b${name}\\b`).test(head))
  const open = `;export default $page(page, ({ data, config, clock, weather, params }) => { const { ${parts.join(", ")} } = $ui; return <>`
  return `import { $page, $md, $lit, $ui } from "popcan/pages";${head}${open}${body}</>})`
}
