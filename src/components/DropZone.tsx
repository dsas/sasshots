import { useEffect, useRef, useState } from "react";
import { parseDrop, type DropItem } from "../lib/drop/parse-drop";

interface Props {
  /** A post is open: the zone shrinks to a strip that says drops add to it. */
  compact: boolean;
  /** Drops and the file picker are ignored (submitting, or a failed submit is held). */
  disabled: boolean;
  onItems: (items: DropItem[]) => void;
}

export default function DropZone({ compact, disabled, onItems }: Props) {
  const [dragging, setDragging] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  // Window listeners are attached once, so they read the latest props through refs.
  const latest = useRef({ disabled, onItems });
  latest.current = { disabled, onItems };

  useEffect(() => {
    // preventDefault on both, always, so the browser never navigates to a dropped file.
    const onDragOver = (e: DragEvent) => {
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = latest.current.disabled ? "none" : "copy";
      setDragging(true);
    };
    const onDragLeave = (e: DragEvent) => {
      if (e.relatedTarget === null) setDragging(false);
    };
    const onDrop = (e: DragEvent) => {
      e.preventDefault();
      setDragging(false);
      if (latest.current.disabled || !e.dataTransfer) return;
      latest.current.onItems(parseDrop(e.dataTransfer));
    };
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("dragleave", onDragLeave);
    window.addEventListener("drop", onDrop);
    return () => {
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("dragleave", onDragLeave);
      window.removeEventListener("drop", onDrop);
    };
  }, []);

  return (
    <div className={`drop-zone${compact ? " compact" : ""}${dragging && !disabled ? " is-dragging" : ""}`}>
      <p className="drop-zone-text">
        {compact
          ? "Drop more photos to add them to this post"
          : "Drop photos here: from Google Photos in Chrome, another web page, or your computer"}
      </p>
      <button type="button" className="secondary" disabled={disabled} onClick={() => inputRef.current?.click()}>
        Choose files
      </button>
      <input
        ref={inputRef}
        type="file"
        multiple
        accept="image/jpeg,image/png,image/webp,image/heic,.heic"
        hidden
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          // Cleared so choosing the same file again still fires a change.
          e.target.value = "";
          if (!disabled && files.length > 0) onItems(files.map((file) => ({ kind: "file", file })));
        }}
      />
    </div>
  );
}
