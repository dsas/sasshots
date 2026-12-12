import { stripJpeg } from "./jpeg";
import { stripPng } from "./png";
import type { ImageMime } from "./sniff";
import { stripWebp } from "./webp";

export { InvalidImageError } from "./errors";
export type { ImageMime } from "./sniff";

/**
 * Strips metadata from an image without re-encoding it. Throws
 * `InvalidImageError` if the bytes cannot be parsed as `mime`, and
 * `Error("unsupported")` for HEIC, which is converted elsewhere.
 */
export function stripMetadata(bytes: Uint8Array, mime: ImageMime): Uint8Array {
  switch (mime) {
    case "image/jpeg":
      return stripJpeg(bytes);
    case "image/png":
      return stripPng(bytes);
    case "image/webp":
      return stripWebp(bytes);
    case "image/heic":
      throw new Error("unsupported");
  }
}
