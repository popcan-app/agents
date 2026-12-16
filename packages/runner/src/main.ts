import { analyze } from "./analyze"
import { findChecks } from "./checks"
import { lint } from "./lint"
import { errorOf, Session } from "./session"
import { Channel, failure, type Message, type Request, VERSION } from "./wire"

const wire = new Channel()
let finished = false

function finish(m: Omit<Extract<Message, { kind: "done" }>, "kind">): never {
  if (!finished) {
    finished = true
    try {
      wire.send({ kind: "done", ...m })
    } catch (e) {
      wire.send({ kind: "done", err: errorOf(e) })
    }
  }
  process.exit(0)
}

async function execute(req: Request): Promise<Omit<Extract<Message, { kind: "done" }>, "kind">> {
  if (req.version !== VERSION) throw failure("panic", "protocol version")
  switch (req.op) {
    case "lint":
      return { problems: lint(req.files, req.limits) }
    case "checks":
      return { checks: findChecks(req.files, req.limits) }
    case "analyze":
      if (!req.spec) throw failure("panic", "no lint spec")
      return { problems: analyze(req.files, req.spec, req.limits) }
    default:
      return new Session(wire, req, process.cwd()).run()
  }
}

process.on("unhandledRejection", () => {})
process.on("uncaughtException", (e) => finish({ err: errorOf(e) }))
process.on("beforeExit", () => finish({ err: failure("pending").wire }))

execute(wire.read<Request>()).then(finish, (e: unknown) => finish({ err: errorOf(e) }))
