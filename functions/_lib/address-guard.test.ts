// @vitest-environment node
import { describe, expect, test, vi } from "vitest";
import { isBlockedHostname, isPrivateAddress, resolveViaDoh } from "./address-guard";

test.each(["10.1.2.3","172.16.0.1","172.31.255.255","192.168.1.1","127.0.0.1","169.254.169.254","0.0.0.0","100.64.0.1","::1","::","fc00::1","fd12::1","fe80::1","::ffff:127.0.0.1","::ffff:10.0.0.1"])(
  "isPrivateAddress(%s) is true", (ip) => expect(isPrivateAddress(ip)).toBe(true));

test.each(["8.8.8.8","172.32.0.1","142.250.1.1","2a00:1450::1"])(
  "isPrivateAddress(%s) is false", (ip) => expect(isPrivateAddress(ip)).toBe(false));

describe("isPrivateAddress edge cases", () => {
  test.each([
    "100.127.255.255", "::ffff:7f00:1", "::ffff:a00:1", "0:0:0:0:0:ffff:127.0.0.1",
    "fe80::1%eth0", "febf::1", "fdff::1", "0.255.255.255", "[::1]",
  ])("%s is private", (ip) => expect(isPrivateAddress(ip)).toBe(true));

  test.each(["::127.0.0.1", "::7f00:1", "::8.8.8.8", "64:ff9b::7f00:1", "64:ff9b::10.0.0.1", "64:ff9b::a9fe:a9fe"])(
    "IPv4-compatible and NAT64 form %s embeds a private or reserved IPv4 and is private", (ip) => expect(isPrivateAddress(ip)).toBe(true));

  test.each(["64:ff9b::808:808", "64:ff9b::8.8.8.8"])(
    "NAT64 form %s embeds a public IPv4 and is public", (ip) => expect(isPrivateAddress(ip)).toBe(false));

  test.each(["100.63.255.255", "100.128.0.1", "172.15.255.255", "169.253.1.1", "11.0.0.1", "::ffff:8.8.8.8", "fec0::1", "2001:db8::1"])(
    "%s is public", (ip) => expect(isPrivateAddress(ip)).toBe(false));

  test.each(["", "not-an-ip", "1.2.3", "1.2.3.4.5", "256.1.1.1", "01.2.3.4", "1::2::3", "12345::1", "gggg::1"])(
    "unparseable %j fails closed (treated as private)", (ip) => expect(isPrivateAddress(ip)).toBe(true));
});

test("blocked hostnames", () => {
  for (const h of ["localhost","foo.localhost","LOCALHOST","printer.local","db.internal"]) expect(isBlockedHostname(h)).toBe(true);
  expect(isBlockedHostname("lh3.googleusercontent.com")).toBe(false);
});

test("blocked hostname edge cases", () => {
  for (const h of ["localhost.", "a.b.internal", "Printer.LOCAL", "127.0.0.1", "10.0.0.1", "[::1]", "::1", ""]) expect(isBlockedHostname(h)).toBe(true);
  for (const h of ["example.com", "notlocal.com", "localhost.example.com", "internal.example.com", "8.8.8.8"]) expect(isBlockedHostname(h)).toBe(false);
});

test("resolveViaDoh returns A and AAAA answers", async () => {
  const fake = vi.fn(async (u: string) => Response.json({ Answer: u.includes("type=AAAA")
    ? [{ type: 28, data: "2a00:1450::1" }] : [{ type: 5, data: "cname." }, { type: 1, data: "142.250.1.1" }] }));
  expect((await resolveViaDoh("example.com", fake as any)).sort()).toEqual(["142.250.1.1","2a00:1450::1"]);
  expect(fake).toHaveBeenCalledWith(expect.stringContaining("https://cloudflare-dns.com/dns-query?name=example.com&type=A"), expect.anything());
});

describe("resolveViaDoh details", () => {
  test("sends accept header and two GETs", async () => {
    const fake = vi.fn(async () => Response.json({}));
    await resolveViaDoh("example.com", fake as any);
    expect(fake).toHaveBeenCalledTimes(2);
    for (const call of fake.mock.calls as unknown as [string, RequestInit][]) {
      expect(call[1].headers).toEqual({ accept: "application/dns-json" });
    }
    expect(fake).toHaveBeenCalledWith(expect.stringContaining("type=AAAA"), expect.anything());
  });

  test("encodes the host", async () => {
    const fake = vi.fn(async () => Response.json({}));
    await resolveViaDoh("a b&c.com", fake as any);
    expect((fake.mock.calls[0] as unknown as [string])[0]).toContain("name=a%20b%26c.com");
  });

  test("returns [] when no Answer", async () => {
    const fake = vi.fn(async () => Response.json({ Status: 3 }));
    expect(await resolveViaDoh("nx.example", fake as any)).toEqual([]);
  });

  test("throws on non-ok response", async () => {
    const fake = vi.fn(async () => new Response("no", { status: 502 }));
    await expect(resolveViaDoh("example.com", fake as any)).rejects.toThrow();
  });
});
