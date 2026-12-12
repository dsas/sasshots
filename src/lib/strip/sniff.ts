export type ImageMime = "image/jpeg" | "image/png" | "image/webp" | "image/heic";

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

// ISO-BMFF brands that identify HEIC/HEIF still images. `mif1` and `msf1` are
// generic HEIF brands that AVIF files also use, so they only count when a
// HEVC-based brand appears as well.
const HEIC_BRANDS = new Set(["heic", "heix", "heim", "heis", "hevc", "hevx", "hevm", "hevs"]);
const GENERIC_HEIF_BRANDS = new Set(["mif1", "msf1"]);

function ascii(bytes: Uint8Array, start: number, length: number): string {
  let out = "";
  for (let i = start; i < start + length && i < bytes.length; i++) out += String.fromCharCode(bytes[i]);
  return out;
}

/** Identifies an image by its magic bytes; returns null for anything else. */
export function detectImageType(bytes: Uint8Array): ImageMime | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (bytes.length >= 8 && PNG_SIGNATURE.every((b, i) => bytes[i] === b)) {
    return "image/png";
  }
  if (bytes.length >= 12 && ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 4) === "WEBP") {
    return "image/webp";
  }
  if (bytes.length >= 12 && ascii(bytes, 4, 4) === "ftyp") {
    const major = ascii(bytes, 8, 4);
    if (HEIC_BRANDS.has(major)) return "image/heic";
    if (GENERIC_HEIF_BRANDS.has(major)) {
      // Compatible brands follow the minor version, to the end of the ftyp box.
      const size = (bytes[0] << 24) | (bytes[1] << 16) | (bytes[2] << 8) | bytes[3];
      const end = Math.min(size >>> 0 || bytes.length, bytes.length);
      for (let pos = 16; pos + 4 <= end; pos += 4) {
        if (HEIC_BRANDS.has(ascii(bytes, pos, 4))) return "image/heic";
      }
    }
  }
  return null;
}
