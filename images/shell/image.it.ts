import { expect, setDefaultTimeout, test } from "bun:test"
import { join } from "node:path"

const IMAGE = process.env.SHELL_IMAGE ?? "popcan-shell:dev"
const WALLS = ["--network", "none", "--read-only", "--cap-drop", "ALL", "--security-opt", "no-new-privileges"]

setDefaultTimeout(60_000)

function shell(command: string, ...flags: string[]): { code: number; out: string } {
  const run = ["docker", "run", "--rm", ...WALLS, "--tmpfs", "/tmp:rw,nosuid,nodev,mode=1777,size=256m"]
  const r = Bun.spawnSync([...run, "-v", "/workspace", "-v", "/home/bun", ...flags, IMAGE, "bash", "-c", command])
  return { code: r.exitCode, out: r.stdout.toString() + r.stderr.toString() }
}

test("it has the tools agents ask for, as a user without rights", () => {
  const { code, out } = shell(
    "id -u; bun --version; node -p 7; python3 --version; rg --version; tar --version; tsc --version",
  )
  expect(code).toBe(0)
  expect(out).toStartWith("1000\n1.4.3\n7\n")
  for (const name of ["Python 3.", "ripgrep ", "GNU tar", "Version 7."]) expect(out).toContain(name)
})

test("it has no pip, no git and no program with the rights of another user", () => {
  expect(shell("python3 -m pip --version").code).not.toBe(0)
  expect(shell("python3 -m ensurepip").code).not.toBe(0)
  expect(shell("command -v git pip pip3").out).toBe("")
  expect(shell("find / -xdev -perm /6000 -type f 2>/dev/null").out).toBe("")
})

test("the user writes in the workspace, its home and its temporary folder, not in the settings of Bun", () => {
  expect(shell("touch /workspace/a ~/b $TMPDIR/c && stat -c '%u %a' /workspace").out).toBe("0 1777\n")
  expect(shell("echo x >> $XDG_CONFIG_HOME/.bunfig.toml", "--read-only=false").code).not.toBe(0)
})

test("tsc is the pinned compiler, by every name an agent calls it", () => {
  for (const tsc of ["tsc", "bunx tsc", "npx tsc"]) {
    const { code, out } = shell(`cd /tmp && echo 'const a: number = "x"' > a.ts && ${tsc} --noEmit a.ts`)
    expect(code).not.toBe(0)
    expect(out).toContain("TS2322")
  }
})

test("npm, npx, pnpm, pnpx and yarn hand over to bun or refuse", () => {
  expect(shell("npm publish")).toEqual({
    code: 1,
    out: expect.stringContaining("npm: Bun is the only package manager"),
  })
  expect(shell("yarn missing-script").out).toContain('Script not found "missing-script"')
})

test("bun installs exact versions a week old and runs no script of a package, also a trusted one", () => {
  const { code, out } = shell("bun /registry.js", "-v", `${join(import.meta.dir, "registry.js")}:/registry.js:ro`)
  expect([code, out.trim()]).toEqual([0, '{"pinned":"1.0.0","ran":false}'])
})

const ALLOCATE = `
import ctypes, fcntl, os
fd = os.open("/workspace/f", os.O_RDWR | os.O_CREAT)
def attempt(name, call):
    try:
        call()
        print(name, "ok")
    except OSError as e:
        print(name, e.errno)
attempt("fallocate", lambda: os.posix_fallocate(fd, 0, 1 << 20))
attempt("resvsp64", lambda: fcntl.ioctl(fd, 0x4030582A, bytearray(48)))
attempt("extent size", lambda: fcntl.ioctl(fd, 0x401C5820, bytearray(28)))
attempt("nice", lambda: os.nice(-1))
libc = ctypes.CDLL(None, use_errno=True)
print("io_uring", libc.syscall(425, 1, 0), ctypes.get_errno())
os.write(fd, b"x" * 4096)
print("size", os.fstat(fd).st_size)
`

test("under hold nothing takes disk space without writing it, and no child gets out of that", () => {
  const command = `hold bash -c 'nice; bash -c "python3 - "' <<'P'\n${ALLOCATE}\nP`
  expect(shell(command, "-i", "--security-opt", "seccomp=unconfined")).toEqual({
    code: 0,
    out: "19\nfallocate 95\nresvsp64 95\nextent size 95\nnice 1\nio_uring -1 38\nsize 4096\n",
  })
})

test("hold keeps arguments and exit codes, and its first moments are closed to the user's other processes", () => {
  expect(shell(`hold bash -c 'echo "$1"; exit 7' x 'a  b'`)).toEqual({ code: 7, out: "a  b\n" })
  expect(shell("cat /usr/local/lib/agents/hold").out).toContain("Permission denied")
  const { out } = shell(
    `sleep 9 & /usr/local/lib/agents/hold -c 'import time; time.sleep(9)' & sleep 1
     for p in $(jobs -p); do head -c 1 /proc/$p/environ >/dev/null 2>&1 && echo open || echo closed; done`,
  )
  expect(out).toBe("open\nclosed\n")
})

test("the image names its packages and carries their licences", () => {
  const { out } = shell(
    "cat /usr/share/doc/agents/packages.txt; find /usr/share/doc/agents/licenses /usr/local/lib/typescript -type f",
  )
  for (const text of ["bash ", "| GPL-3.0-or-later |", "alpine/GPL-2.0.txt", "bun/LICENSE.md", "typescript/NOTICE.txt"])
    expect(out).toContain(text)
})
