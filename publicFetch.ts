// Fetching an address a visitor typed: only the public internet, redirects included.
import dns from "dns/promises";
import net from "net";

const PRIVATE = new net.BlockList();
for (const [a, p] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 3],
] as [string, number][]) PRIVATE.addSubnet(a, p, "ipv4");
for (const [a, p] of [["::", 127], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8], ["64:ff9b::", 96]] as [string, number][]) {
  PRIVATE.addSubnet(a, p, "ipv6");
}

export function isPrivateIp(ip: string): boolean {
  const kind = net.isIP(ip);
  // An IPv4 address written as IPv6 (::ffff:…) is refused as it is; no real site answers on one
  if (!kind || /^::ffff:/i.test(ip)) return true;
  return PRIVATE.check(ip, kind === 6 ? "ipv6" : "ipv4");
}

/** http(s), the usual ports, and every address the name leads to is on the public internet. */
export async function isPublicUrl(raw: string): Promise<boolean> {
  try {
    const u = new URL(raw);
    if (!/^https?:$/.test(u.protocol) || u.username || u.password || (u.port && !["80", "443"].includes(u.port))) return false;
    const host = u.hostname.replace(/^\[|\]$/g, "");
    if (net.isIP(host)) return !isPrivateIp(host);
    const found = await dns.lookup(host, { all: true });
    return found.length > 0 && found.every((f) => !isPrivateIp(f.address));
  } catch {
    return false;
  }
}

/** fetch that checks every redirect too, so a site can't lead the scraper to a private address. */
export async function fetchPublic(url: string, init: RequestInit): Promise<Response> {
  let next = url;
  for (let hop = 0; hop < 6; hop++) {
    if (!(await isPublicUrl(next))) throw new Error("not a public address");
    const r = await fetch(next, { ...init, redirect: "manual" });
    const to = r.status >= 300 && r.status < 400 ? r.headers.get("location") : null;
    if (!to) return r;
    next = new URL(to, next).href;
  }
  throw new Error("too many redirects");
}

/** The text of a page / file, at most `maxBytes` of it; "" on any failure. */
export async function readText(url: string, ms: number, maxBytes = 2_000_000): Promise<string> {
  try {
    const r = await fetchPublic(url, {
      signal: AbortSignal.timeout(Math.max(500, ms)),
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "he-IL,he;q=0.9,en-US;q=0.8",
      },
    });
    const type = r.headers.get("content-type") || "";
    if (!r.ok || !r.body || /^(image|video|audio|font)\/|pdf|zip|octet-stream/i.test(type)) {
      r.body?.cancel().catch(() => {});
      return "";
    }
    const parts: Buffer[] = [];
    let size = 0;
    for await (const chunk of r.body as any) {
      parts.push(Buffer.from(chunk));
      size += chunk.length;
      if (size >= maxBytes) break;
    }
    const raw = Buffer.concat(parts);
    const charset = (type.match(/charset=["']?([\w-]+)/i) || raw.subarray(0, 2000).toString("latin1").match(/charset=["']?([\w-]+)/i))?.[1] || "utf-8";
    try {
      return new TextDecoder(charset).decode(raw); // old Hebrew sites are windows-1255
    } catch {
      return raw.toString("utf8");
    }
  } catch {
    return "";
  }
}
