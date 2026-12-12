import type { LoadedPhoto } from "../photos/load-photo";

const MAX_EDGE = 1024;
const JPEG_QUALITY = 0.8;

/** Scale (w, h) so the long edge is at most `max`. Never upscales. */
export function fitWithin(
  w: number,
  h: number,
  max: number,
): { width: number; height: number } {
  const long = Math.max(w, h);
  if (long <= max) return { width: w, height: h };
  const scale = max / long;
  return {
    width: Math.max(1, Math.round(w * scale)),
    height: Math.max(1, Math.round(h * scale)),
  };
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => {
      const url = reader.result as string;
      resolve(url.slice(url.indexOf(",") + 1));
    };
    reader.readAsDataURL(blob);
  });
}

/**
 * Browser-only. Re-encodes a photo as a JPEG of at most 1024px on the long
 * edge. Drawing through a canvas drops all metadata (EXIF, GPS). Returns
 * base64 without a data-URL prefix.
 */
export async function makeAiPreview(photo: LoadedPhoto): Promise<string> {
  const bitmap = await createImageBitmap(
    new Blob([photo.bytes as BlobPart], { type: photo.mime }),
  );
  try {
    const { width, height } = fitWithin(bitmap.width, bitmap.height, MAX_EDGE);
    let blob: Blob;
    if (typeof OffscreenCanvas !== "undefined") {
      const canvas = new OffscreenCanvas(width, height);
      canvas.getContext("2d")!.drawImage(bitmap, 0, 0, width, height);
      blob = await canvas.convertToBlob({
        type: "image/jpeg",
        quality: JPEG_QUALITY,
      });
    } else {
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      canvas.getContext("2d")!.drawImage(bitmap, 0, 0, width, height);
      blob = await new Promise<Blob>((resolve, reject) =>
        canvas.toBlob(
          (b) => (b ? resolve(b) : reject(new Error("Could not encode preview"))),
          "image/jpeg",
          JPEG_QUALITY,
        ),
      );
    }
    return await blobToBase64(blob);
  } finally {
    bitmap.close();
  }
}
