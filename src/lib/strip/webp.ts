// Byte-level WebP metadata stripping. RIFF chunks are copied or dropped as
// whole byte ranges; the image data is never decoded or re-encoded.
import { InvalidImageError } from "./errors";

const FLAG_EXIF = 0x08;
const FLAG_XMP = 0x04;

const u32le = (b: Uint8Array, p: number) => ((b[p + 3] << 24) | (b[p + 2] << 16) | (b[p + 1] << 8) | b[p]) >>> 0;
const fourcc = (b: Uint8Array, p: number) => String.fromCharCode(b[p], b[p + 1], b[p + 2], b[p + 3]);

/**
 * Removes the `EXIF` and `XMP ` chunks from an extended-format WebP, clears the
 * matching VP8X flags and rewrites the RIFF size. All other chunks (including
 * ICCP, ALPH, ANIM and ANMF) are copied verbatim, with their padding.
 *
 * Every chunk is walked and bounds-checked whatever the first one is, and
 * `EXIF` / `XMP ` chunks are dropped wherever they appear, so a malformed
 * "simple" WebP (VP8/VP8L first, metadata after) is cleaned too. The VP8X flags
 * are only touched when the first chunk is VP8X. If nothing needs to change the
 * input is returned as is. Bytes after the RIFF payload are dropped.
 *
 * Throws `InvalidImageError` when the RIFF/WEBP header is wrong, the RIFF size
 * or any chunk size runs past the end of the data, or the VP8X chunk is too short.
 */
export function stripWebp(bytes: Uint8Array): Uint8Array {
  if (bytes.length < 12 || fourcc(bytes, 0) !== "RIFF" || fourcc(bytes, 8) !== "WEBP") {
    throw new InvalidImageError("not a WebP (bad RIFF/WEBP header)");
  }
  const riffEnd = 8 + u32le(bytes, 4);
  if (riffEnd < 12 || riffEnd > bytes.length) throw new InvalidImageError("WebP RIFF size runs past the end");
  const riff = bytes.subarray(0, riffEnd);

  const parts: Uint8Array[] = [];
  let pos = 12;
  let changed = false;
  while (pos < riffEnd) {
    if (pos + 8 > riffEnd) throw new InvalidImageError("WebP chunk header runs past the end");
    const size = u32le(riff, pos + 4);
    if (pos + 8 + size > riffEnd) throw new InvalidImageError("WebP chunk runs past the end");
    const end = Math.min(pos + 8 + size + (size & 1), riffEnd); // tolerate a missing final pad byte
    const id = fourcc(riff, pos);
    if (id === "EXIF" || id === "XMP ") {
      changed = true;
    } else if (pos === 12 && id === "VP8X") {
      if (size < 10) throw new InvalidImageError("WebP VP8X chunk too short");
      const vp8x = riff.slice(pos, end);
      if (vp8x[8] & (FLAG_EXIF | FLAG_XMP)) changed = true;
      vp8x[8] &= ~(FLAG_EXIF | FLAG_XMP);
      parts.push(vp8x);
    } else {
      parts.push(riff.subarray(pos, end));
    }
    pos = end;
  }
  if (!changed) return riff;

  const out = new Uint8Array(12 + parts.reduce((n, p) => n + p.length, 0));
  out.set(riff.subarray(0, 12));
  let offset = 12;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  const size = out.length - 8;
  out[4] = size & 0xff;
  out[5] = (size >>> 8) & 0xff;
  out[6] = (size >>> 16) & 0xff;
  out[7] = size >>> 24;
  return out;
}
