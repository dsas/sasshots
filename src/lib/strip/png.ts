// Byte-level PNG metadata stripping. Chunks are copied or dropped as whole byte
// ranges, so kept chunks (and their CRCs) are bit-for-bit identical to the input.
import { InvalidImageError } from "./errors";

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** Chunks that can carry EXIF, text, XMP or timestamps. */
const DROPPED = new Set(["eXIf", "tEXt", "iTXt", "zTXt", "tIME"]);

const u32 = (b: Uint8Array, p: number) => ((b[p] << 24) | (b[p + 1] << 16) | (b[p + 2] << 8) | b[p + 3]) >>> 0;
const type = (b: Uint8Array, p: number) => String.fromCharCode(b[p], b[p + 1], b[p + 2], b[p + 3]);

/**
 * Removes eXIf, tEXt, iTXt, zTXt and tIME chunks, plus anything after IEND.
 * Every other chunk is copied verbatim.
 *
 * Throws `InvalidImageError` on a bad signature, a chunk that runs past the end
 * of the data, or a missing IEND.
 */
export function stripPng(bytes: Uint8Array): Uint8Array {
  if (bytes.length < SIGNATURE.length || !SIGNATURE.every((b, i) => bytes[i] === b)) {
    throw new InvalidImageError("not a PNG (bad signature)");
  }
  const parts: Uint8Array[] = [bytes.subarray(0, SIGNATURE.length)];
  let pos = SIGNATURE.length;
  let sawIend = false;
  while (!sawIend) {
    if (pos + 12 > bytes.length) throw new InvalidImageError("PNG chunk header runs past the end");
    const end = pos + 12 + u32(bytes, pos); // length + type + data + CRC
    if (end > bytes.length) throw new InvalidImageError("PNG chunk runs past the end");
    const t = type(bytes, pos + 4);
    if (!DROPPED.has(t)) parts.push(bytes.subarray(pos, end));
    sawIend = t === "IEND";
    pos = end;
  }
  return concat(parts);
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}
