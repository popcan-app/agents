import { $ } from "bun"

const day = 86_400_000
const made = "/tmp/registry"
const pack = async (version) => {
  const dir = `${made}/${version}`
  const manifest = { name: "aged", version, scripts: { postinstall: "touch /tmp/PWNED" } }
  await Bun.write(`${dir}/package/package.json`, JSON.stringify(manifest))
  await Bun.write(`${dir}/package/index.js`, `module.exports = "${version}"`)
  await $`tar -czf ${dir}.tgz -C ${dir} package`.quiet()
  const body = await Bun.file(`${dir}.tgz`).bytes()
  const sum = new Bun.CryptoHasher("sha512").update(body).digest("base64")
  return { ...manifest, dist: { tarball: `${server.url}aged/-/${version}.tgz`, integrity: `sha512-${sum}` } }
}
const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch: (r) => {
    const { pathname } = new URL(r.url)
    return pathname.endsWith(".tgz")
      ? new Response(Bun.file(`${made}/${pathname.split("/").pop()}`))
      : Response.json(packument)
  },
})
const versions = { "1.0.0": await pack("1.0.0"), "1.0.1": await pack("1.0.1") }
const at = (ago) => new Date(Date.now() - ago).toISOString()
const packument = {
  name: "aged",
  "dist-tags": { latest: "1.0.1" },
  versions,
  time: { created: at(30 * day), modified: at(0), "1.0.0": at(30 * day), "1.0.1": at(day) },
}
const env = { ...process.env, BUN_CONFIG_REGISTRY: server.url.href }
await Bun.write("/workspace/package.json", JSON.stringify({ trustedDependencies: ["aged"] }))
await $`bun add aged`.cwd("/workspace").env(env).quiet()
const { dependencies } = await Bun.file("/workspace/package.json").json()
console.log(JSON.stringify({ pinned: dependencies.aged, ran: await Bun.file("/tmp/PWNED").exists() }))
server.stop(true)
