import { afterEach, describe, expect, test, vi } from "vitest";
import { filenameFromContentDisposition, loadPhoto, PhotoLoadError } from "./load-photo";

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1]);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);
const HEIC = new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63]);
const TEXT = new TextEncoder().encode("<html>nope</html>");

function respond(bytes: Uint8Array<ArrayBuffer>, headers: Record<string, string> = {}, status = 200): typeof fetch {
  return vi.fn(async () => new Response(status === 200 ? bytes : "{}", { status, headers })) as unknown as typeof fetch;
}

// jsdom's File has no arrayBuffer(); browsers do, so the tests add it.
function makeFile(bytes: Uint8Array<ArrayBuffer>, name: string, type = ""): File {
  const file = new File([bytes], name, { type });
  Object.defineProperty(file, "arrayBuffer", {
    value: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  });
  return file;
}

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (e) {
    expect(e).toBeInstanceOf(PhotoLoadError);
    return (e as PhotoLoadError).code;
  }
  throw new Error("expected loadPhoto to reject");
}

afterEach(() => {
  vi.useRealTimers();
});

describe("filenameFromContentDisposition", () => {
  test("returns null for missing or nameless headers", () => {
    expect(filenameFromContentDisposition(null)).toBeNull();
    expect(filenameFromContentDisposition("inline")).toBeNull();
  });

  test("reads a quoted filename", () => {
    expect(filenameFromContentDisposition('attachment; filename="PXL_1.jpg"')).toBe("PXL_1.jpg");
  });

  test("reads an unquoted filename", () => {
    expect(filenameFromContentDisposition("attachment; filename=PXL_1.jpg")).toBe("PXL_1.jpg");
  });

  test("reads an RFC 5987 filename*", () => {
    expect(filenameFromContentDisposition("attachment; filename*=UTF-8''caf%C3%A9%20au%20lait.jpg")).toBe(
      "café au lait.jpg",
    );
  });

  test("filename* wins over filename regardless of order", () => {
    expect(filenameFromContentDisposition("attachment; filename=\"fallback.jpg\"; filename*=UTF-8''real.jpg")).toBe(
      "real.jpg",
    );
    expect(filenameFromContentDisposition("attachment; filename*=UTF-8''real.jpg; filename=\"fallback.jpg\"")).toBe(
      "real.jpg",
    );
  });

  test("keeps semicolons inside a quoted filename", () => {
    expect(filenameFromContentDisposition('attachment; filename="a;b.jpg"')).toBe("a;b.jpg");
  });

  test("falls back to filename when filename* is malformed", () => {
    expect(filenameFromContentDisposition("attachment; filename*=UTF-8''%E0%A4%A.jpg; filename=\"ok.jpg\"")).toBe(
      "ok.jpg",
    );
  });
});

describe("loadPhoto from a URL", () => {
  test("requests the same-origin proxy with no headers or foreign credentials", async () => {
    const fetchFn = respond(JPEG);
    await loadPhoto({ kind: "url", url: "https://example.com/a b.jpg?x=1&y=2" }, fetchFn);
    const mock = vi.mocked(fetchFn);
    expect(mock).toHaveBeenCalledTimes(1);
    const [input, init] = mock.mock.calls[0];
    expect(input).toBe("/api/photo?url=" + encodeURIComponent("https://example.com/a b.jpg?x=1&y=2"));
    expect(init?.headers).toBeUndefined();
    expect([undefined, "same-origin"]).toContain(init?.credentials);
  });

  test("returns bytes and the sniffed mime", async () => {
    const photo = await loadPhoto({ kind: "url", url: "https://example.com/a.png" }, respond(PNG));
    expect(photo.mime).toBe("image/png");
    expect(Array.from(photo.bytes)).toEqual(Array.from(PNG));
  });

  test("ignores the response content-type and trusts the bytes", async () => {
    const photo = await loadPhoto(
      { kind: "url", url: "https://example.com/a.jpg" },
      respond(WEBP, { "content-type": "image/jpeg" }),
    );
    expect(photo.mime).toBe("image/webp");
    expect(photo.filename).toBe("a.webp");
  });

  test("prefers a quoted content-disposition filename", async () => {
    const photo = await loadPhoto(
      { kind: "url", url: "https://example.com/other.jpg" },
      respond(JPEG, { "content-disposition": 'attachment; filename="PXL_1.jpg"' }),
    );
    expect(photo.filename).toBe("PXL_1.jpg");
  });

  test("prefers an RFC 5987 content-disposition filename", async () => {
    const photo = await loadPhoto(
      { kind: "url", url: "https://example.com/other.jpg" },
      respond(JPEG, { "content-disposition": "attachment; filename*=UTF-8''Sunset%20%E2%98%80.jpg" }),
    );
    expect(photo.filename).toBe("Sunset ☀.jpg");
  });

  test("falls back to the URL path's last segment, percent-decoded", async () => {
    const photo = await loadPhoto({ kind: "url", url: "https://example.com/a/b/My%20Photo.JPG?size=large" }, respond(JPEG));
    expect(photo.filename).toBe("My Photo.JPG");
  });

  test("ignores a URL segment without an image extension and uses a timestamp name", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 9, 24, 8, 5, 9));
    const photo = await loadPhoto({ kind: "url", url: "https://lh3.googleusercontent.com/pw/AP1Gcz=w2400" }, respond(JPEG));
    expect(photo.filename).toBe("photo-20261024-080509.jpg");
  });

  test("uses a timestamp name when the URL has no path", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 0, 2, 13, 14, 15));
    const photo = await loadPhoto({ kind: "url", url: "https://example.com/" }, respond(PNG));
    expect(photo.filename).toBe("photo-20260102-131415.png");
  });

  test("corrects a wrong extension to match the sniffed type", async () => {
    const fromUrl = await loadPhoto({ kind: "url", url: "https://example.com/pic.png" }, respond(JPEG));
    expect(fromUrl.filename).toBe("pic.jpg");
    const fromHeader = await loadPhoto(
      { kind: "url", url: "https://example.com/x" },
      respond(WEBP, { "content-disposition": 'attachment; filename="pic.jpg"' }),
    );
    expect(fromHeader.filename).toBe("pic.webp");
  });

  test("appends the extension when the header name has none", async () => {
    const photo = await loadPhoto(
      { kind: "url", url: "https://example.com/x" },
      respond(PNG, { "content-disposition": 'attachment; filename="holiday"' }),
    );
    expect(photo.filename).toBe("holiday.png");
  });

  test("keeps .jpeg on a JPEG", async () => {
    const photo = await loadPhoto({ kind: "url", url: "https://example.com/pic.jpeg" }, respond(JPEG));
    expect(photo.filename).toBe("pic.jpeg");
  });

  test("strips path separators and control characters from the name", async () => {
    const photo = await loadPhoto(
      { kind: "url", url: "https://example.com/x" },
      respond(JPEG, { "content-disposition": "attachment; filename*=UTF-8''..%2F..%5Cev%00il%0A.jpg" }),
    );
    expect(photo.filename).toBe("....evil.jpg");
    expect(photo.filename).not.toMatch(/[\\/\u0000-\u001f\u007f]/);
  });

  test("falls back to a timestamp name when sanitizing leaves nothing", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 9, 24, 8, 5, 9));
    const photo = await loadPhoto(
      { kind: "url", url: "https://example.com/x" },
      respond(JPEG, { "content-disposition": "attachment; filename*=UTF-8''%2F%2F" }),
    );
    expect(photo.filename).toBe("photo-20261024-080509.jpg");
  });

  test("rejects HEIC bytes with code heic", async () => {
    expect(await codeOf(loadPhoto({ kind: "url", url: "https://example.com/a.heic" }, respond(HEIC)))).toBe("heic");
  });

  test("rejects non-image bytes with code not-image", async () => {
    expect(await codeOf(loadPhoto({ kind: "url", url: "https://example.com/a.jpg" }, respond(TEXT)))).toBe("not-image");
  });

  test.each([
    [413, "too-large"],
    [403, "blocked"],
    [415, "not-image"],
    [400, "fetch-failed"],
    [404, "fetch-failed"],
    [500, "fetch-failed"],
    [502, "fetch-failed"],
  ])("maps status %i to %s", async (status, code) => {
    expect(await codeOf(loadPhoto({ kind: "url", url: "https://example.com/a.jpg" }, respond(JPEG, {}, status)))).toBe(code);
  });

  test("maps a thrown fetch to fetch-failed", async () => {
    const fetchFn = vi.fn(async () => {
      throw new TypeError("network down");
    }) as unknown as typeof fetch;
    expect(await codeOf(loadPhoto({ kind: "url", url: "https://example.com/a.jpg" }, fetchFn))).toBe("fetch-failed");
  });

  test("maps a body read failure to fetch-failed", async () => {
    const fetchFn = vi.fn(async () => ({
      ok: true,
      status: 200,
      headers: new Headers(),
      arrayBuffer: async () => {
        throw new TypeError("terminated");
      },
    })) as unknown as typeof fetch;
    expect(await codeOf(loadPhoto({ kind: "url", url: "https://example.com/a.jpg" }, fetchFn))).toBe("fetch-failed");
  });
});

describe("loadPhoto from a file", () => {
  test("reads the bytes, sniffs the type and keeps the file name", async () => {
    const fetchFn = respond(JPEG);
    const file = makeFile(JPEG, "IMG_0001.jpg", "image/jpeg");
    const photo = await loadPhoto({ kind: "file", file }, fetchFn);
    expect(photo.mime).toBe("image/jpeg");
    expect(photo.filename).toBe("IMG_0001.jpg");
    expect(Array.from(photo.bytes)).toEqual(Array.from(JPEG));
    expect(fetchFn).not.toHaveBeenCalled();
  });

  test("corrects the extension of a file to match its bytes", async () => {
    const photo = await loadPhoto({ kind: "file", file: makeFile(PNG, "scan.jpg") });
    expect(photo.filename).toBe("scan.png");
  });

  test("uses a timestamp name for an unnamed file", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 9, 24, 8, 5, 9));
    const photo = await loadPhoto({ kind: "file", file: makeFile(WEBP, "") });
    expect(photo.filename).toBe("photo-20261024-080509.webp");
  });

  test("rejects HEIC files with code heic", async () => {
    expect(await codeOf(loadPhoto({ kind: "file", file: makeFile(HEIC, "IMG_1.HEIC") }))).toBe("heic");
  });

  test("rejects non-image files with code not-image", async () => {
    expect(await codeOf(loadPhoto({ kind: "file", file: makeFile(TEXT, "notes.jpg") }))).toBe("not-image");
  });
});
