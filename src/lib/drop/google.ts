/**
 * True when `url` points at Google's image CDN (googleusercontent.com subdomains
 * and usercontent.google.com, including photos.fife.usercontent.google.com).
 * Matches on the parsed hostname, never a substring of the URL.
 */
export function isGooglePhotoUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
  const host = parsed.hostname.toLowerCase();
  return (
    host.endsWith(".googleusercontent.com") ||
    host === "usercontent.google.com" ||
    host.endsWith(".usercontent.google.com")
  );
}
