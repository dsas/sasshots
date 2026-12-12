// @vitest-environment node
import exifr from "exifr";
import { describe, expect, test } from "vitest";
import { InvalidJpegError, readJpegOrientation, stripJpeg } from "./jpeg";
import { detectImageType } from "./sniff";
import { fixture, jpegScanData, jpegSegments } from "./test-helpers";

const markersOf = (bytes: Uint8Array) => jpegSegments(bytes).map((s) => s.marker);

test("detectImageType", () => {
  expect(detectImageType(fixture("gps-orient6.jpg"))).toBe("image/jpeg");
  expect(detectImageType(fixture("gps.png"))).toBe("image/png");
  expect(detectImageType(fixture("gps.webp"))).toBe("image/webp");
  expect(detectImageType(fixture("heic-header.bin"))).toBe("image/heic");
  expect(detectImageType(new Uint8Array([1, 2, 3]))).toBeNull();
});

test("stripJpeg removes GPS, XMP, IPTC, comments and trailing data", async () => {
  const out = stripJpeg(fixture("gps-orient6.jpg"));
  const meta = await exifr.parse(out, { xmp: true, iptc: true, gps: true });
  expect(meta?.latitude).toBeUndefined();
  expect(meta?.City).toBeUndefined();
  expect(meta?.Make).toBeUndefined();
  const markers = markersOf(out);
  expect(markers).not.toContain(0xffed);
  expect(markers).not.toContain(0xfffe);
  expect(markers.filter((m) => m === 0xffe1)).toHaveLength(1); // only the minimal Orientation APP1
  expect(out.slice(-2)).toEqual(new Uint8Array([0xff, 0xd9])); // ends at EOI
});

test("stripJpeg keeps orientation, ICC and image data", async () => {
  const src = fixture("gps-orient6.jpg");
  const out = stripJpeg(src);
  expect(await exifr.orientation(out)).toBe(6);
  expect(markersOf(out)).toContain(0xffe2);
  expect(jpegScanData(out)).toEqual(jpegScanData(src));
});

test("stripJpeg on a JPEG without EXIF changes nothing but trailing data", () => {
  const src = fixture("noexif.jpg");
  expect(stripJpeg(src)).toEqual(src);
});

test("orientation 1 writes no EXIF at all", () => {
  expect(markersOf(stripJpeg(fixture("orient1.jpg")))).not.toContain(0xffe1);
});

test("multiple APP1 segments are all removed", async () => {
  const src = fixture("multi-app1.jpg");
  expect(markersOf(src).filter((m) => m === 0xffe1)).toHaveLength(3); // EXIF, XMP, extended XMP
  const out = stripJpeg(src);
  expect(markersOf(out)).not.toContain(0xffe1);
  expect(await exifr.parse(out, { xmp: true })).toBeFalsy();
});

test("stripJpeg is idempotent", () => {
  const once = stripJpeg(fixture("gps-orient6.jpg"));
  expect(stripJpeg(once)).toEqual(once);
});

describe("readJpegOrientation", () => {
  test("reads orientation from fixtures (big-endian EXIF)", () => {
    expect(readJpegOrientation(fixture("gps-orient6.jpg"))).toBe(6);
    expect(readJpegOrientation(fixture("orient1.jpg"))).toBe(1);
    expect(readJpegOrientation(fixture("multi-app1.jpg"))).toBeNull(); // EXIF without Orientation
    expect(readJpegOrientation(fixture("noexif.jpg"))).toBeNull();
  });

  test("reads both byte orders", () => {
    expect(readJpegOrientation(jpeg([app1(exifTiff("II", 8))]))).toBe(8);
    expect(readJpegOrientation(jpeg([app1(exifTiff("MM", 3))]))).toBe(3);
  });

  test("returns null for out-of-range values", () => {
    expect(readJpegOrientation(jpeg([app1(exifTiff("II", 0))]))).toBeNull();
    expect(readJpegOrientation(jpeg([app1(exifTiff("MM", 9))]))).toBeNull();
  });

  test("returns null, without throwing, on truncated or garbage input", () => {
    const full = jpeg([app1(exifTiff("II", 6))]);
    // Cut at every length: SOI, mid-header, mid-IFD, mid-entry.
    for (let n = 0; n <= full.length; n++) {
      expect(() => readJpegOrientation(full.slice(0, n))).not.toThrow();
    }
    expect(readJpegOrientation(full.slice(0, 20))).toBeNull();
    // Declared segment length runs past the end of the data.
    expect(readJpegOrientation(Uint8Array.of(0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff, 0x45, 0x78))).toBeNull();
    // Unknown byte order, then an IFD offset and entry count that point nowhere.
    expect(readJpegOrientation(jpeg([app1(tiff(bytes("XX"), u16be(42), u32be(0xfffffff0)))]))).toBeNull();
    expect(readJpegOrientation(jpeg([app1(tiff(bytes("II"), u16le(42), u32le(8), u16le(0xffff)))]))).toBeNull();
    expect(readJpegOrientation(new Uint8Array(0))).toBeNull();
    expect(readJpegOrientation(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]))).toBeNull();
    expect(readJpegOrientation(fixture("gps.png"))).toBeNull();
  });

  test("ignores APP1 segments that are not Exif", () => {
    const xmp = app1(bytes("http://ns.adobe.com/xap/1.0/\0<x/>"));
    expect(readJpegOrientation(jpeg([xmp, app1(exifTiff("II", 5))]))).toBe(5);
  });
});

describe("stripJpeg robustness", () => {
  const scan = bytes("\x12\x34\xff\x00\x56\xff\xd0\x78\xff\xd1\x9a");

  test("handles fill bytes, standalone markers and restart markers", () => {
    const src = jpeg(
      [
        Uint8Array.of(0xff, 0xff, 0xff), // fill bytes before a marker...
        app1(exifTiff("MM", 6)), // ...which is dropped
        Uint8Array.of(0xff, 0x01), // TEM
        seg(0xdb, new Uint8Array(65)),
        Uint8Array.of(0xff, 0xff, 0xff, 0xd0), // RSTn between segments
        seg(0xc0, new Uint8Array(15)),
      ],
      { scan, fillBeforeEoi: true, trailing: bytes("junk\xff\xd9junk") },
    );
    const out = stripJpeg(src);
    expect(jpegScanData(out)).toEqual(jpegScanData(src));
    expect(markersOf(out).filter((m) => m === 0xffe1)).toHaveLength(1);
    expect(readJpegOrientation(out)).toBe(6);
    expect(out.slice(-2)).toEqual(new Uint8Array([0xff, 0xd9]));
    // Nothing from the trailing data survives.
    expect(new TextDecoder("latin1").decode(out)).not.toContain("junk");
  });

  test("copies the scan byte for byte, including FF00, RSTn and FFFF", () => {
    const src = jpeg([seg(0xdb, new Uint8Array(65))], { scan, fillBeforeEoi: true });
    expect(stripJpeg(src)).toEqual(src);
  });

  test("keeps every scan of a multi-scan (progressive) JPEG", () => {
    const sos = seg(0xda, Uint8Array.of(1, 1, 0, 0, 63, 0));
    const dht = seg(0xc4, new Uint8Array(20));
    const src = concat(
      Uint8Array.of(0xff, 0xd8),
      app1(exifTiff("II", 2)),
      seg(0xc2, new Uint8Array(15)),
      sos,
      bytes("\x01\x02\xff\x00\x03"),
      dht,
      sos,
      bytes("\x04\x05"),
      Uint8Array.of(0xff, 0xd9),
      bytes("trailing"),
    );
    const out = stripJpeg(src);
    expect(markersOf(out)).toEqual([0xffd8, 0xffe1, 0xffc2, 0xffda, 0xffc4, 0xffda, 0xffd9]);
    expect(jpegScanData(out)).toEqual(jpegScanData(src));
    expect(readJpegOrientation(out)).toBe(2);
  });

  test("drops APP3-APP13 and COM, keeps APP0, APP2 and APP14", () => {
    const src = jpeg([
      seg(0xe0, bytes("JFIF\0\x01\x01\0\0\x01\0\x01\0\0")),
      seg(0xe3, bytes("meta")),
      seg(0xe2, bytes("ICC_PROFILE\0\x01\x01")),
      seg(0xec, bytes("Ducky")),
      seg(0xed, bytes("Photoshop 3.0\0")),
      seg(0xee, bytes("Adobe\0\x64\0\0\0\0\x01")),
      seg(0xfe, bytes("comment")),
      seg(0xdb, new Uint8Array(65)),
    ]);
    expect(markersOf(stripJpeg(src))).toEqual([0xffd8, 0xffe0, 0xffe2, 0xffee, 0xffdb, 0xffda, 0xffd9]);
  });

  test("inserts the minimal EXIF right after APP0, or after SOI when there is none", () => {
    const withJfif = jpeg([seg(0xe0, bytes("JFIF\0\x01\x01\0\0\x01\0\x01\0\0")), app1(exifTiff("MM", 7))]);
    expect(markersOf(stripJpeg(withJfif)).slice(0, 3)).toEqual([0xffd8, 0xffe0, 0xffe1]);
    const without = jpeg([app1(exifTiff("MM", 7)), seg(0xe2, bytes("ICC_PROFILE\0\x01\x01"))]);
    expect(markersOf(stripJpeg(without)).slice(0, 3)).toEqual([0xffd8, 0xffe1, 0xffe2]);
  });

  test("the minimal EXIF segment is exactly 36 bytes with the documented layout", () => {
    const out = stripJpeg(jpeg([app1(exifTiff("MM", 6))]));
    const exif = out.slice(2, 2 + 2 + 0x22);
    expect(Array.from(exif)).toEqual([
      0xff, 0xe1, 0x00, 0x22, 0x45, 0x78, 0x69, 0x66, 0x00, 0x00, // APP1 header, "Exif\0\0"
      0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, // "II*\0", IFD0 at 8
      0x01, 0x00, // one entry
      0x12, 0x01, 0x03, 0x00, 0x01, 0x00, 0x00, 0x00, 0x06, 0x00, 0x00, 0x00, // Orientation = 6
      0x00, 0x00, 0x00, 0x00, // no next IFD
    ]);
  });

  test("keeps only ICC_PROFILE APP2 segments", () => {
    const icc = seg(0xe2, bytes("ICC_PROFILE\0\x01\x01payload"));
    const mpf = seg(0xe2, bytes("MPF\0\x49\x49\x2a\0\x08\0\0\0"));
    const fpxr = seg(0xe2, bytes("FPXR\0\0\x01\x01"));
    const short = seg(0xe2, bytes("ICC_PROFILE")); // header cut short
    const out = stripJpeg(jpeg([mpf, icc, fpxr, short]));
    expect(markersOf(out)).toEqual([0xffd8, 0xffe2, 0xffda, 0xffd9]);
    const text = new TextDecoder("latin1").decode(out);
    expect(text).toContain("ICC_PROFILE\0");
    expect(text).not.toContain("MPF");
    expect(text).not.toContain("FPXR");
    const real = stripJpeg(fixture("gps-orient6.jpg"));
    expect(markersOf(real).filter((m) => m === 0xffe2)).toHaveLength(1);
  });

  test("throws InvalidJpegError when the segments cannot be walked up to SOS", () => {
    const exif = app1(exifTiff("MM", 6));
    const dqt = seg(0xdb, new Uint8Array(65));
    const cases: Record<string, Uint8Array> = {
      "not a JPEG": fixture("gps.png"),
      empty: new Uint8Array(0),
      "SOI only": Uint8Array.of(0xff, 0xd8),
      "garbage between segments": concat(Uint8Array.of(0xff, 0xd8), exif, bytes("garbage"), dqt, jpeg([]).slice(2)),
      "bad length field": concat(Uint8Array.of(0xff, 0xd8, 0xff, 0xdb, 0x00, 0x01), dqt),
      "length past the end": concat(Uint8Array.of(0xff, 0xd8), exif, Uint8Array.of(0xff, 0xdb, 0x7f, 0xff, 1, 2, 3)),
      "EOI before any scan": Uint8Array.of(0xff, 0xd8, 0xff, 0xd9),
      "no SOS": concat(Uint8Array.of(0xff, 0xd8), exif, dqt),
    };
    for (const [name, input] of Object.entries(cases)) {
      expect(() => stripJpeg(input), name).toThrow(InvalidJpegError);
    }
  });

  test("tolerates 0x00 padding between segments", () => {
    const pad = new Uint8Array(5);
    const src = jpeg([pad, app1(exifTiff("MM", 6)), pad, seg(0xdb, new Uint8Array(65)), pad]);
    const out = stripJpeg(src);
    expect(markersOf(out)).toEqual([0xffd8, 0xffe1, 0xffdb, 0xffda, 0xffd9]);
    expect(readJpegOrientation(src)).toBe(6);
    expect(readJpegOrientation(out)).toBe(6);
    expect(jpegScanData(out)).toEqual(jpegScanData(src));
  });

  test("a file cut off after SOS is returned up to its end, without metadata", () => {
    const src = fixture("gps-orient6.jpg");
    const sosStart = src.findIndex((b, i) => b === 0xff && src[i + 1] === 0xda);
    const sosEnd = sosStart + 2 + ((src[sosStart + 2] << 8) | src[sosStart + 3]);
    const eoiEnd = sosStart + jpegScanData(src).length;
    expect(sosStart).toBeGreaterThan(0);

    // Every cut point that still leaves the full SOS header.
    for (let n = sosEnd; n < src.length; n += 7) {
      const out = stripJpeg(src.slice(0, n));
      const text = new TextDecoder("latin1").decode(out);
      for (const leaked of ["GPS", "London", "Sasshots", "Photoshop", "xap", "comment", "MOTIONVIDEO"]) {
        expect(text, `cut at ${n}`).not.toContain(leaked);
      }
      expect(markersOf(out).filter((m) => m === 0xffe1)).toHaveLength(1); // minimal Orientation only
      expect(out.length).toBeLessThanOrEqual(n);
      expect(readJpegOrientation(out)).toBe(6);
      // The scan data that is present is an unchanged prefix of the source's.
      const tail = out.slice(findSos(out));
      expect(tail.length).toBe(Math.min(n, eoiEnd) - sosStart);
      expect(tail).toEqual(src.slice(sosStart, sosStart + tail.length));
    }

    // Cut inside the SOS header, or anywhere before it.
    for (let n = 0; n < sosEnd; n++) {
      expect(() => stripJpeg(src.slice(0, n)), `cut at ${n}`).toThrow(InvalidJpegError);
    }
  });
});

function findSos(b: Uint8Array): number {
  return b.findIndex((v, i) => v === 0xff && b[i + 1] === 0xda);
}

// --- synthetic JPEG builders -------------------------------------------

function bytes(s: string): Uint8Array {
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}
const u16be = (n: number) => Uint8Array.of(n >> 8, n & 0xff);
const u16le = (n: number) => Uint8Array.of(n & 0xff, n >> 8);
const u32be = (n: number) => Uint8Array.of((n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff);
const u32le = (n: number) => Uint8Array.of(n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff);

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let pos = 0;
  for (const p of parts) {
    out.set(p, pos);
    pos += p.length;
  }
  return out;
}

function seg(markerLowByte: number, payload: Uint8Array): Uint8Array {
  return concat(Uint8Array.of(0xff, markerLowByte), u16be(payload.length + 2), payload);
}

const app1 = (payload: Uint8Array) => seg(0xe1, payload);

function tiff(...parts: Uint8Array[]): Uint8Array {
  return concat(bytes("Exif\0\0"), ...parts);
}

/** An Exif payload (after the APP1 length) whose IFD0 holds only Orientation. */
function exifTiff(order: "II" | "MM", orientation: number): Uint8Array {
  const le = order === "II";
  const u16 = le ? u16le : u16be;
  const u32 = le ? u32le : u32be;
  return tiff(
    bytes(order),
    u16(42),
    u32(8),
    u16(1), // one entry
    u16(0x0112),
    u16(3), // SHORT
    u32(1),
    u16(orientation),
    u16(0),
    u32(0),
  );
}

/**
 * SOI + `segments` + SOS + scan + EOI. Segments given as raw bytes are used
 * verbatim, so they may include fill bytes and standalone markers.
 */
function jpeg(
  segments: Uint8Array[],
  opts: { scan?: Uint8Array; fillBeforeEoi?: boolean; trailing?: Uint8Array } = {},
): Uint8Array {
  return concat(
    Uint8Array.of(0xff, 0xd8),
    ...segments,
    seg(0xda, Uint8Array.of(1, 1, 0, 0, 63, 0)),
    opts.scan ?? bytes("\x01\x02\x03"),
    opts.fillBeforeEoi ? Uint8Array.of(0xff) : new Uint8Array(0),
    Uint8Array.of(0xff, 0xd9),
    opts.trailing ?? new Uint8Array(0),
  );
}
