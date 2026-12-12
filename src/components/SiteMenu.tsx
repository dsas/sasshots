import { useState } from "react";
import { clearConnection, type Connection } from "../lib/connection/storage";

interface Props {
  connection: Connection;
  onEdit: () => void;
  onDisconnect: () => void;
  /** A submit is running or a failed one is held: Edit and Disconnect would lose it. */
  disabled?: boolean;
  /** A post with photos is open; leaving asks to discard it first. */
  hasPost?: boolean;
}

function hostOf(siteUrl: string): string {
  try {
    return new URL(siteUrl).host;
  } catch {
    return siteUrl;
  }
}

export default function SiteMenu({ connection, onEdit, onDisconnect, disabled = false, hasPost = false }: Props) {
  const [open, setOpen] = useState(false);
  const host = hostOf(connection.siteUrl);

  const discardOk = () => !hasPost || window.confirm("Discard the current post?");

  function edit() {
    setOpen(false);
    if (disabled || !discardOk()) return;
    onEdit();
  }

  function disconnect() {
    setOpen(false);
    if (disabled || !discardOk()) return;
    if (!window.confirm(`Disconnect from ${host}? This removes the saved login from this browser.`)) {
      return;
    }
    clearConnection();
    onDisconnect();
  }

  return (
    <div
      className="site-menu"
      onKeyDown={(e) => {
        if (e.key === "Escape") setOpen(false);
      }}
    >
      <button
        type="button"
        className="site-menu-toggle"
        aria-haspopup="true"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        {host}
      </button>
      {open && (
        <ul className="site-menu-list">
          <li>
            <button type="button" disabled={disabled} onClick={edit}>
              Edit connection
            </button>
          </li>
          <li>
            <button type="button" disabled={disabled} onClick={edit}>
              {connection.aiKey ? "Change AI key" : "Add AI key"}
            </button>
          </li>
          <li>
            <button type="button" disabled={disabled} onClick={disconnect}>
              Disconnect
            </button>
          </li>
        </ul>
      )}
    </div>
  );
}
