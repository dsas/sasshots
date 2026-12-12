import { useState, type FormEvent } from "react";
import { saveConnection, type Connection } from "../lib/connection/storage";
import { createWpClient, WpError, type WpApi, type WpConnection } from "../lib/wp/client";
import { discoverRestRoot, normalizeSiteUrl, upgradeForOrigin } from "../lib/wp/site";

const GUIDE_URL = "https://make.wordpress.org/core/2020/11/05/application-passwords-integration-guide/";

interface Props {
  initial?: Partial<Connection>;
  onConnected: (c: Connection) => void;
  onCancel?: () => void;
  discover?: (siteUrl: string) => Promise<string>;
  createClient?: (c: WpConnection) => WpApi;
  /** The app's own protocol; defaults to `window.location.protocol`. */
  pageProtocol?: string;
}

export default function ConnectForm({
  initial,
  onConnected,
  onCancel,
  discover = discoverRestRoot,
  createClient = createWpClient,
  pageProtocol = window.location.protocol,
}: Props) {
  const [siteUrl, setSiteUrl] = useState(initial?.siteUrl ?? "");
  const [username, setUsername] = useState(initial?.username ?? "");
  const [appPassword, setAppPassword] = useState(initial?.appPassword ?? "");
  const [aiKey, setAiKey] = useState(initial?.aiKey ?? "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setError(null);

    let typed: string;
    try {
      typed = normalizeSiteUrl(siteUrl);
    } catch {
      setError("That doesn't look like a web address");
      return;
    }
    const normalized = upgradeForOrigin(typed, pageProtocol);
    const upgraded = normalized !== typed;

    setBusy(true);
    try {
      let restRoot: string;
      try {
        restRoot = await discover(normalized);
      } catch {
        setError(
          upgraded
            ? "Couldn't find the WordPress REST API at that address. Your site needs to be reachable over https."
            : "Couldn't find the WordPress REST API at that address",
        );
        return;
      }

      const name = username.trim();
      try {
        await createClient({ restRoot, username: name, appPassword }).me();
      } catch (err) {
        if (err instanceof WpError && err.code === "rest_not_logged_in") {
          // WordPress never checked the password: the login header was dropped
          // (often by a redirect to another host) or application passwords are off.
          setError(
            "Your site didn't accept the login. Check the address is exactly your site's, for example with or without www., and that application passwords are enabled.",
          );
        } else if (err instanceof WpError && (err.status === 401 || err.status === 403)) {
          setError("Username or application password is incorrect");
        } else {
          setError("Couldn't reach your site. Check the address and try again.");
        }
        return;
      }

      const connection: Connection = { siteUrl: normalized, restRoot, username: name, appPassword };
      if (aiKey.trim()) connection.aiKey = aiKey.trim();
      if (!saveConnection(connection)) {
        setError("Couldn't save in this browser");
        return;
      }
      onConnected(connection);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="connect">
      <form className="connect-form" onSubmit={submit}>
        <h1>Connect your site</h1>
        <p className="hint">
          Your details stay in this browser and are only sent to your own site (and to Anthropic,
          if you add a Claude key).
        </p>

        <label htmlFor="connect-site">Site address</label>
        <input
          id="connect-site"
          type="text"
          inputMode="url"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          placeholder="example.com"
          required
          value={siteUrl}
          onChange={(e) => setSiteUrl(e.target.value)}
        />

        <label htmlFor="connect-user">Username</label>
        <input
          id="connect-user"
          type="text"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          required
          value={username}
          onChange={(e) => setUsername(e.target.value)}
        />

        <label htmlFor="connect-password">Application password</label>
        <input
          id="connect-password"
          type="password"
          autoComplete="off"
          required
          value={appPassword}
          onChange={(e) => setAppPassword(e.target.value)}
        />
        <p className="hint">
          Create one in your WordPress profile.{" "}
          <a href={GUIDE_URL} target="_blank" rel="noopener noreferrer">
            How to create an application password
          </a>
        </p>

        <label htmlFor="connect-ai">Claude API key (optional)</label>
        <input
          id="connect-ai"
          type="password"
          autoComplete="off"
          value={aiKey}
          onChange={(e) => setAiKey(e.target.value)}
        />

        <button type="submit" disabled={busy}>
          {busy ? "Connecting…" : "Connect"}
        </button>
        {onCancel && (
          <button type="button" className="secondary" onClick={onCancel}>
            Cancel
          </button>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
      </form>
    </main>
  );
}
