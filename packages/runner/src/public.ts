import { fn } from "./functions"
import { s } from "./schema"
import { failure } from "./wire"

type Impl = (input: unknown) => unknown
type Spec = { input?: unknown; output?: unknown; needs?: string[]; mutates?: boolean; why?: string }
type Calendar = Record<string, unknown> | undefined

/** What the server half of a shared page gets from popcan/public. Free times and bookings are the server's calendar. */
export function publicParts(calendar: () => Calendar): Record<string, unknown> {
  const ask = (name: string, args: unknown[]): unknown => {
    const f = calendar()?.[name]
    if (typeof f !== "function") throw failure("capability", `calendar.${name}`)
    return (f as (...args: unknown[]) => unknown)(...args)
  }
  return {
    s,
    server: ({ input, output, ...spec }: Spec, impl: Impl) => fn({ ...spec, params: input, returns: output }, impl),
    bookings: (options: unknown) => ({
      free: () => ask("free", [options]),
      book: (input: unknown) => ask("book", [options, input]),
    }),
  }
}
