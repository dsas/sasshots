// @vitest-environment node
import { describe, expect, test } from "vitest";
import { InvalidImageError } from "./errors";
import { InvalidJpegError } from "./jpeg";
import { stripMetadata } from "./index";
import { stripPng } from "./png";
import { stripWebp } from "./webp";
import { fixture } from "./test-helpers";

const PNG_SIGNATURE = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
const ascii = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));
const u32be = (n: number) => Uint8Array.of(n >>> 24, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff);
const u32le = (n: number) => Uint8Array.of(n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, n >>> 24);
const readU32be = (b: Uint8Array, p: number) => ((b[p] << 24) | (b[p + 1] << 16) | (b[p + 2] << 8) | b[p + 3]) >>> 0;
const readU32le = (b: Uint8Array, p: number) => ((b[p + 3] << 24) | (b[p + 2] << 16) | (b[p + 1] << 8) | b[p]) >>> 0;
const text = (b: Uint8Array, p: number, n: number) => String.fromCharCode(...b.subarray(p, p + n));

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

// --- PNG helpers --------------------------------------------------------

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

/** CRC-32 as PNG defines it, computed independently of the code under test. */
function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

interface PngChunk {
  type: string;
  /** Bytes from the length field through the CRC. */
  raw: Uint8Array;
  crcOk: boolean;
}

function pngChunks(bytes: Uint8Array): PngChunk[] {
  const chunks: PngChunk[] = [];
  let pos = 8;
  while (pos + 12 <= bytes.length) {
    const length = readU32be(bytes, pos);
    const end = pos + 12 + length;
    const crc = readU32be(bytes, pos + 8 + length);
    chunks.push({
      type: text(bytes, pos + 4, 4),
      raw: bytes.slice(pos, end),
      crcOk: crc32(bytes.subarray(pos + 4, pos + 8 + length)) === crc,
    });
    pos = end;
  }
  return chunks;
}

const pngTypes = (bytes: Uint8Array) => pngChunks(bytes).map((c) => c.type);

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const body = concat(ascii(type), data);
  return concat(u32be(data.length), body, u32be(crc32(body)));
}

/** Inserts `chunk` just before IEND. */
function withChunkBeforeIend(png: Uint8Array, chunk: Uint8Array): Uint8Array {
  const iend = png.length - 12;
  return concat(png.subarray(0, iend), chunk, png.subarray(iend));
}

// --- WebP helpers -------------------------------------------------------

interface RiffChunk {
  fourcc: string;
  /** Bytes from the FourCC through the padding byte. */
  raw: Uint8Array;
  data: Uint8Array;
}

function riffChunks(bytes: Uint8Array): RiffChunk[] {
  const chunks: RiffChunk[] = [];
  let pos = 12;
  while (pos + 8 <= bytes.length) {
    const size = readU32le(bytes, pos + 4);
    const end = Math.min(pos + 8 + size + (size & 1), bytes.length);
    chunks.push({
      fourcc: text(bytes, pos, 4),
      raw: bytes.slice(pos, end),
      data: bytes.slice(pos + 8, pos + 8 + size),
    });
    pos = end;
  }
  return chunks;
}

const fourccs = (bytes: Uint8Array) => riffChunks(bytes).map((c) => c.fourcc);
const vp8xFlags = (bytes: Uint8Array) => riffChunks(bytes).find((c) => c.fourcc === "VP8X")!.data[0];

function riffChunk(fourcc: string, data: Uint8Array): Uint8Array {
  return concat(ascii(fourcc), u32le(data.length), data, data.length & 1 ? Uint8Array.of(0) : new Uint8Array());
}

function webp(...chunks: Uint8Array[]): Uint8Array {
  const body = concat(ascii("WEBP"), ...chunks);
  return concat(ascii("RIFF"), u32le(body.length), body);
}

const vp8x = (flags: number) => riffChunk("VP8X", Uint8Array.of(flags, 0, 0, 0, 0x3f, 0, 0, 0x1f, 0, 0));

const FLAG_ICCP = 0x20;
const FLAG_EXIF = 0x08;
const FLAG_XMP = 0x04;

// --- PNG ----------------------------------------------------------------

describe("stripPng", () => {
  const withZtxt = withChunkBeforeIend(fixture("gps.png"), pngChunk("zTXt", concat(ascii("Comment"), Uint8Array.of(0, 0, 0x78, 0x9c, 1, 2, 3))));

  test("removes eXIf, tEXt, iTXt, zTXt, tIME; IDAT bytes identical; keeps signature and CRCs", () => {
    const src = withZtxt;
    const before = pngTypes(src);
    for (const t of ["eXIf", "tEXt", "iTXt", "zTXt", "tIME"]) expect(before).toContain(t);

    const out = stripPng(src);
    expect(out.slice(0, 8)).toEqual(PNG_SIGNATURE);
    const after = pngChunks(out);
    for (const t of ["eXIf", "tEXt", "iTXt", "zTXt", "tIME"]) expect(after.map((c) => c.type)).not.toContain(t);
    expect(after[0].type).toBe("IHDR");
    expect(after.at(-1)!.type).toBe("IEND");

    const idat = (bytes: Uint8Array) => concat(...pngChunks(bytes).filter((c) => c.type === "IDAT").map((c) => c.raw));
    expect(idat(out).length).toBeGreaterThan(0);
    expect(idat(out)).toEqual(idat(src));

    // Every remaining chunk is a byte-for-byte copy with a valid CRC.
    expect(after.every((c) => c.crcOk)).toBe(true);
    const kept = pngChunks(src).filter((c) => after.some((a) => a.type === c.type));
    expect(concat(...after.map((c) => c.raw))).toEqual(concat(...kept.map((c) => c.raw)));
    expect(out.length).toBe(8 + after.reduce((n, c) => n + c.raw.length, 0));
  });

  test("keeps other ancillary chunks such as pHYs and iCCP", () => {
    const phys = pngChunk("pHYs", Uint8Array.of(0, 0, 0x0b, 0x13, 0, 0, 0x0b, 0x13, 1));
    const out = stripPng(withChunkBeforeIend(fixture("gps.png"), phys));
    expect(pngTypes(out)).toContain("pHYs");
  });

  test("drops anything after IEND", () => {
    const out = stripPng(concat(fixture("gps.png"), ascii("TRAILING SECRET")));
    expect(pngTypes(out).at(-1)).toBe("IEND");
    expect(out.length).toBe(stripPng(fixture("gps.png")).length);
  });

  test("throws InvalidImageError on a bad signature", () => {
    const bad = fixture("gps.png").slice();
    bad[1] = 0x00;
    expect(() => stripPng(bad)).toThrow(InvalidImageError);
    expect(() => stripPng(new Uint8Array())).toThrow(InvalidImageError);
  });

  test("throws InvalidImageError when a chunk length runs past the end", () => {
    const src = fixture("gps.png");
    expect(() => stripPng(src.subarray(0, src.length - 20))).toThrow(InvalidImageError);
    const lying = src.slice();
    lying.set(u32be(0x7fffffff), 8); // IHDR claims a huge length
    expect(() => stripPng(lying)).toThrow(InvalidImageError);
  });

  test("throws InvalidImageError when IEND is missing", () => {
    const src = fixture("gps.png");
    expect(() => stripPng(src.subarray(0, src.length - 12))).toThrow(InvalidImageError);
  });
});

// --- WebP ---------------------------------------------------------------

describe("stripWebp", () => {
  test("removes EXIF and XMP, clears their VP8X flags, keeps the image chunk and RIFF size", () => {
    const src = fixture("gps.webp");
    const before = fourccs(src);
    expect(before).toContain("EXIF");
    expect(before).toContain("XMP ");
    expect(vp8xFlags(src) & (FLAG_EXIF | FLAG_XMP)).toBe(FLAG_EXIF | FLAG_XMP);

    const out = stripWebp(src);
    expect(text(out, 0, 4)).toBe("RIFF");
    expect(text(out, 8, 4)).toBe("WEBP");
    expect(fourccs(out)).not.toContain("EXIF");
    expect(fourccs(out)).not.toContain("XMP ");
    expect(vp8xFlags(out) & (FLAG_EXIF | FLAG_XMP)).toBe(0);
    expect(readU32le(out, 4)).toBe(out.length - 8);

    const image = (bytes: Uint8Array) => riffChunks(bytes).find((c) => c.fourcc === "VP8 " || c.fourcc === "VP8L")!;
    expect(image(out).raw).toEqual(image(src).raw);
  });

  test("keeps the ICCP flag and chunk, and VP8L chunks with odd sizes byte for byte", () => {
    const iccp = riffChunk("ICCP", Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8));
    const vp8l = riffChunk("VP8L", Uint8Array.of(0x2f, 9, 8, 7, 6, 5, 4)); // odd size, padded
    const src = webp(
      vp8x(FLAG_ICCP | FLAG_EXIF | FLAG_XMP),
      iccp,
      vp8l,
      riffChunk("EXIF", ascii("Exif\0\0GPS!!")), // odd size, padded
      riffChunk("XMP ", ascii("<x:xmpmeta/>")),
    );
    const out = stripWebp(src);
    expect(fourccs(out)).toEqual(["VP8X", "ICCP", "VP8L"]);
    expect(vp8xFlags(out)).toBe(FLAG_ICCP);
    const chunks = riffChunks(out);
    expect(chunks[1].raw).toEqual(iccp);
    expect(chunks[2].raw).toEqual(vp8l);
    expect(readU32le(out, 4)).toBe(out.length - 8);
    expect(out.length).toBe(12 + vp8x(0).length + iccp.length + vp8l.length);
  });

  test("keeps the other VP8X flag bits and the canvas size", () => {
    const src = webp(vp8x(0x10 | 0x02 | FLAG_EXIF | FLAG_XMP), riffChunk("VP8L", Uint8Array.of(0x2f, 1)));
    const out = stripWebp(src);
    expect(vp8xFlags(out)).toBe(0x12);
    expect(riffChunks(out)[0].data.slice(1)).toEqual(riffChunks(src)[0].data.slice(1));
  });

  test("returns a simple-format WebP unchanged", () => {
    const simple = webp(riffChunk("VP8L", Uint8Array.of(0x2f, 1, 2, 3, 4, 5, 6)));
    expect(stripWebp(simple)).toEqual(simple);
    const lossy = webp(riffChunk("VP8 ", Uint8Array.of(1, 2, 3, 4)));
    expect(stripWebp(lossy)).toEqual(lossy);
  });

  test("drops EXIF and XMP chunks that follow a VP8 chunk with no VP8X", () => {
    const vp8 = riffChunk("VP8 ", Uint8Array.of(1, 2, 3, 4, 5));
    const src = webp(vp8, riffChunk("EXIF", ascii("Exif\0\0GPS")), riffChunk("XMP ", ascii("<x:xmpmeta/>")));
    const out = stripWebp(src);
    expect(fourccs(out)).toEqual(["VP8 "]);
    expect(riffChunks(out)[0].raw).toEqual(vp8);
    expect(readU32le(out, 4)).toBe(out.length - 8);
    expect(out).toEqual(webp(vp8));
  });

  test("throws InvalidImageError when a later chunk of a simple WebP runs past the end", () => {
    const bad = webp(riffChunk("VP8L", Uint8Array.of(0x2f, 1, 2, 3)), riffChunk("EXIF", ascii("Exif\0\0GPS")));
    const exifAt = bad.length - riffChunk("EXIF", ascii("Exif\0\0GPS")).length;
    bad.set(u32le(0x1000), exifAt + 4); // EXIF size field
    expect(() => stripWebp(bad)).toThrow(InvalidImageError);
  });

  test("returns a VP8X WebP without metadata chunks unchanged", () => {
    const clean = webp(vp8x(0), riffChunk("VP8L", Uint8Array.of(0x2f, 1, 2, 3)));
    expect(stripWebp(clean)).toEqual(clean);
  });

  test("throws InvalidImageError on a RIFF/WEBP header mismatch", () => {
    const src = fixture("gps.webp");
    const notRiff = src.slice();
    notRiff.set(ascii("RIFX"), 0);
    expect(() => stripWebp(notRiff)).toThrow(InvalidImageError);
    const notWebp = src.slice();
    notWebp.set(ascii("WEBX"), 8);
    expect(() => stripWebp(notWebp)).toThrow(InvalidImageError);
    expect(() => stripWebp(new Uint8Array(4))).toThrow(InvalidImageError);
  });

  test("throws InvalidImageError when the RIFF size or a chunk length runs past the end", () => {
    const src = fixture("gps.webp");
    expect(() => stripWebp(src.subarray(0, src.length - 10))).toThrow(InvalidImageError);
    const lying = src.slice();
    lying.set(u32le(0x7ffffff0), 16); // VP8X claims a huge size
    lying.set(u32le(src.length - 8), 4);
    expect(() => stripWebp(lying)).toThrow(InvalidImageError);
  });
});

// --- Dispatcher ---------------------------------------------------------

describe("stripMetadata", () => {
  test("dispatches by mime", () => {
    expect(stripMetadata(fixture("gps.png"), "image/png")).toEqual(stripPng(fixture("gps.png")));
    expect(stripMetadata(fixture("gps.webp"), "image/webp")).toEqual(stripWebp(fixture("gps.webp")));
    const jpeg = stripMetadata(fixture("gps-orient6.jpg"), "image/jpeg");
    expect(jpeg.length).toBeLessThan(fixture("gps-orient6.jpg").length);
    expect(jpeg.slice(-2)).toEqual(Uint8Array.of(0xff, 0xd9));
  });

  test("throws unsupported for image/heic", () => {
    expect(() => stripMetadata(fixture("heic-header.bin"), "image/heic")).toThrow("unsupported");
  });

  test("propagates InvalidImageError, including from JPEG", () => {
    expect(() => stripMetadata(new Uint8Array([1, 2, 3]), "image/png")).toThrow(InvalidImageError);
    expect(() => stripMetadata(new Uint8Array([1, 2, 3]), "image/webp")).toThrow(InvalidImageError);
    expect(() => stripMetadata(new Uint8Array([1, 2, 3]), "image/jpeg")).toThrow(InvalidImageError);
    expect(() => stripMetadata(new Uint8Array([1, 2, 3]), "image/jpeg")).toThrow(InvalidJpegError);
  });
});
