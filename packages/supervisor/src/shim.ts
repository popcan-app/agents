import { basename } from "node:path"

export const SHIMS = ["npm", "npx", "pnpm", "pnpx", "yarn"] as const

export type Shimmed = { argv: string[] } | { refusal: string }

const refusal = (tool: string): Shimmed => ({
  refusal: `${tool}: Bun is the only package manager here. Use bun add, bun install, bun remove, bun run, bun test or bunx.`,
})

const bun = (...args: string[]): Shimmed => ({ argv: ["bun", ...args] })

const named = (args: string[]): boolean => args.some((a) => !a.startsWith("-"))

/** What a call of npm, npx, pnpm, pnpx or yarn becomes under Bun, or why it is refused. */
export function shim(tool: string, args: string[]): Shimmed {
  const [cmd, ...rest] = args
  switch (tool) {
    case "npx":
    case "pnpx":
      return args.length > 0 ? bun("x", ...args) : refusal(tool)
    case "yarn":
      if (cmd === undefined || cmd === "install") return bun("install", ...rest)
      if (cmd === "add") return named(rest) ? bun("add", ...rest) : refusal(tool)
      if (cmd === "remove") return named(rest) ? bun("remove", ...rest) : refusal(tool)
      if (cmd === "dlx") return rest.length > 0 ? bun("x", ...rest) : refusal(tool)
      if (cmd === "test") return bun("test", ...rest)
      if (cmd === "run") return rest.length > 0 ? bun("run", ...rest) : refusal(tool)
      return cmd.startsWith("-") ? refusal(tool) : bun("run", cmd, ...rest)
    case "npm":
    case "pnpm":
      switch (cmd) {
        case "i":
        case "install":
        case "add":
          return named(rest) ? bun("add", ...rest) : bun("install", ...rest)
        case "ci":
          return bun("install", "--frozen-lockfile")
        case "uninstall":
        case "remove":
        case "rm":
        case "un":
          return named(rest) ? bun("remove", ...rest) : refusal(tool)
        case "run":
        case "run-script":
          return rest.length > 0 ? bun("run", ...rest) : refusal(tool)
        case "test":
        case "t":
          return bun("test", ...rest)
        case "exec":
        case "dlx":
          return rest.length > 0 ? bun("x", ...rest) : refusal(tool)
      }
  }
  return refusal(tool)
}

if (import.meta.main) {
  const tool = basename(process.argv[2] ?? "")
  const out = shim(tool, process.argv.slice(3))
  if ("refusal" in out) {
    process.stderr.write(`${out.refusal}\n`)
    process.exit(1)
  }
  const r = Bun.spawnSync([process.execPath, ...out.argv.slice(1)], { stdio: ["inherit", "inherit", "inherit"] })
  process.exit(r.exitCode ?? 1)
}
