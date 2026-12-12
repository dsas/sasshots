import { isGooglePhotoUrl } from "./google";

export type DropItem =
  | { kind: "file"; file: File }
  | { kind: "url"; url: string }
  | { kind: "rejected"; reason: "blob-url" | "not-image" | "google-needs-file" };

export interface DataTransferLike {
  types: readonly string[];
  getData(type: string): string;
  files: ArrayLike<File>;
}

const IMAGE_EXTENSION = /\.(jpe?g|png|webp|heic)$/i;
const IMG_SRC_SCHEME = /^(https?|blob|data):/i;

function isHttpUrl(value: string): boolean {
  try {
    const { protocol } = new URL(value);
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

function imageSrcsFromHtml(html: string): string[] {
  if (!html) return [];
  const doc = new DOMParser().parseFromString(html, "text/html");
  const srcs: string[] = [];
  for (const img of Array.from(doc.querySelectorAll("img"))) {
    // getAttribute, not .src: the latter resolves relative values against the parser's base URL.
    const src = img.getAttribute("src")?.trim();
    if (!src || !IMG_SRC_SCHEME.test(src)) continue;
    if (/^https?:/i.test(src) && !isHttpUrl(src)) continue;
    srcs.push(src);
  }
  return srcs;
}

function urisFromList(list: string): string[] {
  return list
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"));
}

function hasImageExtension(uri: string): boolean {
  if (!isHttpUrl(uri)) return false;
  return IMAGE_EXTENSION.test(new URL(uri).pathname);
}

function classify(url: string): DropItem {
  if (/^(blob|data):/i.test(url)) return { kind: "rejected", reason: "blob-url" };
  if (isGooglePhotoUrl(url)) return { kind: "rejected", reason: "google-needs-file" };
  return { kind: "url", url };
}

export function parseDrop(dt: DataTransferLike): DropItem[] {
  if (dt.files.length > 0) {
    return Array.from(dt.files, (file) => ({ kind: "file", file }));
  }

  const uris = urisFromList(dt.getData("text/uri-list"));
  const collected = [...imageSrcsFromHtml(dt.getData("text/html")), ...uris.filter(hasImageExtension)];

  if (collected.length === 0) {
    return uris.length > 0 ? [{ kind: "rejected", reason: "not-image" }] : [];
  }

  return [...new Set(collected)].map(classify);
}
