import { closeSync, fstatSync, openSync, writeSync } from "node:fs"
import { setPriority } from "node:os"
import { dlopen, ptr } from "bun:ffi"

const arm = process.arch === "arm64"
const args = ["i64", "i64", "i64", "i64", "i64"]
const { syscall } = dlopen(`libc.musl-${arm ? "aarch64" : "x86_64"}.so.1`, {
  syscall: { args, returns: "i64" },
}).symbols
const [fallocate, ioctl, setup] = arm ? [47, 29, 425] : [285, 16, 425]
const memory = new Uint8Array(128)
const file = openSync("/workspace/f", "w")
const refused = (name, answer) => console.log(name, answer === -1n ? "refused" : "done")

refused("fallocate", syscall(fallocate, file, 0, 0, 1 << 20))
refused("resvsp64", syscall(ioctl, file, 0x4030582a, ptr(memory), 0))
refused("extent size", syscall(ioctl, file, 0x401c5820, ptr(memory), 0))
refused("io_uring", syscall(setup, 1, ptr(memory), 0, 0))
try {
  setPriority(0, 0)
  console.log("priority done")
} catch {
  console.log("priority refused")
}
writeSync(file, new Uint8Array(4096))
const { size, blocks } = fstatSync(file)
console.log("size", size, blocks * 512 < 1 << 20 ? "small" : "large")
closeSync(file)
