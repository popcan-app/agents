import { mkdirSync, rmSync } from "node:fs"
import { join } from "node:path"

const BUN = "bun-v1.4.3"
const OUT = join(import.meta.dir, "../images/agents/licenses")
const DEPS = `https://raw.githubusercontent.com/oven-sh/bun/${BUN}/scripts/build/deps`

const PINNED: Record<string, string[]> = {
  boringssl: ["LICENSE"],
  brotli: ["LICENSE"],
  cares: ["LICENSE.md"],
  hdrhistogram: ["LICENSE.txt", "COPYING.txt"],
  highway: ["LICENSE"],
  libarchive: ["COPYING"],
  libdeflate: ["COPYING"],
  "libjpeg-turbo": ["LICENSE.md", "README.ijg"],
  libspng: ["LICENSE"],
  lolhtml: ["LICENSE"],
  lshpack: ["LICENSE"],
  lsqpack: ["LICENSE"],
  lsquic: ["LICENSE", "LICENSE.chrome"],
  mimalloc: ["LICENSE"],
  picohttpparser: ["picohttpparser.c"],
  "rust-argon2": ["LICENSE-MIT", "LICENSE-APACHE"],
  tinycc: ["COPYING"],
  zlib: ["LICENSE.md"],
  zstd: ["LICENSE"],
}

const MUSL = {
  url: "https://distfiles.alpinelinux.org/distfiles/v3.24/musl-1.2.6.tar.gz",
  file: "musl-1.2.6/COPYRIGHT",
  sha256: "d585fd3b613c66151fc3249e8ed44f77020cb5e6c1e635a616d3f9f82460512a",
}

const FIXED: Record<string, string> = {
  "bun/LICENSE.md": `oven-sh/bun/${BUN}/LICENSE.md`,
  "bun/clap.txt": `oven-sh/bun/${BUN}/src/clap/LICENSE`,
  "bun/usockets.txt": `oven-sh/bun/${BUN}/packages/bun-usockets/LICENSE`,
  "bun/uwebsockets.txt": `oven-sh/bun/${BUN}/packages/bun-uws/LICENSE`,
  "bun/rust-std.txt": "rust-lang/rust/1.90.0/LICENSE-MIT",
  "bun/esbuild.txt": "evanw/esbuild/v0.25.0/LICENSE.md",
  "bun/libwebp.txt": "webmproject/libwebp/v1.6.0/COPYING",
  "bun/libwebp-patents.txt": "webmproject/libwebp/v1.6.0/PATENTS",
  "bun/icu.txt": "unicode-org/icu/release-78.1/LICENSE",
  "bun/base64.txt": "aklomp/base64/v0.5.2/LICENSE",
  "bun/simdutf.txt": "simdutf/simdutf/v7.0.0/LICENSE-MIT",
  "bun/tigerbeetle.txt": "tigerbeetle/tigerbeetle/532c8b70b9142c17e07737ab6d3da68d7500cbca/LICENSE",
  "bun/typescript-go.txt": "microsoft/typescript-go/89d5d5b2849a0db0957065889ca58536fa6d2e4a/LICENSE",
  "bun/typescript-go-notice.txt": "microsoft/typescript-go/89d5d5b2849a0db0957065889ca58536fa6d2e4a/NOTICE.txt",
  "bun/uucode.txt": "jacobsandlund/uucode/d35f9d03a37a6f8085bd70c2b1e714aa00322aee/LICENSE.md",
  "bun/llvm-libcxxabi.txt": "llvm/llvm-project/llvmorg-19.1.0/libcxxabi/LICENSE.TXT",
  "gcc-runtime/COPYING3.txt": "gcc-mirror/gcc/releases/gcc-15.2.0/COPYING3",
  "gcc-runtime/COPYING.RUNTIME.txt": "gcc-mirror/gcc/releases/gcc-15.2.0/COPYING.RUNTIME",
}

async function text(url: string): Promise<string> {
  for (let left = 5; ; left--) {
    const r = await fetch(url)
    if (r.ok) return r.text()
    if (left === 0) throw new Error(`${r.status} ${url}`)
    await Bun.sleep(1000)
  }
}

async function archive(url: string, sha256: string): Promise<Uint8Array> {
  const body = new Uint8Array(await (await fetch(url)).arrayBuffer())
  if (new Bun.CryptoHasher("sha256").update(body).digest("hex") !== sha256) throw new Error(`checksum of ${url}`)
  return body
}

function untar(body: Uint8Array, mode: string, ...files: string[]): string {
  return Bun.spawnSync(["tar", mode, "-", ...files], { stdin: body }).stdout.toString()
}

const raw = (path: string): Promise<string> => text(`https://raw.githubusercontent.com/${path}`)

async function save(name: string, body: string): Promise<void> {
  await Bun.write(join(OUT, name), body)
}

async function pinned(name: string, files: string[]): Promise<void> {
  const source = await text(`${DEPS}/${name}.ts`)
  const commit = /_COMMIT = "([0-9a-f]{40})"/.exec(source)?.[1]
  const repo = /repo: "([^"]+)"/.exec(source)?.[1]
  if (commit === undefined || repo === undefined) throw new Error(`${name}: no pin`)
  const texts = await Promise.all(files.map((f) => raw(`${repo}/${commit}/${f}`)))
  const bodies = name === "picohttpparser" ? texts.map((t) => t.slice(0, t.indexOf("*/") + 3)) : texts
  await save(`bun/${name}.txt`, bodies.join("\n\n"))
}

async function webkit(): Promise<void> {
  const version = /WEBKIT_VERSION = "([0-9a-f]{40})"/.exec(await text(`${DEPS}/webkit.ts`))?.[1]
  if (version === undefined) throw new Error("webkit: no pin")
  for (const [name, path] of Object.entries({
    javascriptcore: "Source/JavaScriptCore/COPYING.LIB",
    "webcore-lgpl-2": "Source/WebCore/LICENSE-LGPL-2",
    "webcore-lgpl-2.1": "Source/WebCore/LICENSE-LGPL-2.1",
    "webcore-apple": "Source/WebCore/LICENSE-APPLE",
  })) {
    await save(`bun/${name}.txt`, await raw(`oven-sh/WebKit/${version}/${path}`))
  }
}

async function crates(): Promise<void> {
  const lock = await raw(`oven-sh/bun/${BUN}/Cargo.lock`)
  const byText = new Map<string, string[]>()
  for (const block of lock.split("[[package]]").slice(1)) {
    const field = (name: string): string => new RegExp(`^${name} = "(.*)"$`, "m").exec(block)?.[1] ?? ""
    const id = `${field("name")}-${field("version")}`
    if (!field("source").startsWith("registry+") || /^(windows|winapi|criterion|plotters)/.test(id)) continue
    const body = await archive(`https://static.crates.io/crates/${field("name")}/${id}.crate`, field("checksum"))
    const list = untar(body, "-tzf").split("\n")
    const found = list.filter((f) => /^[^/]+\/(licen[cs]e|copying|notice|copyright|unlicense)[^/]*$/i.test(f))
    const texts = found.map((f) => untar(body, "-xzOf", f).trim())
    if (texts.length === 0) {
      const toml = untar(body, "-xzOf", `${id}/Cargo.toml`)
      texts.push(
        `No licence file in the crate; its manifest says: ${/^license = "(.*)"$/m.exec(toml)?.[1] ?? "nothing"}`,
      )
    }
    for (const t of texts) byText.set(t, [...(byText.get(t) ?? []), id])
  }
  const rule = "=".repeat(80)
  const parts = [...byText].map(([body, ids]) => `${rule}\n${ids.toSorted().join("\n")}\n${rule}\n\n${body}\n`)
  await save("bun/rust-crates.txt", parts.toSorted().join("\n"))
}

rmSync(OUT, { recursive: true, force: true })
mkdirSync(OUT, { recursive: true })
for (const [name, files] of Object.entries(PINNED)) await pinned(name, files)
for (const [name, path] of Object.entries(FIXED)) await save(name, await raw(path))
await webkit()
await save("musl/COPYRIGHT.txt", untar(await archive(MUSL.url, MUSL.sha256), "-xzOf", MUSL.file))
await crates()
