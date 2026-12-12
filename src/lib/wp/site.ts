const SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;

/**
 * Turns whatever the user typed into a canonical site URL: scheme included
 * (https:// when missing, http:// kept), host lower-cased, path case kept,
 * query/hash/trailing slashes dropped. Throws when the input is not a URL.
 */
export function normalizeSiteUrl(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) throw new Error("Enter your site address.");
  let url: URL;
  try {
    url = new URL(SCHEME.test(trimmed) ? trimmed : `https://${trimmed}`);
  } catch {
    throw new Error(`"${trimmed}" is not a valid site address.`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error(`"${trimmed}" is not a valid site address.`);
  }
  return url.origin + url.pathname.replace(/\/+$/, "");
}

/**
 * On an https page the browser blocks plain-http requests (mixed content, and
 * the CSP's `connect-src https:`), so an http:// site address could never be
 * probed. Rewrites it to https:// in that case; on an http page (local dev,
 * Playground) the address is returned unchanged. Takes a normalized URL.
 */
export function upgradeForOrigin(siteUrl: string, pageProtocol: string): string {
  if (pageProtocol !== "https:" || !/^http:\/\//i.test(siteUrl)) return siteUrl;
  return `https://${siteUrl.slice("http://".length)}`;
}

type Probe = { url: string; kind: "pretty" | "query" };

/**
 * Where a successful probe really answered, or null if this candidate is not
 * a usable root. Fetch follows redirects (http to https, apex to www), and a
 * later authenticated cross-origin request cannot, so the root we hand back
 * must be the URL that answered. An empty `res.url` (test stubs) means the
 * candidate itself.
 */
function resolveRoot(probe: Probe, res: Response): string | null {
  if (!res.url) return probe.url;
  let answered: URL;
  try {
    answered = new URL(res.url);
  } catch {
    return null;
  }
  // Never let the password travel over plain http after an https candidate.
  if (probe.url.startsWith("https:") && answered.protocol !== "https:") return null;
  if (answered.protocol !== "https:" && answered.protocol !== "http:") return null;
  if (probe.kind === "pretty") {
    return answered.pathname.endsWith("/wp-json/") ? answered.origin + answered.pathname : null;
  }
  const params = [...answered.searchParams];
  const exact = params.length === 1 && params[0][0] === "rest_route" && params[0][1] === "/";
  return exact ? `${answered.origin}${answered.pathname}?rest_route=/` : null;
}

async function probeRoot(probe: Probe, fetchFn: typeof fetch): Promise<string | null> {
  try {
    // Plain GET: no credentials and no auth header, so no secret can leak to
    // a URL that turns out not to be the user's WordPress site.
    const res = await fetchFn(probe.url, {
      method: "GET",
      credentials: "omit",
      headers: { Accept: "application/json" },
    });
    if (res.status !== 200) return null;
    const body: unknown = await res.json();
    const namespaces = (body as { namespaces?: unknown } | null)?.namespaces;
    if (!Array.isArray(namespaces) || !namespaces.includes("wp/v2")) return null;
    return resolveRoot(probe, res);
  } catch {
    return null;
  }
}

/**
 * Finds the REST API root for a site. The Link header on the home page is not
 * readable cross-origin (no CORS headers), so probe the two standard roots.
 * Returns the root after any redirects, never an https-to-http downgrade.
 */
export async function discoverRestRoot(
  siteUrl: string,
  fetchFn: typeof fetch = (...args) => fetch(...args),
): Promise<string> {
  const base = siteUrl.replace(/\/+$/, "");
  const probes: Probe[] = [
    { url: `${base}/wp-json/`, kind: "pretty" },
    { url: `${base}/?rest_route=/`, kind: "query" },
  ];
  for (const probe of probes) {
    const root = await probeRoot(probe, fetchFn);
    if (root) return root;
  }
  throw new Error(
    `Could not find the WordPress REST API at ${base}. Check the address, and that the REST API is enabled.`,
  );
}

/** Builds a REST URL from a discovered root; `path` looks like "wp/v2/posts". */
export function restUrl(
  root: string,
  path: string,
  query: Record<string, string | number> = {},
): string {
  const extra = new URLSearchParams(
    Object.entries(query).map(([k, v]) => [k, String(v)]),
  ).toString();
  const marker = "rest_route=";
  const at = root.indexOf(marker);
  if (at !== -1) {
    const prefix = root.slice(0, at + marker.length);
    const route = encodeURIComponent(`/${path.replace(/^\/+/, "")}`);
    return `${prefix}${route}${extra ? `&${extra}` : ""}`;
  }
  return `${root}${path.replace(/^\/+/, "")}${extra ? `?${extra}` : ""}`;
}
