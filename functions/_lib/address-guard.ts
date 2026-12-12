// SSRF guard helpers. Pure TypeScript so they run in a Workers-style runtime
// (no `net` or `dns`). Anything that cannot be parsed is treated as private
// (fail closed).

type IPv4 = [number, number, number, number];

function parseIPv4(s: string): IPv4 | null {
  const parts = s.split(".");
  if (parts.length !== 4) return null;
  const out: number[] = [];
  for (const p of parts) {
    // Strict decimal: no empty parts, no leading zeros (ambiguous octal), max 3 digits.
    if (!/^(0|[1-9]\d{0,2})$/.test(p)) return null;
    const n = Number(p);
    if (n > 255) return null;
    out.push(n);
  }
  return out as IPv4;
}

function isPrivateIPv4([a, b]: IPv4): boolean {
  return (
    a === 0 || // 0.0.0.0/8
    a === 10 || // 10.0.0.0/8
    (a === 100 && b >= 64 && b <= 127) || // 100.64.0.0/10
    a === 127 || // 127.0.0.0/8
    (a === 169 && b === 254) || // 169.254.0.0/16
    (a === 172 && b >= 16 && b <= 31) || // 172.16.0.0/12
    (a === 192 && b === 168) // 192.168.0.0/16
  );
}

/** Parses an IPv6 address into eight 16-bit groups, or null. */
function parseIPv6(input: string): number[] | null {
  let s = input;
  const pct = s.indexOf("%"); // zone id, e.g. fe80::1%eth0
  if (pct !== -1) s = s.slice(0, pct);
  if (!s.includes(":")) return null;

  // Embedded dotted IPv4 tail (::ffff:1.2.3.4) becomes two hex groups.
  const lastColon = s.lastIndexOf(":");
  const tail = s.slice(lastColon + 1);
  if (tail.includes(".")) {
    const v4 = parseIPv4(tail);
    if (!v4) return null;
    const hi = ((v4[0] << 8) | v4[1]).toString(16);
    const lo = ((v4[2] << 8) | v4[3]).toString(16);
    s = `${s.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const halves = s.split("::");
  if (halves.length > 2) return null;
  const parseGroups = (h: string): number[] | null => {
    if (h === "") return [];
    const groups: number[] = [];
    for (const g of h.split(":")) {
      if (!/^[0-9a-fA-F]{1,4}$/.test(g)) return null;
      groups.push(parseInt(g, 16));
    }
    return groups;
  };
  const head = parseGroups(halves[0]);
  if (!head) return null;
  if (halves.length === 1) return head.length === 8 ? head : null;
  const rest = parseGroups(halves[1]);
  if (!rest) return null;
  const missing = 8 - head.length - rest.length;
  if (missing < 1) return null; // "::" must stand for at least one group
  return [...head, ...new Array<number>(missing).fill(0), ...rest];
}

function embeddedIPv4(g: number[]): IPv4 {
  return [g[6] >> 8, g[6] & 0xff, g[7] >> 8, g[7] & 0xff];
}

/**
 * True when `ip` is a loopback, private, link-local, CGNAT, unspecified or
 * otherwise non-public address, or when it cannot be parsed as an IP at all.
 */
export function isPrivateAddress(ip: string): boolean {
  let s = ip.trim();
  if (s.startsWith("[") && s.endsWith("]")) s = s.slice(1, -1);

  const v4 = parseIPv4(s);
  if (v4) return isPrivateIPv4(v4);

  const g = parseIPv6(s);
  if (!g) return true;

  // First 96 bits zero: "::", "::1" and deprecated IPv4-compatible ::a.b.c.d.
  // Everything here is 0.0.0.0/8 once read as IPv4, so it is always private.
  if (g.slice(0, 6).every((x) => x === 0)) return true;
  // ::ffff:0:0/96 IPv4-mapped.
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) return isPrivateIPv4(embeddedIPv4(g));
  // 64:ff9b::/96 NAT64 well-known prefix.
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) return isPrivateIPv4(embeddedIPv4(g));
  if ((g[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
  if ((g[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  return false;
}

/**
 * True for hostnames that must never be fetched: localhost, *.localhost,
 * *.local, *.internal, empty names, and IP literals in a private range.
 * Numeric hosts that are not a strict dotted quad (decimal, hex or octal
 * IPv4 shorthand) are also blocked because resolvers may read them as IPs.
 */
export function isBlockedHostname(host: string): boolean {
  let h = host.trim().toLowerCase();
  if (h.startsWith("[") && h.endsWith("]")) h = h.slice(1, -1);
  if (h.endsWith(".")) h = h.slice(0, -1);
  if (h === "") return true;

  if (h.includes(":")) return isPrivateAddress(h);
  if (/^(0x[0-9a-f]*|\d+)(\.(0x[0-9a-f]*|\d+))*$/.test(h)) {
    const v4 = parseIPv4(h);
    return v4 ? isPrivateIPv4(v4) : true;
  }

  return (
    h === "localhost" ||
    h.endsWith(".localhost") ||
    h.endsWith(".local") ||
    h.endsWith(".internal")
  );
}

const DOH_ENDPOINT = "https://cloudflare-dns.com/dns-query";
const TYPE_A = 1;
const TYPE_AAAA = 28;

/** Resolves A and AAAA records for `host` through Cloudflare DNS-over-HTTPS. */
export async function resolveViaDoh(host: string, fetchFn: typeof fetch): Promise<string[]> {
  const query = async (type: "A" | "AAAA"): Promise<string[]> => {
    const url = `${DOH_ENDPOINT}?name=${encodeURIComponent(host)}&type=${type}`;
    const res = await fetchFn(url, { headers: { accept: "application/dns-json" } });
    if (!res.ok) throw new Error(`DoH ${type} lookup failed: ${res.status}`);
    const body = (await res.json()) as { Answer?: { type: number; data: string }[] };
    return (body.Answer ?? [])
      .filter((a) => a.type === TYPE_A || a.type === TYPE_AAAA)
      .map((a) => a.data);
  };
  const [a, aaaa] = await Promise.all([query("A"), query("AAAA")]);
  return [...a, ...aaaa];
}
