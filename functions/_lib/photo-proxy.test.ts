// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { handlePhotoRequest, MAX_PHOTO_BYTES, type ProxyDeps } from "./photo-proxy";

const APP = "https://app.test";
const IMG = "https://photos.example.com/a.jpg";

function req(target: string | null, headers: Record<string, string> = { "sec-fetch-site": "same-origin" }) {
  const q = target === null ? "" : `?url=${encodeURIComponent(target)}`;
  return new Request(`${APP}/api/photo${q}`, { headers });
}

function imageResponse(body: BodyInit | null = new Uint8Array([1, 2, 3, 4]), headers: Record<string, string> = {}) {
  return new Response(body, { status: 200, headers: { "content-type": "image/jpeg", ...headers } });
}

function deps(over: Partial<ProxyDeps> = {}): ProxyDeps & { fetch: ReturnType<typeof vi.fn> } {
  return {
    fetch: vi.fn(async () => imageResponse()),
    resolve: vi.fn(async () => ["142.250.1.1"]),
    ...over,
  } as ProxyDeps & { fetch: ReturnType<typeof vi.fn> };
}

async function errorOf(res: Response) {
  return ((await res.json()) as { error: string }).error;
}

describe("handlePhotoRequest", () => {
  it("exposes the 50 MiB default cap", () => {
    expect(MAX_PHOTO_BYTES).toBe(52428800);
  });

  it("rejects cross-site requests", async () => {
    const d = deps();
    const res = await handlePhotoRequest(req(IMG, { "sec-fetch-site": "cross-site" }), d);
    expect(res.status).toBe(403);
    expect(await errorOf(res)).toBe("forbidden-origin");
    expect(d.fetch).not.toHaveBeenCalled();
  });

  it("rejects a foreign Origin when sec-fetch-site is absent", async () => {
    const res = await handlePhotoRequest(req(IMG, { origin: "https://evil.test" }), deps());
    expect(res.status).toBe(403);
  });

  it("accepts matching Origin when sec-fetch-site is absent", async () => {
    const res = await handlePhotoRequest(req(IMG, { origin: APP }), deps());
    expect(res.status).not.toBe(403);
  });

  it("rejects non-http schemes", async () => {
    for (const bad of ["file:///etc/passwd", "ftp://x", "javascript:1"]) {
      const d = deps();
      const res = await handlePhotoRequest(req(bad), d);
      expect(res.status).toBe(400);
      expect(await errorOf(res)).toBe("bad-url");
      expect(d.fetch).not.toHaveBeenCalled();
    }
  });

  it("rejects a missing or unparseable url", async () => {
    for (const r of [req(null), req("not a url")]) {
      const res = await handlePhotoRequest(r, deps());
      expect(res.status).toBe(400);
      expect(await errorOf(res)).toBe("bad-url");
    }
  });

  it("rejects private IP literal", async () => {
    for (const u of ["http://127.0.0.1/a.jpg", "http://[::1]/a.jpg", "http://2130706433/a.jpg", "http://localhost/a.jpg"]) {
      const d = deps();
      const res = await handlePhotoRequest(req(u), d);
      expect(res.status).toBe(403);
      expect(await errorOf(res)).toBe("private-address");
      expect(d.fetch).not.toHaveBeenCalled();
      expect(d.resolve).not.toHaveBeenCalled();
    }
  });

  it("allows a public IP literal without DNS", async () => {
    const d = deps();
    const res = await handlePhotoRequest(req("http://8.8.8.8/a.jpg"), d);
    expect(res.status).toBe(200);
    expect(d.resolve).not.toHaveBeenCalled();
  });

  it("rejects hostname resolving privately", async () => {
    const d = deps({ resolve: vi.fn(async () => ["142.250.1.1", "10.0.0.5"]) });
    const res = await handlePhotoRequest(req(IMG), d);
    expect(res.status).toBe(403);
    expect(await errorOf(res)).toBe("private-address");
    expect(d.fetch).not.toHaveBeenCalled();
  });

  it("treats empty or failing DNS as unresolvable", async () => {
    for (const resolve of [vi.fn(async () => []), vi.fn(async () => { throw new Error("doh down"); })]) {
      const d = deps({ resolve });
      const res = await handlePhotoRequest(req(IMG), d);
      expect(res.status).toBe(502);
      expect(await errorOf(res)).toBe("unresolvable");
      expect(d.fetch).not.toHaveBeenCalled();
    }
  });

  it("checks every redirect hop", async () => {
    const d = deps({
      fetch: vi.fn(async () => new Response(null, { status: 302, headers: { location: "http://169.254.169.254/x" } })) as unknown as typeof fetch,
    });
    const res = await handlePhotoRequest(req(IMG), d);
    expect(res.status).toBe(403);
    expect(await errorOf(res)).toBe("private-address");
    expect(d.fetch).toHaveBeenCalledTimes(1);
    expect(d.fetch.mock.calls[0][1]).toMatchObject({ redirect: "manual" });
  });

  it("follows a safe redirect, resolving relative locations", async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 301, headers: { location: "/b.jpg" } }))
      .mockResolvedValueOnce(imageResponse());
    const res = await handlePhotoRequest(req(IMG), deps({ fetch: fetchFn as unknown as typeof fetch }));
    expect(res.status).toBe(200);
    expect(fetchFn.mock.calls[1][0]).toBe("https://photos.example.com/b.jpg");
  });

  it("stops after 5 redirects", async () => {
    const d = deps({
      fetch: vi.fn(async () => new Response(null, { status: 302, headers: { location: "https://photos.example.com/next" } })) as unknown as typeof fetch,
    });
    const res = await handlePhotoRequest(req(IMG), d);
    expect(res.status).toBe(502);
    expect(await errorOf(res)).toBe("too-many-redirects");
    expect(d.fetch).toHaveBeenCalledTimes(6);
  });

  it("maps upstream failures to 502", async () => {
    const d = deps({ fetch: vi.fn(async () => new Response("no", { status: 404 })) as unknown as typeof fetch });
    const res = await handlePhotoRequest(req(IMG), d);
    expect(res.status).toBe(502);
    expect(await errorOf(res)).toBe("upstream-404");
  });

  it("rejects non-image content", async () => {
    const d = deps({ fetch: vi.fn(async () => new Response("<html>", { headers: { "content-type": "text/html" } })) as unknown as typeof fetch });
    const res = await handlePhotoRequest(req(IMG), d);
    expect(res.status).toBe(415);
    expect(await errorOf(res)).toBe("not-image");
  });

  it("rejects image types other than the raster allow-list, including SVG", async () => {
    for (const type of ["image/svg+xml", "image/gif", "image/x-icon", "image/svg+xml; charset=utf-8", "image/"]) {
      const d = deps({ fetch: vi.fn(async () => imageResponse("<svg/>", { "content-type": type })) as unknown as typeof fetch });
      const res = await handlePhotoRequest(req(IMG), d);
      expect(res.status, type).toBe(415);
      expect(await errorOf(res)).toBe("not-image");
    }
  });

  it("accepts each allowed type case-insensitively and ignores parameters", async () => {
    const cases: Array<[string, string]> = [
      ["image/jpeg", "image/jpeg"],
      ["image/png", "image/png"],
      ["image/webp", "image/webp"],
      ["image/heic", "image/heic"],
      ["image/heif", "image/heif"],
      ["IMAGE/JPEG", "image/jpeg"],
      ["image/jpeg; charset=binary", "image/jpeg"],
      [" Image/PNG ;foo=bar", "image/png"],
    ];
    for (const [sent, served] of cases) {
      const d = deps({ fetch: vi.fn(async () => imageResponse(new Uint8Array([1]), { "content-type": sent })) as unknown as typeof fetch });
      const res = await handlePhotoRequest(req(IMG), d);
      expect(res.status, sent).toBe(200);
      expect(res.headers.get("content-type"), sent).toBe(served);
    }
  });

  it("serves 200 responses with nosniff and a sandboxing CSP", async () => {
    const res = await handlePhotoRequest(req(IMG), deps());
    expect(res.status).toBe(200);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
  });

  it("rejects declared oversize", async () => {
    const d = deps({
      maxBytes: 10,
      fetch: vi.fn(async () => imageResponse("x", { "content-length": "11" })) as unknown as typeof fetch,
    });
    const res = await handlePhotoRequest(req(IMG), d);
    expect(res.status).toBe(413);
    expect(await errorOf(res)).toBe("too-large");
  });

  it("aborts undeclared oversize while streaming", async () => {
    const d = deps({
      maxBytes: 10,
      fetch: vi.fn(async () => imageResponse(new Uint8Array(20))) as unknown as typeof fetch,
    });
    const res = await handlePhotoRequest(req(IMG), d);
    await expect(res.arrayBuffer()).rejects.toThrow();
  });

  it("streams image with passthrough headers", async () => {
    const bytes = new Uint8Array([9, 8, 7, 6, 5]);
    const d = deps({
      fetch: vi.fn(async () =>
        imageResponse(bytes, { "content-disposition": 'inline; filename="a.jpg"', "content-length": "5", "set-cookie": "s=1" }),
      ) as unknown as typeof fetch,
    });
    const res = await handlePhotoRequest(req(IMG), d);
    expect(res.status).toBe(200);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(bytes);
    expect(res.headers.get("content-type")).toBe("image/jpeg");
    expect(res.headers.get("content-disposition")).toBe('inline; filename="a.jpg"');
    expect(res.headers.get("content-length")).toBe("5");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  it("sends no credentials upstream", async () => {
    const d = deps();
    await handlePhotoRequest(
      req(IMG, { "sec-fetch-site": "same-origin", cookie: "sid=1", authorization: "Bearer x" }),
      d,
    );
    const init = d.fetch.mock.calls[0][1] as RequestInit;
    const sent = new Headers(init.headers);
    expect(sent.get("cookie")).toBeNull();
    expect(sent.get("authorization")).toBeNull();
    expect(init.redirect).toBe("manual");
  });
});
