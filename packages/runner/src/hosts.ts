function matches(pattern: string, host: string): boolean {
  const p = pattern.trim().toLowerCase().replace(/\.$/, "")
  if (p === "*") return true
  return p.startsWith("*.") ? host.endsWith(p.slice(1)) : p === host
}

export function hostAllowed(allow: string[], raw: string): boolean {
  const host = raw.toLowerCase().replace(/\.$/, "")
  if (host === "" || host.length > 253 || !/^[a-z0-9.:-]+$/.test(host)) return false
  return allow.some((p) => matches(p, host))
}

export function granted(list: string[], need: string): boolean {
  if (need === "") return true
  return list.some((g) => g === need || g === "*" || (g.endsWith(":*") && need.startsWith(g.slice(0, -1))))
}

export function hostOf(address: string): string | undefined {
  const host = URL.parse(address)?.hostname
  return host === undefined || host === "" ? undefined : host
}
