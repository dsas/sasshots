// Test-only helpers. Never import this from app code: it reads from disk with
// node:fs, so the tests that use it run in the node environment.
import { readFileSync } from "node:fs";

/** Reads a fixture from tests/fixtures/images as a plain Uint8Array. */
export function fixture(name: string): Uint8Array {
  const url = new URL(`../../../tests/fixtures/images/${name}`, import.meta.url);
  return new Uint8Array(readFileSync(url));
}

interface Segment {
  marker: number;
  length: number;
  offset: number;
}

/**
 * Independent JPEG marker walker used as the oracle for the tests. Lists every
 * marker from SOI through the first EOI after the scan data; `length` is the
 * segment's length field (0 for markers without one), `offset` the position of
 * its 0xFF byte.
 */
function walk(bytes: Uint8Array): Segment[] {
  const segments: Segment[] = [];
  let pos = 0;
  while (pos + 1 < bytes.length) {
    if (bytes[pos] !== 0xff || bytes[pos + 1] === 0xff || bytes[pos + 1] === 0x00) {
      pos++;
      continue;
    }
    const marker = 0xff00 | bytes[pos + 1];
    const standalone =
      marker === 0xffd8 || marker === 0xffd9 || marker === 0xff01 || (marker >= 0xffd0 && marker <= 0xffd7);
    const length = standalone ? 0 : (bytes[pos + 2] << 8) | bytes[pos + 3];
    segments.push({ marker, length, offset: pos });
    if (marker === 0xffd9) break;
    pos += 2 + length;
  }
  return segments;
}

/** Markers (and their length fields) of a JPEG in file order, ending at EOI. */
export function jpegSegments(bytes: Uint8Array): { marker: number; length: number }[] {
  return walk(bytes).map(({ marker, length }) => ({ marker, length }));
}

/** The bytes from the first SOS marker (FFDA) through the first EOI after it. */
export function jpegScanData(bytes: Uint8Array): Uint8Array {
  const segments = walk(bytes);
  const sos = segments.find((s) => s.marker === 0xffda);
  const eoi = segments.find((s) => s.marker === 0xffd9);
  if (!sos || !eoi) throw new Error("JPEG has no SOS or EOI");
  return bytes.slice(sos.offset, eoi.offset + 2);
}
