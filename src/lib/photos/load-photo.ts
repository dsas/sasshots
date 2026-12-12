import type { DropItem } from "../drop/parse-drop";
import { detectImageType, type ImageMime } from "../strip/sniff";

export interface LoadedPhoto {
  bytes: Uint8Array;
  mime: ImageMime;
  filename: string;
}

export type PhotoLoadErrorCode = "heic" | "not-image" | "fetch-failed" | "too-large" | "blocked";

export class PhotoLoadError extends Error {
  readonly code: PhotoLoadErrorCode;

  constructor(code: PhotoLoadErrorCode, message: string = code) {
    super(message);
    this.name = "PhotoLoadError";
    this.code = code;
  }
}

const EXTENSION: Record<ImageMime, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/heic": "heic",
};

// Extensions that already name the given type; anything else gets corrected.
const MATCHING_EXTENSIONS: Record<ImageMime, readonly string[]> = {
  "image/jpeg": ["jpg", "jpeg"],
  "image/png": ["png"],
  "image/webp": ["webp"],
  "image/heic": ["heic"],
};

const IMAGE_EXTENSION = /\.(jpe?g|png|webp|heic|heif)$/i;
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/g;
const PATH_SEPARATORS = /[\\/]/g;

/** Splits on semicolons that sit outside double quotes. */
function splitParams(header: string): string[] {
  const parts: string[] = [];
  let current = "";
  let quoted = false;
  for (let i = 0; i < header.length; i++) {
    const ch = header[i];
    if (ch === "\\" && quoted && i + 1 < header.length) {
      current += ch + header[++i];
      continue;
    }
    if (ch === '"') quoted = !quoted;
    if (ch === ";" && !quoted) {
      parts.push(current);
      current = "";
    } else {
      current += ch;
    }
  }
  parts.push(current);
  return parts;
}

function unquote(value: string): string {
  const v = value.trim();
  if (v.length >= 2 && v.startsWith('"') && v.endsWith('"')) {
    return v.slice(1, -1).replace(/\\(.)/g, "$1");
  }
  return v;
}

/** Decodes an RFC 5987 ext-value (`UTF-8''caf%C3%A9.jpg`); null if malformed. */
function decodeExtValue(value: string): string | null {
  const match = /^([^']*)'[^']*'(.*)$/.exec(unquote(value));
  if (!match) return null;
  const charset = match[1].toLowerCase();
  try {
    if (charset === "iso-8859-1") {
      return match[2].replace(/%([0-9a-f]{2})/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
    }
    return decodeURIComponent(match[2]);
  } catch {
    return null;
  }
}

/** Extracts the filename from a Content-Disposition header; `filename*` beats `filename`. */
export function filenameFromContentDisposition(header: string | null): string | null {
  if (!header) return null;
  let plain: string | null = null;
  let extended: string | null = null;
  for (const part of splitParams(header).slice(1)) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    const key = part.slice(0, eq).trim().toLowerCase();
    const value = part.slice(eq + 1);
    if (key === "filename*") {
      extended ??= decodeExtValue(value);
    } else if (key === "filename") {
      plain ??= unquote(value);
    }
  }
  const name = extended ?? plain;
  return name ? name : null;
}

function sanitizeName(name: string): string {
  return name.replace(CONTROL_CHARS, "").replace(PATH_SEPARATORS, "").trim();
}

function timestampName(ext: string): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  const date = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`;
  const time = `${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  return `photo-${date}-${time}.${ext}`;
}

function filenameFromUrl(url: string): string | null {
  let last: string;
  try {
    last = new URL(url).pathname.split("/").pop() ?? "";
  } catch {
    return null;
  }
  try {
    last = decodeURIComponent(last);
  } catch {
    // keep the undecoded segment
  }
  return IMAGE_EXTENSION.test(last) ? last : null;
}

/** Makes the extension agree with the sniffed type, adding one if missing. */
function withCorrectExtension(name: string, mime: ImageMime): string {
  const ext = EXTENSION[mime];
  const dot = name.lastIndexOf(".");
  if (dot > 0) {
    const current = name.slice(dot + 1).toLowerCase();
    if (MATCHING_EXTENSIONS[mime].includes(current)) return name;
    if (IMAGE_EXTENSION.test(name)) return `${name.slice(0, dot)}.${ext}`;
  }
  return `${name}.${ext}`;
}

function finalizeName(candidates: (string | null | undefined)[], mime: ImageMime): string {
  for (const candidate of candidates) {
    const clean = candidate ? sanitizeName(candidate) : "";
    if (clean && clean !== "." && clean !== "..") return withCorrectExtension(clean, mime);
  }
  return timestampName(EXTENSION[mime]);
}

function classify(bytes: Uint8Array): ImageMime {
  const mime = detectImageType(bytes);
  if (mime === null) throw new PhotoLoadError("not-image");
  if (mime === "image/heic") throw new PhotoLoadError("heic");
  return mime;
}

function errorForStatus(status: number): PhotoLoadError {
  if (status === 413) return new PhotoLoadError("too-large");
  if (status === 403) return new PhotoLoadError("blocked");
  if (status === 415) return new PhotoLoadError("not-image");
  return new PhotoLoadError("fetch-failed", `photo request failed with status ${status}`);
}

export async function loadPhoto(
  item: Extract<DropItem, { kind: "file" | "url" }>,
  fetchFn: typeof fetch = fetch,
): Promise<LoadedPhoto> {
  if (item.kind === "file") {
    const bytes = new Uint8Array(await item.file.arrayBuffer());
    const mime = classify(bytes);
    return { bytes, mime, filename: finalizeName([item.file.name], mime) };
  }

  let response: Response;
  let bytes: Uint8Array;
  try {
    response = await fetchFn("/api/photo?url=" + encodeURIComponent(item.url), { credentials: "same-origin" });
    if (!response.ok) throw errorForStatus(response.status);
    bytes = new Uint8Array(await response.arrayBuffer());
  } catch (e) {
    if (e instanceof PhotoLoadError) throw e;
    throw new PhotoLoadError("fetch-failed", e instanceof Error ? e.message : "photo request failed");
  }

  const mime = classify(bytes);
  const filename = finalizeName(
    [filenameFromContentDisposition(response.headers.get("content-disposition")), filenameFromUrl(item.url)],
    mime,
  );
  return { bytes, mime, filename };
}
