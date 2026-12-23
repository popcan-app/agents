import { mkdirSync, rmSync } from "node:fs"
import { join } from "node:path"

const OUT = join(import.meta.dir, "../images/shell/licenses")
const TEXTS: Record<string, string> = {
  "alpine/GPL-2.0.txt": "spdx/license-list-data/v3.27.0/text/GPL-2.0-only.txt",
  "alpine/MPL-2.0.txt": "spdx/license-list-data/v3.27.0/text/MPL-2.0.txt",
  "alpine/bzip2.txt": "libarchive/bzip2/bzip2-1.0.8/LICENSE",
  "alpine/expat.txt": "libexpat/libexpat/R_2_11_0/COPYING",
  "alpine/libffi.txt": "libffi/libffi/v3.8.3/LICENSE",
  "alpine/ncurses.txt": "mirror/ncurses/87c2c84cbd2332d6d94b12a1dcaf12ad1a51a938/COPYING",
  "alpine/openssl.txt": "openssl/openssl/openssl-3.5.8/LICENSE.txt",
  "alpine/pcre2.md": "PCRE2Project/pcre2/pcre2-10.49/LICENCE.md",
  "alpine/python.txt": "python/cpython/v3.14.11/LICENSE",
  "alpine/ripgrep-MIT.txt": "BurntSushi/ripgrep/15.1.0/LICENSE-MIT",
  "alpine/ripgrep-UNLICENSE.txt": "BurntSushi/ripgrep/15.1.0/UNLICENSE",
  "alpine/xz.txt": "tukaani-project/xz/v5.8.5/COPYING",
  "alpine/xz-0BSD.txt": "tukaani-project/xz/v5.8.5/COPYING.0BSD",
  "alpine/zlib.txt": "madler/zlib/v1.3.2/LICENSE",
}

async function raw(path: string): Promise<string> {
  const r = await fetch(`https://raw.githubusercontent.com/${path}`)
  if (!r.ok) throw new Error(`${r.status} ${path}`)
  return r.text()
}

rmSync(OUT, { recursive: true, force: true })
mkdirSync(OUT, { recursive: true })
for (const [name, path] of Object.entries(TEXTS)) await Bun.write(join(OUT, name), await raw(path))
const header = await raw("python/cpython/v3.12.0/Modules/_decimal/libmpdec/mpdecimal.h")
await Bun.write(join(OUT, "alpine/mpdecimal.txt"), header.slice(0, header.indexOf("*/") + 3))
