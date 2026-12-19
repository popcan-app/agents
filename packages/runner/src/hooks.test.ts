import { expect, test } from "bun:test"
import { locate, openPage, pageParams, paramsOf } from "./hooks"
import { part, widgetOf } from "./views"

const LINK =
  /^open:page:[a-z0-9][a-z0-9-]*\/[A-Za-z0-9_][A-Za-z0-9_-]*(\?[a-z][A-Za-z0-9_]*=[A-Za-z0-9._-]+(&[a-z][A-Za-z0-9_]*=[A-Za-z0-9._-]+)*)?$/
const ALPHABET = `ab9_-./?&=:#%<> \u0000\n"'MLZ0,${String.fromCharCode(233)}`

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

test("openPage makes only links of the one shape, whatever it is given", () => {
  const next = random(7)
  locate("scan-docs", new Map([["scan", { mode: "text" as const }]]))
  let made = 0
  for (let i = 0; i < 5000; i++) {
    const params = Object.fromEntries(
      Array.from({ length: Math.floor(next() * 3) }, () => [word(next, 6), word(next, 8)]),
    )
    const link = settles(() =>
      openPage(next() < 0.5 ? "scan" : word(next, 8), next() < 0.3 ? params : { mode: word(next, 8) }),
    )
    if (link === undefined) continue
    made++
    expect(link).toMatch(LINK)
  }
  expect(made).toBeGreaterThan(50)
})

test("page params are checked against what the page declares", () => {
  const next = random(11)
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

test("a drawing keeps only path commands, numbers and palette tones", () => {
  const next = random(3)
  const Face = part("Face")
  const Draw = part("Draw")
  for (let i = 0; i < 3000; i++) {
    const paths = Array.from({ length: 1 + Math.floor(next() * 3) }, () => ({
      d: word(next, 12),
      ...(next() < 0.5 ? { tone: next() < 0.5 ? "ink" : word(next, 5) } : {}),
    }))
    const made = settles(() => widgetOf(Face({ children: Draw({ paths }) })))
    if (made === undefined) continue
    const picture = (made as { definition: { face: { picture: { paths: { d: string; tone?: string }[] } } } })
      .definition.face.picture
    for (const p of picture.paths) {
      expect(p.d).toMatch(/^[MLHVCSQTAZmlhvcsqtaz0-9 ,.-]+$/)
      if (p.tone !== undefined) expect(["accent", "mid", "soft", "ink", "pill"]).toContain(p.tone)
    }
  }
})
