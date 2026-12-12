export interface Connection {
  siteUrl: string;
  restRoot: string;
  username: string;
  appPassword: string;
  aiKey?: string;
}

const KEY = "sasshots.connection";

function isConnection(v: unknown): v is Connection {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return false;
  const r = v as Record<string, unknown>;
  return (
    typeof r.siteUrl === "string" &&
    typeof r.restRoot === "string" &&
    typeof r.username === "string" &&
    typeof r.appPassword === "string" &&
    (r.aiKey === undefined || typeof r.aiKey === "string")
  );
}

/** The saved connection, or null when missing, corrupt, malformed or storage is blocked. */
export function loadConnection(): Connection | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw === null) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!isConnection(parsed)) return null;
    const { siteUrl, restRoot, username, appPassword, aiKey } = parsed;
    const conn: Connection = { siteUrl, restRoot, username, appPassword };
    if (aiKey && aiKey.trim()) conn.aiKey = aiKey.trim();
    return conn;
  } catch {
    return null;
  }
}

/** Saves the connection in this browser only. Returns false when storage is unavailable or full. */
export function saveConnection(c: Connection): boolean {
  const { siteUrl, restRoot, username, appPassword } = c;
  const stored: Connection = { siteUrl, restRoot, username, appPassword };
  const aiKey = c.aiKey?.trim();
  if (aiKey) stored.aiKey = aiKey;
  try {
    localStorage.setItem(KEY, JSON.stringify(stored));
    return true;
  } catch {
    return false;
  }
}

export function clearConnection(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // Storage is blocked; there is nothing saved to clear.
  }
}
