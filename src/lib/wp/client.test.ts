import { describe, expect, it } from "vitest";
import { basicAuthHeader } from "./auth";
import { createWpClient, editLink } from "./client";
import { WpError, type NewPost } from "./types";

const PASSWORD = "abcd EFGH 1234 ijkl";
const conn = {
  restRoot: "https://example.com/wp-json/",
  username: "dean",
  appPassword: PASSWORD,
};

interface Call {
  url: string;
  init: RequestInit;
  headers: Headers;
}

type Reply = Response | Error | ((call: Call) => Response);

function json(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

function fakeFetch(...replies: Reply[]) {
  const calls: Call[] = [];
  const fn = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const call: Call = {
      url: String(input),
      init,
      headers: new Headers(init.headers),
    };
    calls.push(call);
    const reply = replies[Math.min(calls.length - 1, replies.length - 1)];
    if (reply instanceof Error) throw reply;
    return typeof reply === "function" ? reply(call) : reply.clone();
  }) as typeof fetch;
  return { fn, calls };
}

async function failure(p: Promise<unknown>): Promise<WpError> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(WpError);
    return e as WpError;
  }
  throw new Error("expected rejection");
}

describe("request basics", () => {
  it("sends Basic auth, omits credentials, and never puts the password in a URL", async () => {
    const { fn, calls } = fakeFetch(
      json({ id: 1, name: "Dean" }),
      json([], 200, { "x-wp-totalpages": "1" }),
      json({ id: 5, name: "a" }, 201),
      json({ id: 9, source_url: "u" }, 201),
      json({ id: 9, source_url: "u" }),
      json({ id: 3, link: "l", status: "publish" }, 201),
    );
    const api = createWpClient(conn, fn);
    await api.me();
    await api.listTags();
    await api.createTag("a");
    await api.uploadMedia(new Uint8Array([1]), "a.jpg", "image/jpeg");
    await api.updateMedia(9, { caption: "c" });
    await api.createPost({
      title: "t",
      content: "c",
      format: "image",
      featured_media: 9,
      tags: [],
      date_gmt: "2026-01-01T00:00:00",
      status: "publish",
    });
    expect(calls).toHaveLength(6);
    for (const c of calls) {
      expect(c.headers.get("authorization")).toBe(
        basicAuthHeader("dean", PASSWORD),
      );
      expect(c.init.credentials).toBe("omit");
      expect(c.url).not.toContain(PASSWORD);
      expect(decodeURIComponent(c.url)).not.toContain(PASSWORD);
    }
  });

  it("works against a ?rest_route= root", async () => {
    const { fn, calls } = fakeFetch(json({ id: 1, name: "Dean" }));
    const api = createWpClient(
      { ...conn, restRoot: "https://example.com/?rest_route=/" },
      fn,
    );
    await api.me();
    expect(calls[0].url).toBe(
      "https://example.com/?rest_route=%2Fwp%2Fv2%2Fusers%2Fme&context=edit",
    );
  });
});

describe("me", () => {
  it("hits users/me with context=edit", async () => {
    const { fn, calls } = fakeFetch(json({ id: 4, name: "Dean", extra: true }));
    const me = await createWpClient(conn, fn).me();
    expect(calls[0].url).toBe(
      "https://example.com/wp-json/wp/v2/users/me?context=edit",
    );
    expect(calls[0].init.method).toBe("GET");
    expect(me).toEqual({ id: 4, name: "Dean" });
  });

  it("maps a 401 to WpError with the WordPress code", async () => {
    const { fn } = fakeFetch(
      json(
        { code: "incorrect_password", message: "Nope.", data: { status: 401 } },
        401,
      ),
    );
    const err = await failure(createWpClient(conn, fn).me());
    expect(err.status).toBe(401);
    expect(err.code).toBe("incorrect_password");
    expect(err.message).toBe("Nope.");
  });

  it("rejects a response without a numeric id", async () => {
    const { fn } = fakeFetch(json({ name: "Dean" }));
    const err = await failure(createWpClient(conn, fn).me());
    expect(err.status).toBe(0);
    expect(err.code).toBe("invalid_response");
  });
});

describe("errors", () => {
  it("uses http_<status> and a generic message when the body is not JSON", async () => {
    const { fn } = fakeFetch(
      new Response("<html>Bad gateway</html>", { status: 502 }),
    );
    const err = await failure(createWpClient(conn, fn).me());
    expect(err.status).toBe(502);
    expect(err.code).toBe("http_502");
    expect(err.message).not.toContain("<html>");
    expect(err.message.length).toBeGreaterThan(0);
  });

  it("uses http_<status> when JSON lacks code/message", async () => {
    const { fn } = fakeFetch(json({ oops: 1 }, 500));
    const err = await failure(createWpClient(conn, fn).me());
    expect(err.code).toBe("http_500");
  });

  it("maps a thrown fetch to status 0 network_error without leaking the password", async () => {
    const { fn } = fakeFetch(new TypeError(`Failed to fetch ${PASSWORD}`));
    const err = await failure(createWpClient(conn, fn).me());
    expect(err.status).toBe(0);
    expect(err.code).toBe("network_error");
    expect(err.message).not.toContain(PASSWORD);
  });

  it("treats a 2xx with a non-JSON body as invalid_response", async () => {
    const { fn } = fakeFetch(new Response("<html>", { status: 200 }));
    const err = await failure(createWpClient(conn, fn).me());
    expect(err.status).toBe(0);
    expect(err.code).toBe("invalid_response");
  });
});

describe("listTags", () => {
  it("fetches pages of 100 until x-wp-totalpages and concatenates", async () => {
    const { fn, calls } = fakeFetch(
      json([{ id: 1, name: "a", count: 3 }], 200, { "x-wp-totalpages": "3" }),
      json([{ id: 2, name: "b" }], 200, { "x-wp-totalpages": "3" }),
      json([{ id: 3, name: "c" }], 200, { "x-wp-totalpages": "3" }),
    );
    const tags = await createWpClient(conn, fn).listTags();
    expect(tags).toEqual([
      { id: 1, name: "a" },
      { id: 2, name: "b" },
      { id: 3, name: "c" },
    ]);
    expect(calls.map((c) => c.url)).toEqual([
      "https://example.com/wp-json/wp/v2/tags?per_page=100&page=1",
      "https://example.com/wp-json/wp/v2/tags?per_page=100&page=2",
      "https://example.com/wp-json/wp/v2/tags?per_page=100&page=3",
    ]);
  });

  it("stops after the first page when the header is missing", async () => {
    const { fn, calls } = fakeFetch(json([{ id: 1, name: "a" }]));
    const tags = await createWpClient(conn, fn).listTags();
    expect(tags).toEqual([{ id: 1, name: "a" }]);
    expect(calls).toHaveLength(1);
  });

  it("rejects a non-array body or malformed tag", async () => {
    const a = fakeFetch(json({ id: 1 }));
    expect((await failure(createWpClient(conn, a.fn).listTags())).code).toBe(
      "invalid_response",
    );
    const b = fakeFetch(json([{ id: "1", name: "a" }]));
    expect((await failure(createWpClient(conn, b.fn).listTags())).code).toBe(
      "invalid_response",
    );
  });
});

describe("createTag", () => {
  it("POSTs the name and returns id and name", async () => {
    const { fn, calls } = fakeFetch(
      json({ id: 12, name: "beach", slug: "beach" }, 201),
    );
    const tag = await createWpClient(conn, fn).createTag("beach");
    expect(calls[0].url).toBe("https://example.com/wp-json/wp/v2/tags");
    expect(calls[0].init.method).toBe("POST");
    expect(calls[0].headers.get("content-type")).toBe("application/json");
    expect(JSON.parse(calls[0].init.body as string)).toEqual({ name: "beach" });
    expect(tag).toEqual({ id: 12, name: "beach" });
  });

  it("returns the existing tag on term_exists", async () => {
    const { fn } = fakeFetch(
      json(
        {
          code: "term_exists",
          message: "exists",
          data: { status: 400, term_id: 7 },
        },
        400,
      ),
    );
    expect(await createWpClient(conn, fn).createTag("beach")).toEqual({
      id: 7,
      name: "beach",
    });
  });

  it("throws WpError for other 400s, and for term_exists without a term_id", async () => {
    const a = fakeFetch(
      json({ code: "rest_invalid_param", message: "bad", data: {} }, 400),
    );
    const e1 = await failure(createWpClient(conn, a.fn).createTag("x"));
    expect(e1.status).toBe(400);
    expect(e1.code).toBe("rest_invalid_param");
    const b = fakeFetch(
      json({ code: "term_exists", message: "exists", data: {} }, 400),
    );
    const e2 = await failure(createWpClient(conn, b.fn).createTag("x"));
    expect(e2.code).toBe("term_exists");
  });
});

describe("uploadMedia", () => {
  const ok = () =>
    json({ id: 9, source_url: "https://example.com/a.jpg" }, 201);

  it("POSTs raw bytes with content-type and content-disposition", async () => {
    const { fn, calls } = fakeFetch(ok());
    const bytes = new Uint8Array([1, 2, 3]);
    const media = await createWpClient(conn, fn).uploadMedia(
      bytes,
      "beach day.jpg",
      "image/jpeg",
    );
    expect(calls[0].url).toBe("https://example.com/wp-json/wp/v2/media");
    expect(calls[0].init.method).toBe("POST");
    expect(calls[0].init.body).toBe(bytes);
    expect(calls[0].headers.get("content-type")).toBe("image/jpeg");
    expect(calls[0].headers.get("content-disposition")).toBe(
      'attachment; filename="beach day.jpg"',
    );
    expect(media.id).toBe(9);
  });

  it("adds RFC 5987 filename* and an ASCII fallback keeping the extension for non-ASCII names", async () => {
    const { fn, calls } = fakeFetch(ok());
    await createWpClient(conn, fn).uploadMedia(
      new Uint8Array(),
      "café ☕.jpg",
      "image/jpeg",
    );
    const cd = calls[0].headers.get("content-disposition")!;
    // Header values must be ByteString-safe.
    expect(/^[\x20-\x7e]*$/.test(cd)).toBe(true);
    expect(cd).toBe(
      `attachment; filename="caf_ _.jpg"; filename*=UTF-8''caf%C3%A9%20%E2%98%95.jpg`,
    );
  });

  it("keeps the extension when the whole stem is non-ASCII", async () => {
    const { fn, calls } = fakeFetch(ok());
    await createWpClient(conn, fn).uploadMedia(
      new Uint8Array(),
      "写真.webp",
      "image/webp",
    );
    const cd = calls[0].headers.get("content-disposition")!;
    expect(cd).toContain('filename="__.webp"');
    expect(cd).toContain("filename*=UTF-8''%E5%86%99%E7%9C%9F.webp");
  });

  it("escapes quotes, backslashes and control characters in the ASCII filename", async () => {
    const { fn, calls } = fakeFetch(ok());
    await createWpClient(conn, fn).uploadMedia(
      new Uint8Array(),
      'a"b\\c\r\nd.png',
      "image/png",
    );
    const cd = calls[0].headers.get("content-disposition")!;
    expect(cd).toBe(
      "attachment; filename=\"a_b_c__d.png\"; filename*=UTF-8''a%22b%5Cc%0D%0Ad.png",
    );
  });

  it("rejects a response without source_url", async () => {
    const { fn } = fakeFetch(json({ id: 9 }, 201));
    const err = await failure(
      createWpClient(conn, fn).uploadMedia(
        new Uint8Array(),
        "a.jpg",
        "image/jpeg",
      ),
    );
    expect(err.code).toBe("invalid_response");
  });
});

describe("updateMedia", () => {
  it("POSTs the patch as JSON to media/<id>", async () => {
    const { fn, calls } = fakeFetch(
      json({ id: 9, source_url: "u", media_details: { sizes: {} } }),
    );
    const patch = { caption: "c", alt_text: "a", post: 3 };
    const m = await createWpClient(conn, fn).updateMedia(9, patch);
    expect(calls[0].url).toBe("https://example.com/wp-json/wp/v2/media/9");
    expect(calls[0].init.method).toBe("POST");
    expect(JSON.parse(calls[0].init.body as string)).toEqual(patch);
    expect(m.id).toBe(9);
  });
});

describe("createPost", () => {
  const post: NewPost = {
    title: "Day one",
    content: "<!-- wp:image /-->",
    format: "gallery",
    featured_media: 9,
    tags: [1, 7],
    date_gmt: "2026-10-24T08:00:00",
    status: "publish",
  };

  it("POSTs JSON exactly equal to the NewPost and returns the post", async () => {
    const { fn, calls } = fakeFetch(
      json(
        {
          id: 30,
          link: "https://example.com/day-one/",
          status: "publish",
          extra: 1,
        },
        201,
      ),
    );
    const res = await createWpClient(conn, fn).createPost(post);
    expect(calls[0].url).toBe("https://example.com/wp-json/wp/v2/posts");
    expect(calls[0].init.method).toBe("POST");
    expect(calls[0].headers.get("content-type")).toBe("application/json");
    expect(JSON.parse(calls[0].init.body as string)).toEqual(post);
    expect(res).toEqual({
      id: 30,
      link: "https://example.com/day-one/",
      status: "publish",
    });
  });

  it("rejects a response without link", async () => {
    const { fn } = fakeFetch(json({ id: 30, status: "publish" }, 201));
    expect(
      (await failure(createWpClient(conn, fn).createPost(post))).code,
    ).toBe("invalid_response");
  });
});

describe("editLink", () => {
  it("builds the wp-admin edit URL", () => {
    expect(editLink("https://example.com", 12)).toBe(
      "https://example.com/wp-admin/post.php?post=12&action=edit",
    );
    expect(editLink("https://example.com/blog/", 12)).toBe(
      "https://example.com/blog/wp-admin/post.php?post=12&action=edit",
    );
  });
});
