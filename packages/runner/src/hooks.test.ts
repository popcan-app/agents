import { expect, test } from "bun:test"
import { locate, openPage, pageParams, paramsOf } from "./hooks"
import { part, widgetOf } from "./views"

const LINK =
  /^open:page:[a-z0-9][a-z0-9-]*\/[A-Za-z0-9_][A-Za-z0-9_-]*(\?[a-z][A-Za-z0-9_]*=[A-Za-z0-9._-]+(&[a-z][A-Za-z0-9_]*=[A-Za-z0-9._-]+)*)?$/
const ALPHABET = Array.from({ length: 128 }, (_, i) => String.fromCharCode(i)).join("") + "\u00e9\u0430\u{1f600}"
const SEEDS = [1, 7, 42, 1234, 99991]
const DECLARED = new Map<string, Record<string, string[] | "text"> | undefined>([
  ["scan", { mode: ["document", "qr"], note: "text" }],
  ["list", undefined],
])

function random(seed: number): () => number {
  let s = seed
  return () => {
    s = (s * 1103515245 + 12345) % 2147483648
    return s / 2147483648
  }
}

function word(next: () => number, max: number): string {
  const n = Math.floor(next() * max)
  let out = ""
  for (let i = 0; i < n; i++) out += ALPHABET[Math.floor(next() * ALPHABET.length)]
  return out
}

function settles(f: () => unknown): unknown {
  try {
    return f()
  } catch (e) {
    expect(e).toBeInstanceOf(TypeError)
    return undefined
  }
}

test.each(SEEDS)("openPage makes links only to declared pages and params (seed %i)", (seed) => {
  const next = random(seed)
  locate("scan-docs", DECLARED)
  let made = 0
  for (let i = 0; i < 4000; i++) {
    const name = next() < 0.6 ? (next() < 0.5 ? "scan" : "list") : word(next, 8)
    const keys = ["mode", "note", word(next, 5)]
    const params = Object.fromEntries(
      Array.from({ length: Math.floor(next() * 4) }, () => [
        keys[Math.floor(next() * keys.length)] ?? "",
        next() < 0.4 ? (next() < 0.5 ? "qr" : "document") : word(next, 8),
      ]),
    )
    const link = settles(() => openPage(name, params))
    if (link === undefined) continue
    made++
    expect(link).toMatch(LINK)
    const [, page, query] = /^open:page:scan-docs\/([^?]+)(?:\?(.*))?$/.exec(link as string) ?? []
    const declared = DECLARED.get(page ?? "")
    expect(DECLARED.has(page ?? "")).toBe(true)
    for (const pair of (query ?? "").split("&").filter(Boolean)) {
      const [k = "", v = ""] = pair.split("=")
      const allowed = declared?.[k]
      expect(allowed).toBeDefined()
      if (allowed !== "text") expect(allowed).toContain(v)
    }
  }
  expect(made).toBeGreaterThan(50)
})

test("openPage refuses an undeclared page or param and pages it does not know", () => {
  locate("scan-docs", DECLARED)
  expect(() => openPage("nope")).toThrow("no page named nope")
  expect(() => openPage("list", { mode: "qr" })).toThrow("has no param mode")
  expect(() => openPage("scan", { mode: "photo" })).toThrow("takes mode as one of")
  locate("scan-docs")
  expect(() => openPage("scan")).toThrow("openPage works in a render")
  locate(undefined, DECLARED)
  expect(() => openPage("scan")).toThrow("openPage works in widget modules")
})

test.each(SEEDS)("page params are checked against what the page declares (seed %i)", (seed) => {
  const next = random(seed)
  for (let i = 0; i < 3000; i++) {
    const declared = settles(() =>
      paramsOf({ [word(next, 5)]: next() < 0.5 ? "text" : [word(next, 4), word(next, 4)] }),
    )
    const got = settles(() => pageParams(declared as never, { [word(next, 5)]: word(next, 6) }, "p"))
    if (got === undefined) continue
    for (const [k, v] of Object.entries(got as Record<string, string>)) {
      expect(k).toMatch(/^[a-z][A-Za-z0-9_]{0,31}$/)
      expect(v).toMatch(/^[A-Za-z0-9._-]{1,64}$/)
    }
  }
})

test.each(SEEDS)("a drawing keeps only path data and palette tones (seed %i)", (seed) => {
  const next = random(seed)
  const Face = part("Face")
  const Draw = part("Draw")
  const tone = () => (next() < 0.5 ? "ink" : word(next, 5))
  for (let i = 0; i < 3000; i++) {
    const shapes = Array.from({ length: 1 + Math.floor(next() * 3) }, () => ({
      d: next() < 0.3 ? `M${word(next, 12)}` : word(next, 12),
      ...(next() < 0.5 ? { fill: tone() } : {}),
      ...(next() < 0.3 ? { stroke: tone(), width: next() * 40 } : {}),
    }))
    const made = settles(() => widgetOf(Face({ children: Draw({ shapes }) })))
    if (made === undefined) continue
    const picture = (made as { definition: { face: { picture: { shapes: Record<string, unknown>[] } } } }).definition
      .face.picture
    for (const p of picture.shapes) {
      expect(p.d).toMatch(/^\s*[Mm][MLHVCSQTAZmlhvcsqtaz0-9eE \t\n,.+-]*$/)
      for (const k of ["fill", "stroke"])
        if (p[k] !== undefined) expect(["accent", "mid", "soft", "ink", "pill"]).toContain(p[k] as string)
      if (p.width !== undefined) expect(p.width as number).toBeWithin(0.5, 32.0001)
    }
  }
})
