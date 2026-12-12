// Dev-only: serves /api/photo from the Vite dev server through the same
// handler Spacefast runs in production.
import type { Connect } from "vite";
import { resolveViaDoh } from "../functions/_lib/address-guard";
import { handlePhotoRequest } from "../functions/_lib/photo-proxy";

// @types/node is not a dependency, so Connect's Node request/response types
// resolve to nothing. These describe only the members used here.
interface NodeReq {
  url?: string;
  method?: string;
  headers: Record<string, string | string[] | undefined>;
}
interface NodeRes {
  statusCode: number;
  headersSent: boolean;
  setHeader(name: string, value: string): void;
  write(chunk: Uint8Array): boolean;
  end(body?: string): void;
  destroy(): void;
  on(event: "close", listener: () => void): void;
}

export function photoDevMiddleware(): Connect.NextHandleFunction {
  const handler = async (req: NodeReq, res: NodeRes, next: () => void) => {
    const host = req.headers.host ?? "localhost";
    const url = new URL(req.url ?? "/", `http://${host}`);
    if (url.pathname !== "/api/photo") return next();

    try {
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) {
        if (typeof v === "string") headers.set(k, v);
        else if (Array.isArray(v)) headers.set(k, v.join(", "));
      }
      const request = new Request(url, { method: req.method, headers });
      const response = await handlePhotoRequest(request, {
        fetch: (input, init) => fetch(input, init),
        resolve: (h) => resolveViaDoh(h, fetch),
      });

      res.statusCode = response.status;
      response.headers.forEach((value, key) => res.setHeader(key, value));
      if (!response.body) return res.end();

      const reader = response.body.getReader();
      res.on("close", () => void reader.cancel().catch(() => {}));
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        res.write(value);
      }
      res.end();
    } catch {
      // Size cap exceeded mid-stream (or the client went away): drop the connection.
      if (!res.headersSent) {
        res.statusCode = 502;
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ error: "upstream-error" }));
      } else {
        res.destroy();
      }
    }
  };
  return handler as unknown as Connect.NextHandleFunction;
}
