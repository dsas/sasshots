// Byte-level JPEG metadata stripping. The file is never decoded or re-encoded:
// segments are copied or dropped as whole byte ranges, so the entropy-coded
// image data is bit-for-bit identical to the input.

import { InvalidImageError } from "./errors";

const SOI = 0xd8;
const EOI = 0xd9;
const SOS = 0xda;
const TEM = 0x01;
const APP0 = 0xe0;
const APP1 = 0xe1;
const APP2 = 0xe2;
const APP14 = 0xee;
const COM = 0xfe;

const EXIF_HEADER = [0x45, 0x78, 0x69, 0x66, 0x00, 0x00]; // "Exif\0\0"
const ORIENTATION_TAG = 0x0112;

const isRestart = (m: number) => m >= 0xd0 && m <= 0xd7;

/** Markers that have no length field. */
const isStandalone = (m: number) => m === 0x00 || m === TEM || m === SOI || m === EOI || isRestart(m);

const ICC_HEADER = [0x49, 0x43, 0x43, 0x5f, 0x50, 0x52, 0x4f, 0x46, 0x49, 0x4c, 0x45, 0x00]; // "ICC_PROFILE\0"

/** Thrown by `stripJpeg` when the input is not a JPEG whose segments can be walked up to SOS. */
export class InvalidJpegError extends InvalidImageError {
  constructor(message: string) {
    super(message);
    this.name = "InvalidJpegError";
  }
}

/**
 * Segments that survive stripping: JFIF (APP0), ICC profiles (APP2 starting
 * with `ICC_PROFILE\0`) and the Adobe colour-transform marker (APP14), which
 * CMYK/YCCK decoders need. Every other segment before the image data is kept
 * too, except EXIF/XMP (APP1), Photoshop/IPTC (APP13), comments, other APP2
 * segments (MPF and FlashPix point into the trailing data that is dropped), and
 * the remaining vendor APPn markers, which commonly carry device or location
 * metadata.
 */
function isKept(bytes: Uint8Array, seg: Marker): boolean {
  const { marker } = seg;
  if (marker === APP2) {
    return seg.end - seg.payload >= ICC_HEADER.length && ICC_HEADER.every((b, i) => bytes[seg.payload + i] === b);
  }
  if (marker >= 0xe0 && marker <= 0xef) return marker === APP0 || marker === APP14;
  return marker !== COM;
}

interface Marker {
  /** Offset of the first 0xFF of the marker, including any fill bytes but not zero padding. */
  start: number;
  marker: number;
  /** Offset just past the marker and its payload. */
  end: number;
  /** Offset of the payload (after the length field); equals `end` for standalone markers. */
  payload: number;
}

/**
 * Reads the marker at `pos`, skipping 0x00 padding bytes and fill bytes
 * (0xFF 0xFF ...). Returns null when there is no marker at `pos` or the segment
 * is truncated.
 */
function readMarker(bytes: Uint8Array, from: number): Marker | null {
  const n = bytes.length;
  let pos = from;
  while (pos < n && bytes[pos] === 0x00) pos++;
  if (pos >= n || bytes[pos] !== 0xff) return null;
  let p = pos;
  while (p < n && bytes[p] === 0xff) p++;
  if (p >= n) return null;
  const marker = bytes[p];
  p++;
  if (isStandalone(marker)) return { start: pos, marker, end: p, payload: p };
  if (p + 2 > n) return null;
  const length = (bytes[p] << 8) | bytes[p + 1];
  if (length < 2 || p + length > n) return null;
  return { start: pos, marker, end: p + length, payload: p + 2 };
}

/**
 * Finds where the entropy-coded data that starts at `pos` ends: the offset of
 * the next real marker, or `bytes.length` if there is none. Byte-stuffed zeros
 * (FF00), restart markers (FFD0-FFD7) and fill bytes (FFFF) are part of the data.
 */
function skipScanData(bytes: Uint8Array, pos: number): number {
  const n = bytes.length;
  let p = pos;
  while (p < n) {
    if (bytes[p] !== 0xff) {
      p++;
    } else if (p + 1 >= n) {
      return n;
    } else if (bytes[p + 1] === 0x00 || isRestart(bytes[p + 1])) {
      p += 2;
    } else if (bytes[p + 1] === 0xff) {
      p++;
    } else {
      return p;
    }
  }
  return n;
}

function isJpeg(bytes: Uint8Array): boolean {
  return bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === SOI;
}

function hasExifHeader(bytes: Uint8Array, payload: number, end: number): boolean {
  return end - payload >= EXIF_HEADER.length && EXIF_HEADER.every((b, i) => bytes[payload + i] === b);
}

/**
 * Returns the EXIF Orientation (1-8) from the first Exif APP1 segment, or null
 * when it is missing, out of range, or the EXIF data is truncated or malformed.
 */
export function readJpegOrientation(bytes: Uint8Array): number | null {
  if (!isJpeg(bytes)) return null;
  let pos = 2;
  for (;;) {
    const seg = readMarker(bytes, pos);
    if (!seg || seg.marker === SOS || seg.marker === EOI) return null;
    if (seg.marker === APP1 && hasExifHeader(bytes, seg.payload, seg.end)) {
      return readTiffOrientation(bytes, seg.payload + EXIF_HEADER.length, seg.end);
    }
    pos = seg.end;
  }
}

function readTiffOrientation(bytes: Uint8Array, tiff: number, end: number): number | null {
  if (end - tiff < 8) return null;
  const little = bytes[tiff] === 0x49 && bytes[tiff + 1] === 0x49;
  const big = bytes[tiff] === 0x4d && bytes[tiff + 1] === 0x4d;
  if (!little && !big) return null;
  const u16 = (p: number) => (little ? bytes[p] | (bytes[p + 1] << 8) : (bytes[p] << 8) | bytes[p + 1]);
  const u32 = (p: number) =>
    little
      ? (bytes[p] | (bytes[p + 1] << 8) | (bytes[p + 2] << 16) | (bytes[p + 3] << 24)) >>> 0
      : ((bytes[p] << 24) | (bytes[p + 1] << 16) | (bytes[p + 2] << 8) | bytes[p + 3]) >>> 0;

  if (u16(tiff + 2) !== 42) return null;
  const ifd = tiff + u32(tiff + 4);
  if (ifd + 2 > end) return null;
  const count = u16(ifd);
  for (let i = 0, entry = ifd + 2; i < count && entry + 12 <= end; i++, entry += 12) {
    if (u16(entry) !== ORIENTATION_TAG) continue;
    const isShort = u16(entry + 2) === 3 && u32(entry + 4) === 1;
    const value = isShort ? u16(entry + 8) : 0;
    return value >= 1 && value <= 8 ? value : null;
  }
  return null;
}

/** An APP1 segment holding a little-endian TIFF with only the Orientation tag. */
function minimalExif(orientation: number): Uint8Array {
  // prettier-ignore
  return Uint8Array.of(
    0xff, APP1, 0x00, 0x22,
    ...EXIF_HEADER,
    0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, // "II*\0", IFD0 at offset 8
    0x01, 0x00, // one entry
    0x12, 0x01, 0x03, 0x00, 0x01, 0x00, 0x00, 0x00, orientation, 0x00, 0x00, 0x00, // Orientation, SHORT, count 1
    0x00, 0x00, 0x00, 0x00, // no next IFD
  );
}

/**
 * Removes EXIF/XMP (all APP1), IPTC/Photoshop (APP13), comments and other
 * vendor APPn segments, plus anything after the final EOI. A rotating
 * Orientation (2-8) is re-added as a minimal EXIF segment, the ICC profile and
 * the scan data are untouched.
 *
 * Throws `InvalidJpegError` if the input does not start with SOI or its
 * segments cannot be walked as far as SOS (garbage between segments, a bad
 * length field, EOI or end of data before any scan). The input is never
 * returned unchanged in that case, since it would still carry its metadata.
 * A file that is cut off after SOS (missing EOI, or a damaged later segment)
 * is not an error: everything up to the point where it ends is returned, with
 * no EOI added.
 */
export function stripJpeg(bytes: Uint8Array): Uint8Array {
  if (!isJpeg(bytes)) throw new InvalidJpegError("not a JPEG (missing SOI)");
  const orientation = readJpegOrientation(bytes);

  const parts: Uint8Array[] = [bytes.subarray(0, 2)];
  let exifAt = 1; // index in `parts` to insert the minimal EXIF at
  let pos = 2;
  let sawSos = false;
  while (pos < bytes.length) {
    const seg = readMarker(bytes, pos);
    if (!seg) break; // garbage or a truncated segment: drop the rest
    pos = seg.end;
    if (seg.marker === EOI) {
      if (!sawSos) throw new InvalidJpegError("EOI before any scan");
      parts.push(bytes.subarray(seg.start, seg.end));
      break;
    }
    if (seg.marker === SOI || seg.marker === 0x00 || !(isStandalone(seg.marker) || isKept(bytes, seg))) {
      continue;
    }
    parts.push(bytes.subarray(seg.start, seg.end));
    if (seg.marker === APP0 && parts.length === 2) exifAt = 2;
    if (seg.marker === SOS) {
      sawSos = true;
      const scanEnd = skipScanData(bytes, seg.end);
      parts.push(bytes.subarray(seg.end, scanEnd));
      pos = scanEnd;
    }
  }

  if (!sawSos) throw new InvalidJpegError("no SOS marker reached");

  if (orientation !== null && orientation >= 2) parts.splice(exifAt, 0, minimalExif(orientation));

  const out = new Uint8Array(parts.reduce((total, p) => total + p.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}
