import { describe, expect, test } from "vitest";
import edited from "../../../tests/fixtures/drops/chrome-edited.json";
import unedited from "../../../tests/fixtures/drops/chrome-unedited.json";
import link from "../../../tests/fixtures/drops/chrome-link.json";
import { isGooglePhotoUrl } from "./google";
import { parseDrop, type DataTransferLike, type DropItem } from "./parse-drop";

interface Fixture {
  types: string[];
  data: Record<string, string>;
  files: { name: string; type: string; size: number }[];
  expected: ({ kind: "file"; name: string } | { kind: "rejected"; reason: string })[];
}

function fromFixture(f: Fixture): DataTransferLike {
  return {
    types: f.types,
    getData: (type) => f.data[type] ?? "",
    files: f.files.map((x) => new File([new Uint8Array(x.size)], x.name, { type: x.type })),
  };
}

function fake(data: Record<string, string>, files: File[] = []): DataTransferLike {
  return {
    types: [...Object.keys(data), ...(files.length ? ["Files"] : [])],
    getData: (type) => data[type] ?? "",
    files,
  };
}

const jpg = (name: string) => new File([new Uint8Array(4)], name, { type: "image/jpeg" });
const html = (src: string) => `<meta charset="utf-8"><img src="${src}">`;
const GOOGLE = "https://photos.fife.usercontent.google.com/pw/FAKE=w10";

describe("isGooglePhotoUrl", () => {
  test.each([
    "https://photos.fife.usercontent.google.com/pw/FAKE=w1324-h1256-s-no-gm?authuser=0",
    "https://lh3.googleusercontent.com/pw/FAKE=w10",
    "https://usercontent.google.com/x",
  ])("true for %s", (url) => expect(isGooglePhotoUrl(url)).toBe(true));

  test.each([
    "https://photos.google.com/photo/x",
    "https://example.com/a.jpg",
    "https://evil.com/?x=googleusercontent.com",
    "https://googleusercontent.com.evil.com/",
    "https://googleusercontent.com/",
    "https://evilusercontent.google.com/",
    "not a url",
  ])("false for %s", (url) => expect(isGooglePhotoUrl(url)).toBe(false));
});

describe("parseDrop with recorded Chrome fixtures", () => {
  test.each([
    ["chrome-edited", edited],
    ["chrome-unedited", unedited],
    ["chrome-link", link],
  ] as [string, Fixture][])("%s", (_label, f) => {
    const items = parseDrop(fromFixture(f));
    const summary = items.map((i) =>
      i.kind === "file" ? { kind: "file", name: i.file.name } : i.kind === "rejected" ? i : { kind: "url", url: i.url },
    );
    expect(summary).toEqual(f.expected);
  });
});

describe("parseDrop", () => {
  test("google image URL without a file is rejected", () => {
    expect(parseDrop(fake({ "text/html": html(GOOGLE) }))).toEqual([{ kind: "rejected", reason: "google-needs-file" }]);
  });

  test("files take precedence", () => {
    const files = [jpg("a.jpg"), jpg("b.jpg")];
    const items = parseDrop(fake({ "text/html": html("https://example.com/a.jpg") }, files));
    expect(items).toEqual([
      { kind: "file", file: files[0] },
      { kind: "file", file: files[1] },
    ]);
  });

  test("web image without file", () => {
    expect(parseDrop(fake({ "text/html": html("https://example.com/a.jpg") }))).toEqual([
      { kind: "url", url: "https://example.com/a.jpg" },
    ]);
  });

  test("blob and data URLs are rejected", () => {
    expect(parseDrop(fake({ "text/html": html("blob:https://x/123") }))).toEqual([{ kind: "rejected", reason: "blob-url" }]);
    expect(parseDrop(fake({ "text/html": html("data:image/png;base64,AAAA") }))).toEqual([
      { kind: "rejected", reason: "blob-url" },
    ]);
  });

  test("page link without an image is rejected", () => {
    const items = parseDrop(
      fake({ "text/uri-list": "https://example.com/article", "text/html": '<a href="https://example.com/article">x</a>' }),
    );
    expect(items).toEqual([{ kind: "rejected", reason: "not-image" }]);
  });

  test("uri-list with an image extension becomes a url item, skipping comments", () => {
    const items = parseDrop(fake({ "text/uri-list": "# comment\r\nhttps://example.com/p.PNG?x=1\r\nhttps://example.com/page" }));
    expect(items).toEqual([{ kind: "url", url: "https://example.com/p.PNG?x=1" }]);
  });

  test("duplicates collapse", () => {
    const url = "https://example.com/a.jpg";
    expect(parseDrop(fake({ "text/uri-list": url, "text/html": html(url) }))).toEqual([{ kind: "url", url }]);
  });

  test("relative img src is ignored", () => {
    const items = parseDrop(
      fake({ "text/html": '<img src="/a.jpg"><img src="a.jpg"><img src="//cdn.example.com/a.jpg"><img src="https://example.com/ok.jpg">' }),
    );
    expect(items).toEqual([{ kind: "url", url: "https://example.com/ok.jpg" }]);
  });

  test("html with only relative img src and no uri-list yields nothing", () => {
    expect(parseDrop(fake({ "text/html": '<img src="a.jpg">' }))).toEqual([]);
  });

  test("relative img src with a page uri-list is not-image", () => {
    expect(parseDrop(fake({ "text/uri-list": "https://example.com/p", "text/html": '<img src="a.jpg">' }))).toEqual([
      { kind: "rejected", reason: "not-image" },
    ]);
  });

  test("non-http schemes are ignored", () => {
    const items = parseDrop(fake({ "text/html": '<img src="javascript:alert(1)"><img src="ftp://x/a.jpg">' }));
    expect(items).toEqual([]);
  });

  test("multiple images keep order", () => {
    const items: DropItem[] = parseDrop(
      fake({ "text/html": '<img src="https://a.test/1.jpg"><img src="https://a.test/2.jpg">' }),
    );
    expect(items.map((i) => (i.kind === "url" ? i.url : i.kind))).toEqual(["https://a.test/1.jpg", "https://a.test/2.jpg"]);
  });

  test("empty drop yields nothing", () => {
    expect(parseDrop(fake({}))).toEqual([]);
  });
});
