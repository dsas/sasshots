import { basicAuthHeader } from "./auth";
import { restUrl } from "./site";
import {
  WpError,
  type NewPost,
  type WpApi,
  type WpMedia,
  type WpPost,
  type WpTag,
} from "./types";

export { WpError } from "./types";
export type { NewPost, WpApi, WpMedia, WpPost, WpTag } from "./types";

export interface WpConnection {
  restRoot: string;
  username: string;
  appPassword: string;
}

interface RequestOptions {
  query?: Record<string, string | number>;
  json?: unknown;
  body?: BodyInit;
  headers?: Record<string, string>;
}

interface Reply {
  data: unknown;
  headers: Headers;
}

const invalid = (what: string) =>
  new WpError(
    0,
    "invalid_response",
    `WordPress sent back an unexpected response (${what}).`,
  );

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function parseTag(v: unknown): WpTag {
  if (!isRecord(v) || typeof v.id !== "number" || typeof v.name !== "string") {
    throw invalid("tag");
  }
  return { id: v.id, name: v.name };
}

function parseMedia(v: unknown): WpMedia {
  if (
    !isRecord(v) ||
    typeof v.id !== "number" ||
    typeof v.source_url !== "string"
  ) {
    throw invalid("media");
  }
  const media: WpMedia = { id: v.id, source_url: v.source_url };
  if (isRecord(v.media_details)) {
    media.media_details = v.media_details as WpMedia["media_details"];
  }
  return media;
}

function parsePost(v: unknown): WpPost {
  if (
    !isRecord(v) ||
    typeof v.id !== "number" ||
    typeof v.link !== "string" ||
    typeof v.status !== "string"
  ) {
    throw invalid("post");
  }
  return { id: v.id, link: v.link, status: v.status };
}

/** Characters RFC 5987 allows unescaped in an ext-value (encodeURIComponent keeps `!'()*`). */
const encodeExtValue = (s: string) =>
  encodeURIComponent(s).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );

/**
 * `Content-Disposition` for an upload. The quoted `filename` is always plain
 * printable ASCII (header values must be; quotes, backslashes, control and
 * non-ASCII characters become `_`, the extension survives). When that changed
 * anything, the exact name goes in `filename*` as well.
 */
function contentDisposition(filename: string): string {
  const ascii = Array.from(filename, (ch) =>
    /^[\x20-\x7e]$/.test(ch) && ch !== '"' && ch !== "\\" ? ch : "_",
  ).join("");
  const base = `attachment; filename="${ascii}"`;
  return ascii === filename
    ? base
    : `${base}; filename*=UTF-8''${encodeExtValue(filename)}`;
}

export function createWpClient(
  conn: WpConnection,
  fetchFn: typeof fetch = (...args) => fetch(...args),
): WpApi {
  const authorization = basicAuthHeader(conn.username, conn.appPassword);

  async function request(
    method: string,
    path: string,
    opts: RequestOptions = {},
  ): Promise<Reply> {
    const headers: Record<string, string> = {
      Accept: "application/json",
      Authorization: authorization,
      ...opts.headers,
    };
    let body = opts.body;
    if (opts.json !== undefined) {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(opts.json);
    }

    let res: Response;
    try {
      res = await fetchFn(restUrl(conn.restRoot, path, opts.query), {
        method,
        headers,
        body,
        credentials: "omit",
      });
    } catch {
      // Deliberately drops the original message: nothing from the request may echo back.
      throw new WpError(
        0,
        "network_error",
        "Could not reach the site. Check your connection and that the site allows requests from this page.",
      );
    }

    let text = "";
    try {
      text = await res.text();
    } catch {
      // Treated like an empty body below.
    }
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      data = undefined;
    }

    if (!res.ok) {
      if (
        isRecord(data) &&
        typeof data.code === "string" &&
        typeof data.message === "string"
      ) {
        throw new WpError(res.status, data.code, data.message, data.data);
      }
      throw new WpError(
        res.status,
        `http_${res.status}`,
        `The site answered with HTTP ${res.status}.`,
      );
    }
    if (data === undefined) throw invalid("not JSON");
    return { data, headers: res.headers };
  }

  return {
    async me() {
      const { data } = await request("GET", "wp/v2/users/me", {
        query: { context: "edit" },
      });
      if (
        !isRecord(data) ||
        typeof data.id !== "number" ||
        typeof data.name !== "string"
      ) {
        throw invalid("user");
      }
      return { id: data.id, name: data.name };
    },

    async listTags() {
      const tags: WpTag[] = [];
      for (let page = 1; ; page++) {
        const { data, headers } = await request("GET", "wp/v2/tags", {
          query: { per_page: 100, page },
        });
        if (!Array.isArray(data)) throw invalid("tags");
        tags.push(...data.map(parseTag));
        const totalPages = Number.parseInt(
          headers.get("x-wp-totalpages") ?? "",
          10,
        );
        if (!(totalPages > page)) return tags;
      }
    },

    async createTag(name) {
      try {
        const { data } = await request("POST", "wp/v2/tags", {
          json: { name },
        });
        return parseTag(data);
      } catch (e) {
        if (
          e instanceof WpError &&
          e.status === 400 &&
          e.code === "term_exists"
        ) {
          const termId = isRecord(e.data) ? e.data.term_id : undefined;
          if (typeof termId === "number") return { id: termId, name };
        }
        throw e;
      }
    },

    async uploadMedia(bytes, filename, mime) {
      const { data } = await request("POST", "wp/v2/media", {
        body: bytes as BodyInit,
        headers: {
          "Content-Type": mime,
          "Content-Disposition": contentDisposition(filename),
        },
      });
      return parseMedia(data);
    },

    async updateMedia(id, patch) {
      const { data } = await request("POST", `wp/v2/media/${id}`, {
        json: patch,
      });
      return parseMedia(data);
    },

    async createPost(p: NewPost) {
      const { data } = await request("POST", "wp/v2/posts", { json: p });
      return parsePost(data);
    },
  };
}

/** wp-admin edit screen for a post. */
export function editLink(siteUrl: string, postId: number): string {
  return `${siteUrl.replace(/\/+$/, "")}/wp-admin/post.php?post=${postId}&action=edit`;
}
