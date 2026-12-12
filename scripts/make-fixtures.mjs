// Generates the image fixtures in tests/fixtures/images deterministically.
// Pixels come from sharp, metadata from the exiftool CLI, and the trailing
// data / extended-XMP segment from plain byte operations. Re-running the script
// reproduces the committed files.
//
//   node scripts/make-fixtures.mjs
//
// Set EXIFTOOL to override the exiftool binary (defaults to `exiftool` on PATH).
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const EXIFTOOL = process.env.EXIFTOOL || "exiftool";
const OUT = join(dirname(fileURLToPath(import.meta.url)), "..", "tests", "fixtures", "images");
mkdirSync(OUT, { recursive: true });

const W = 64;
const H = 32;

/** A fixed RGB gradient so the entropy-coded data is non-trivial but small. */
function pixels() {
  const raw = Buffer.alloc(W * H * 3);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 3;
      raw[i] = Math.round((x / (W - 1)) * 255);
      raw[i + 1] = Math.round((y / (H - 1)) * 255);
      raw[i + 2] = (x * 7 + y * 13) % 256;
    }
  }
  return sharp(raw, { raw: { width: W, height: H, channels: 3 } });
}

function exiftool(file, ...args) {
  execFileSync(EXIFTOOL, ["-overwrite_original", "-q", "-q", ...args, file]);
}

const path = (name) => join(OUT, name);

const GPS = [
  "-GPSLatitude=51.5",
  "-GPSLatitudeRef=N",
  "-GPSLongitude=0.12",
  "-GPSLongitudeRef=W",
];

// --- JPEG ---------------------------------------------------------------

const jpegBase = await pixels().jpeg({ quality: 80 }).withIccProfile("srgb").toBuffer();

// noexif.jpg: sharp output as-is (JFIF + ICC, no APP1).
writeFileSync(path("noexif.jpg"), jpegBase);

// gps-orient6.jpg
writeFileSync(path("gps-orient6.jpg"), jpegBase);
exiftool(
  path("gps-orient6.jpg"),
  ...GPS,
  "-Orientation#=6",
  "-Make=Sasshots",
  "-Model=Fixture 1",
  "-XMP-exif:GPSLatitude=51.5",
  "-XMP-exif:GPSLongitude=-0.12",
  "-IPTC:CodedCharacterSet=UTF8",
  "-IPTC:City=London",
  "-Comment=sasshots fixture comment",
);
const MOTION = Buffer.from("MOTIONVIDEO".repeat(19).slice(0, 200), "latin1");
writeFileSync(path("gps-orient6.jpg"), Buffer.concat([readFileSync(path("gps-orient6.jpg")), MOTION]));

// orient1.jpg
writeFileSync(path("orient1.jpg"), jpegBase);
exiftool(path("orient1.jpg"), ...GPS, "-Orientation#=1", "-Make=Sasshots", "-Model=Fixture 1");

// multi-app1.jpg: EXIF + XMP + extended XMP. No Orientation tag, so no APP1
// is expected to survive stripping.
const EXT_XMP = Buffer.from(
  `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">` +
    `<rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:exif="http://ns.adobe.com/exif/1.0/" ` +
    `exif:GPSLatitude="51,30.000N" exif:GPSLongitude="0,7.200W"><dc:description><rdf:Alt>` +
    `<rdf:li xml:lang="x-default">${"extended xmp payload ".repeat(20)}</rdf:li></rdf:Alt></dc:description>` +
    `</rdf:Description></rdf:RDF></x:xmpmeta>`,
  "utf8",
);
const EXT_GUID = createHash("md5").update(EXT_XMP).digest("hex").toUpperCase();

// The standard XMP packet carries xmpNote:HasExtendedXMP, which exiftool will
// not write, so both XMP segments are built by hand and spliced in after the
// EXIF APP1.
const STD_XMP = Buffer.from(
  `<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>` +
    `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">` +
    `<rdf:Description rdf:about="" xmlns:exif="http://ns.adobe.com/exif/1.0/" xmlns:xmpNote="http://ns.adobe.com/xmp/note/" ` +
    `xmpNote:HasExtendedXMP="${EXT_GUID}" exif:GPSLatitude="51,30.000N" exif:GPSLongitude="0,7.200W"/>` +
    `</rdf:RDF></x:xmpmeta><?xpacket end="w"?>`,
  "utf8",
);

writeFileSync(path("multi-app1.jpg"), jpegBase);
exiftool(path("multi-app1.jpg"), ...GPS, "-Make=Sasshots", "-Model=Fixture 2");
writeFileSync(path("multi-app1.jpg"), spliceXmpSegments(readFileSync(path("multi-app1.jpg"))));

function app1(body) {
  const head = Buffer.from([0xff, 0xe1, 0, 0]);
  head.writeUInt16BE(body.length + 2, 2);
  return Buffer.concat([head, body]);
}

/** Inserts the standard and extended XMP APP1 segments after the EXIF APP1. */
function spliceXmpSegments(jpeg) {
  const exifSig = Buffer.from("Exif\0\0", "latin1");
  const stdSig = Buffer.from("http://ns.adobe.com/xap/1.0/\0", "latin1");
  const extSig = Buffer.from("http://ns.adobe.com/xmp/extension/\0", "latin1");
  if (jpeg[2] !== 0xff || jpeg[3] !== 0xe1 || !jpeg.subarray(6, 12).equals(exifSig)) {
    throw new Error("expected the EXIF APP1 first");
  }
  const end = 2 + 2 + jpeg.readUInt16BE(4);
  const sizes = Buffer.alloc(8);
  sizes.writeUInt32BE(EXT_XMP.length, 0); // full length of the extended XMP
  sizes.writeUInt32BE(0, 4); // offset of this chunk
  const std = app1(Buffer.concat([stdSig, STD_XMP]));
  const ext = app1(Buffer.concat([extSig, Buffer.from(EXT_GUID, "ascii"), sizes, EXT_XMP]));
  return Buffer.concat([jpeg.subarray(0, end), std, ext, jpeg.subarray(end)]);
}

// --- PNG ----------------------------------------------------------------

writeFileSync(path("gps.png"), await pixels().png().toBuffer());
exiftool(
  path("gps.png"),
  ...GPS,
  "-Make=Sasshots",
  "-PNG:Author=Sasshots Fixture",
  "-XMP-exif:GPSLatitude=51.5",
  "-XMP-exif:GPSLongitude=-0.12",
  "-PNG:ModifyDate=2020:01:02 03:04:05",
);

// --- WebP ---------------------------------------------------------------

writeFileSync(path("gps.webp"), await pixels().webp({ quality: 80 }).toBuffer());
exiftool(
  path("gps.webp"),
  ...GPS,
  "-Make=Sasshots",
  "-XMP-exif:GPSLatitude=51.5",
  "-XMP-exif:GPSLongitude=-0.12",
);

// --- HEIC header --------------------------------------------------------

// 24-byte `ftyp` box (major brand heic, compatible mif1 + heic) followed by the
// start of a `meta` box header, 32 bytes in total.
const heic = Buffer.alloc(32);
heic.writeUInt32BE(24, 0);
heic.write("ftypheic", 4, "latin1");
heic.writeUInt32BE(0, 12); // minor version
heic.write("mif1heic", 16, "latin1");
heic.writeUInt32BE(0x1000, 24); // size of the following box
heic.write("meta", 28, "latin1");
writeFileSync(path("heic-header.bin"), heic);

console.log("fixtures written to", OUT);
