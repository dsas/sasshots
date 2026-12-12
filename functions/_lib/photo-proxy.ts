// Guarded streaming image proxy. Runs in a Workers-style runtime and in the
// Vite dev server, so it uses only web-standard APIs. It never logs the
// target URL or any request headers.
import { isBlockedHostname, isPrivateAddress } from "./address-guard";

export const MAX_PHOTO_BYTES = 52428800;

export interface ProxyDeps {
  fetch: typeof fetch;
  resolve: (host: string) => Promise<string[]>;
  maxBytes?: number;
}

const MAX_REDIRECTS = 5;
const UPSTREAM_TIMEOUT_MS = 30_000;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const ALLOWED_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif"]);
// Same shape isBlockedHostname uses to spot numeric hosts (dotted quad, decimal, hex, octal).
const NUMERIC_HOST = /^(0x[0-9a-f]*|\d+)(\.(0x[0-9a-f]*|\d+))*$/;

function fail(status: number, error: string): Response {
  return new Response(JSON.stringify({ error }), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}

function isSameOrigin(request: Request): boolean {
  if (request.headers.get("sec-fetch-site") === "same-origin") return true;
  const origin = request.headers.get("origin");
  return origin !== null && origin === new URL(request.url).origin;
}

/** Returns an error Response when `target` must not be fetched, else null. */
async function guard(target: URL, resolve: ProxyDeps["resolve"]): Promise<Response | null> {
  if (target.protocol !== "http:" && target.protocol !== "https:") return fail(400, "bad-url");

  let host = target.hostname.toLowerCase();
  if (host.startsWith("[") && host.endsWith("]")) host = host.slice(1, -1);
  if (host.endsWith(".")) host = host.slice(0, -1);

  // IP literals first: isBlockedHostname also flags them, but a public literal
  // is allowed without DNS, so decide literals here and never reach resolve().
  if (host.includes(":") || NUMERIC_HOST.test(host)) {
    return isPrivateAddress(host) ? fail(403, "private-address") : null;
  }

  if (isBlockedHostname(host)) return fail(403, "private-address");

  let addresses: string[];
  try {
    addresses = await resolve(host);
  } catch {
    return fail(502, "unresolvable");
  }
  if (addresses.length === 0) return fail(502, "unresolvable");
  if (addresses.some(isPrivateAddress)) return fail(403, "private-address");
  return null;
}

function capStream(body: ReadableStream<Uint8Array>, maxBytes: number): ReadableStream<Uint8Array> {
  let seen = 0;
  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        seen += chunk.byteLength;
        if (seen > maxBytes) {
          controller.error(new Error("photo exceeds size limit"));
          return;
        }
        controller.enqueue(chunk);
      },
    }),
  );
}

export async function handlePhotoRequest(request: Request, deps: ProxyDeps): Promise<Response> {
  if (!isSameOrigin(request)) return fail(403, "forbidden-origin");

  const raw = new URL(request.url).searchParams.get("url");
  if (!raw) return fail(400, "bad-url");
  let target: URL;
  try {
    target = new URL(raw);
  } catch {
    return fail(400, "bad-url");
  }

  const maxBytes = deps.maxBytes ?? MAX_PHOTO_BYTES;
  // Call fetch unbound: Workers throws "Illegal invocation" for deps.fetch(...).
  const { fetch: upstreamFetch } = deps;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const blocked = await guard(target, deps.resolve);
    if (blocked) return blocked;

    let upstream: Response;
    try {
      upstream = await upstreamFetch(target.toString(), {
        method: "GET",
        redirect: "manual",
        // Fresh headers: nothing from the incoming request (cookies, auth) is forwarded.
        headers: { accept: "image/*", "user-agent": "Mozilla/5.0 (compatible; Sasshots/1.0)" },
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      });
    } catch {
      return fail(502, "upstream-error");
    }

    if (REDIRECT_STATUSES.has(upstream.status)) {
      const location = upstream.headers.get("location");
      void upstream.body?.cancel().catch(() => {});
      if (!location) return fail(502, `upstream-${upstream.status}`);
      try {
        target = new URL(location, target);
      } catch {
        return fail(400, "bad-url");
      }
      continue;
    }

    if (!upstream.ok) {
      void upstream.body?.cancel().catch(() => {});
      return fail(502, `upstream-${upstream.status}`);
    }

    // Raster types only: anything else (notably image/svg+xml) could be active
    // content on the app origin. Parameters are dropped from what we serve.
    const contentType = (upstream.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
    if (!ALLOWED_TYPES.has(contentType)) {
      void upstream.body?.cancel().catch(() => {});
      return fail(415, "not-image");
    }

    const declared = upstream.headers.get("content-length");
    if (declared !== null && Number(declared) > maxBytes) {
      void upstream.body?.cancel().catch(() => {});
      return fail(413, "too-large");
    }

    const headers = new Headers({
      "content-type": contentType,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
    });
    const disposition = upstream.headers.get("content-disposition");
    if (disposition) headers.set("content-disposition", disposition);
    if (declared !== null) headers.set("content-length", declared);

    return new Response(upstream.body ? capStream(upstream.body, maxBytes) : null, { status: 200, headers });
  }

  return fail(502, "too-many-redirects");
}
