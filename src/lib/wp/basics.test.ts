// @vitest-environment node
import { describe, expect, test, vi } from "vitest";
import { basicAuthHeader } from "./auth";
import { toWpDateGmt } from "./dates";
import { discoverRestRoot, normalizeSiteUrl, restUrl, upgradeForOrigin } from "./site";

// @types/node is not a dependency; declare the one Node API this test needs.
declare const Buffer: {
  from(s: string, enc: "utf8"): { toString(enc: "base64"): string };
};

describe("normalizeSiteUrl", () => {
  test.each([
    ["example.com", "https://example.com"],
    ["https://example.com/", "https://example.com"],
    ["http://example.com", "http://example.com"],
    ["https://example.com/blog/", "https://example.com/blog"],
    ["  Example.com/blog ", "https://example.com/blog"],
    ["https://Example.com/Blog/?a=1#top", "https://example.com/Blog"],
    ["example.com:8080/Blog", "https://example.com:8080/Blog"],
  ])("normalizeSiteUrl(%s)", (i, o) => expect(normalizeSiteUrl(i)).toBe(o));

  test.each([[""], ["   "], ["https://"], ["http://exa mple.com"]])(
    "throws on %j",
    (i) => expect(() => normalizeSiteUrl(i)).toThrow(),
  );
});

describe("upgradeForOrigin", () => {
  test.each([
    ["http://example.com", "https:", "https://example.com"],
    ["http://example.com/blog", "https:", "https://example.com/blog"],
    ["http://example.com:8080/Blog", "https:", "https://example.com:8080/Blog"],
    ["https://example.com", "https:", "https://example.com"],
    ["http://example.com", "http:", "http://example.com"],
    ["http://localhost:8881", "http:", "http://localhost:8881"],
    ["https://example.com/blog", "http:", "https://example.com/blog"],
  ])("upgradeForOrigin(%s, %s)", (url, protocol, out) => expect(upgradeForOrigin(url, protocol)).toBe(out));
});

describe("discoverRestRoot", () => {
  test("prefers /wp-json/, falls back to rest_route", async () => {
    const f1 = vi.fn(async () => Response.json({ namespaces: ["wp/v2"] }));
    expect(await discoverRestRoot("https://example.com/blog", f1 as any)).toBe(
      "https://example.com/blog/wp-json/",
    );
    const f2 = vi.fn(async (u: string) =>
      u.includes("/wp-json/")
        ? new Response("nope", { status: 404 })
        : Response.json({ namespaces: ["wp/v2"] }),
    );
    expect(await discoverRestRoot("https://example.com", f2 as any)).toBe(
      "https://example.com/?rest_route=/",
    );
  });

  test("fails clearly when neither works", async () => {
    await expect(
      discoverRestRoot("https://example.com", (async () => new Response("", { status: 404 })) as any),
    ).rejects.toThrow(/WordPress REST API/);
  });

  test("sends plain credential-less GETs with no auth header", async () => {
    const f = vi.fn(async (_u: string, _init?: RequestInit) => Response.json({ namespaces: ["wp/v2"] }));
    await discoverRestRoot("https://example.com", f as any);
    const init = f.mock.calls[0][1]!;
    expect(init.credentials).toBe("omit");
    expect(new Headers(init.headers).has("authorization")).toBe(false);
    expect(init.method ?? "GET").toBe("GET");
  });

  test("treats network errors, non-JSON and non-WordPress JSON as not found", async () => {
    const f = vi.fn(async (u: string) => {
      if (u.includes("/wp-json/")) throw new TypeError("Failed to fetch");
      return Response.json({ namespaces: ["other/v1"] });
    });
    await expect(discoverRestRoot("https://example.com", f as any)).rejects.toThrow(/WordPress REST API/);
    expect(f).toHaveBeenCalledTimes(2);

    const html = (async () => new Response("<html></html>", { status: 200 })) as any;
    await expect(discoverRestRoot("https://example.com", html)).rejects.toThrow(/WordPress REST API/);
  });

  describe("redirects", () => {
    const withUrl = (res: Response, url: string) => {
      Object.defineProperty(res, "url", { value: url });
      return res;
    };
    const wp = () => Response.json({ namespaces: ["wp/v2"] });

    test("returns the https root when http redirects to https", async () => {
      const f = async () => withUrl(wp(), "https://example.com/wp-json/");
      expect(await discoverRestRoot("http://example.com", f as any)).toBe("https://example.com/wp-json/");
    });

    test("returns the www root when the apex redirects to www", async () => {
      const f = async () => withUrl(wp(), "https://www.example.com/wp-json/");
      expect(await discoverRestRoot("https://example.com", f as any)).toBe(
        "https://www.example.com/wp-json/",
      );
    });

    test("returns the redirect-resolved rest_route root", async () => {
      const f = async (u: string) =>
        u.includes("/wp-json/")
          ? new Response("", { status: 404 })
          : withUrl(wp(), "https://www.example.com/blog/?rest_route=/");
      expect(await discoverRestRoot("http://example.com/blog", f as any)).toBe(
        "https://www.example.com/blog/?rest_route=/",
      );
    });

    test("rejects an https to http downgrade, falling back then throwing", async () => {
      const f = vi.fn(async (u: string) =>
        withUrl(wp(), u.replace("https:", "http:")),
      );
      await expect(discoverRestRoot("https://example.com", f as any)).rejects.toThrow(/WordPress REST API/);
      expect(f).toHaveBeenCalledTimes(2);

      const g = async (u: string) =>
        u.includes("/wp-json/") ? withUrl(wp(), "http://example.com/wp-json/") : withUrl(wp(), u);
      expect(await discoverRestRoot("https://example.com", g as any)).toBe("https://example.com/?rest_route=/");
    });

    test("rejects a redirect to a URL without the probe's suffix", async () => {
      const f = async () => withUrl(wp(), "https://example.com/login/");
      await expect(discoverRestRoot("https://example.com", f as any)).rejects.toThrow(/WordPress REST API/);
      const g = async (u: string) =>
        u.includes("/wp-json/")
          ? new Response("", { status: 404 })
          : withUrl(wp(), "https://example.com/?rest_route=/&x=1");
      await expect(discoverRestRoot("https://example.com", g as any)).rejects.toThrow(/WordPress REST API/);
    });
  });
});

test("restUrl handles both root styles", () => {
  expect(restUrl("https://e.com/wp-json/", "wp/v2/tags", { per_page: 100, page: 2 })).toBe(
    "https://e.com/wp-json/wp/v2/tags?per_page=100&page=2",
  );
  expect(restUrl("https://e.com/?rest_route=/", "wp/v2/tags", { per_page: 100 })).toBe(
    "https://e.com/?rest_route=%2Fwp%2Fv2%2Ftags&per_page=100",
  );
  expect(restUrl("https://e.com/wp-json/", "wp/v2/tags")).toBe("https://e.com/wp-json/wp/v2/tags");
  expect(restUrl("https://e.com/?rest_route=/", "wp/v2/tags")).toBe(
    "https://e.com/?rest_route=%2Fwp%2Fv2%2Ftags",
  );
});

test("basicAuthHeader is UTF-8 safe", () => {
  expect(basicAuthHeader("Zoë", "abcd efgh")).toBe(
    "Basic " + Buffer.from("Zoë:abcd efgh", "utf8").toString("base64"),
  );
});

test("toWpDateGmt", () =>
  expect(toWpDateGmt(new Date(Date.UTC(2026, 2, 29, 1, 30, 5, 123)))).toBe("2026-03-29T01:30:05"));
