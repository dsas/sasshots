import { useState } from "react";
import ConnectForm from "./components/ConnectForm";
import PostScreen, { type PostStatus } from "./components/PostScreen";
import SiteMenu from "./components/SiteMenu";
import { loadConnection, type Connection } from "./lib/connection/storage";

export default function App() {
  const [connection, setConnection] = useState<Connection | null>(loadConnection);
  const [editing, setEditing] = useState(false);
  const [postStatus, setPostStatus] = useState<PostStatus>({ hasPost: false, busy: false });

  if (!connection || editing) {
    return (
      <ConnectForm
        initial={connection ?? undefined}
        onCancel={connection ? () => setEditing(false) : undefined}
        onConnected={(c) => {
          setConnection(c);
          setEditing(false);
        }}
      />
    );
  }

  return (
    <>
      <header className="app-header">
        <span className="app-name">Sasshots</span>
        <SiteMenu
          connection={connection}
          disabled={postStatus.busy}
          hasPost={postStatus.hasPost}
          onEdit={() => setEditing(true)}
          onDisconnect={() => {
            setConnection(null);
            setEditing(false);
          }}
        />
      </header>
      <main className="app-main">
        <PostScreen connection={connection} onStatusChange={setPostStatus} />
      </main>
    </>
  );
}
