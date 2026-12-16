type Test = { name: string; run: (arg: object) => unknown }

export const tests: Test[] = []

export function test(name: unknown, run: Test["run"]): void {
  tests.push({ name: String(name), run })
}

function show(v: unknown): string {
  try {
    return JSON.stringify(v) ?? String(v)
  } catch {
    return String(v)
  }
}

function canonical(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canonical)
  if (typeof v !== "object" || v === null) return v
  return Object.fromEntries(
    Object.entries(v)
      .toSorted(([a], [b]) => (a < b ? -1 : 1))
      .map(([k, x]) => [k, canonical(x)]),
  )
}

type List = { indexOf: (x: unknown) => number; length: number }

function must(ok: boolean, what: string): void {
  if (!ok) throw new Error(`expected ${what}`)
}

export function expect(actual: unknown) {
  const list = actual as List | null | undefined
  return {
    toBe: (x: unknown) => must(actual === x, `${show(actual)} to be ${show(x)}`),
    toEqual: (x: unknown) =>
      must(show(canonical(actual)) === show(canonical(x)), `${show(actual)} to equal ${show(x)}`),
    toBeTruthy: () => must(Boolean(actual), `${show(actual)} to be truthy`),
    toBeFalsy: () => must(!actual, `${show(actual)} to be falsy`),
    toContain: (x: unknown) => must(list != null && list.indexOf(x) >= 0, `${show(actual)} to contain ${show(x)}`),
    toHaveLength: (n: number) => must(list != null && list.length === n, `length ${n}`),
    toThrow: () => {
      let threw = false
      try {
        ;(actual as () => unknown)()
      } catch {
        threw = true
      }
      must(threw, "a throw")
    },
  }
}
