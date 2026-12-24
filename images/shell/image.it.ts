import { expect, setDefaultTimeout, test } from "bun:test"
import { join } from "node:path"

const IMAGE = process.env.SHELL_IMAGE ?? "popcan-shell:dev"
const WALLS = ["--network", "none", "--read-only", "--cap-drop", "ALL", "--security-opt", "no-new-privileges"]
const HUGE = String(1n << 60n)

setDefaultTimeout(60_000)

const mounted = (name: string) => ["-v", `${join(import.meta.dir, name)}:/${name}:ro`]

function shell(command: string, ...flags: string[]): { code: number; out: string } {
  const run = ["docker", "run", "--rm", ...WALLS, "--tmpfs", "/tmp:rw,nosuid,nodev,mode=1777,size=256m"]
  const r = Bun.spawnSync([...run, "-v", "/workspace", "-v", "/home/bun", ...flags, IMAGE, "bash", "-c", command])
  return { code: r.exitCode, out: r.stdout.toString() + r.stderr.toString() }
}

test("it has the tools agents ask for, as a user without rights", () => {
  const { code, out } = shell("id -u; bun --version; node -p 7; rg --version; tar --version; tsc --version")
  expect(code).toBe(0)
  expect(out).toStartWith("1000\n1.4.3\n7\n")
  for (const name of ["ripgrep ", "GNU tar", "Version 7."]) expect(out).toContain(name)
})

test("it has no pip, no git and no program with the rights of another user", () => {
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
  const { code, out } = shell("bun /registry.js", ...mounted("registry.js"))
  expect([code, out.trim()]).toEqual([0, '{"pinned":"1.0.0","ran":false}'])
})

test("under hold nothing takes disk space without writing it, and no child gets out of that", () => {
  const flags = [...mounted("allocate.js"), "--security-opt", "seccomp=unconfined"]
  const free = shell("bun /allocate.js", ...flags)
  expect(free.out).toContain("fallocate done\n")
  expect(free.out).toContain(`size ${1 << 20} large\n`)
  expect(shell(`hold bash -c 'nice; bash -c "bun /allocate.js"'`, ...flags)).toEqual({
    code: 0,
    out: "19\nfallocate refused\nresvsp64 refused\nextent size refused\nio_uring refused\npriority refused\nsize 4096 small\n",
  })
})

test("hold keeps arguments and exit codes, and the user's other processes cannot look into it", () => {
  expect(shell(`hold bash -c 'echo "$1"; exit 7' x 'a  b'`)).toEqual({ code: 7, out: "a  b\n" })
  expect(shell("cat /usr/local/bin/hold").out).toContain("Permission denied")
  const { out } = shell(
    `sleep 9 & hold --watch /workspace 0 ${HUGE} ${HUGE} 9 & sleep 1
     for p in $(jobs -p); do head -c 1 /proc/$p/environ >/dev/null 2>&1 && echo open || echo closed; done`,
  )
  expect(out).toBe("open\nclosed\n")
})

const watch = (limits: string, during: string) =>
  shell(`hold --watch /workspace ${limits} & sleep 1; ${during}; wait $!; echo $?`).out

test("the watch ends when the disk runs full, when many files were made and when the time is over", () => {
  expect(watch(`0 50000000 ${HUGE} 30`, "head -c 200000000 /dev/urandom > /workspace/f")).toBe(
    "3\nhold: the disk runs full\n",
  )
  expect(watch(`0 ${HUGE} 200 30`, "touch /workspace/{1..400}")).toBe("3\nhold: the disk runs full\n")
  expect(watch(`${HUGE} ${HUGE} ${HUGE} 30`, "true")).toBe("3\nhold: the disk runs full\n")
  expect(watch(`0 ${HUGE} ${HUGE} 2`, "true")).toBe("4\nhold: the time is over\n")
})

test("on a file system that says late what was taken the watch gets its syncs and goes on", () => {
  const { out } = shell(
    `hold --watch / 0 ${HUGE} ${HUGE} 9 & sleep 1; head -c 300000000 /dev/urandom > /workspace/f; ps -o args | grep -c '[-]-sync'; wait $!; echo $?`,
  )
  expect(out).toBe("1\n4\nhold: the time is over\n")
})

test("python and python3 say in one line what to use, and there is no Python", () => {
  for (const python of ["python", "python3"])
    expect(shell(`echo 'print(1)' | ${python} -`)).toEqual({
      code: 127,
      out: "There is no Python here. Use JavaScript or TypeScript: `bun script.ts` or `bun -e`.\n",
    })
  expect(shell("find /usr/bin /usr/lib -name '*python*'").out).toBe("")
})

test("the image names its packages and carries their licences", () => {
  const { out } = shell(
    "cat /usr/share/doc/agents/packages.txt; find /usr/share/doc/agents/licenses /usr/local/lib/typescript -type f",
  )
  for (const text of [
    "bash ",
    "| GPL-3.0-or-later |",
    "alpine/GPL-2.0.txt",
    "go/LICENSE.txt",
    "bun/LICENSE.md",
    "typescript/NOTICE.txt",
  ])
    expect(out).toContain(text)
})
