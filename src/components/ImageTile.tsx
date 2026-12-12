import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { Field, PhotoEntry, PhotoEntryError } from "../state/post";
import { AiMarker } from "./Notice";

interface Props {
  entry: PhotoEntry;
  index: number;
  featured: boolean;
  /** True while a retry of a failed load is in flight. */
  retrying: boolean;
  disabled: boolean;
  onFeature: () => void;
  onRemove: () => void;
  onRetry: () => void;
  onCaption: (value: string) => void;
  onAlt: (value: string) => void;
}

const ERROR_TEXT: Record<PhotoEntryError["code"], string> = {
  heic: "HEIC isn't supported yet",
  "not-image": "This isn't a JPEG, PNG or WebP image",
  "fetch-failed": "Couldn't fetch this photo",
  "too-large": "This photo is too large",
  blocked: "This photo's address can't be fetched",
  unknown: "Couldn't read this photo",
  damaged: "This photo's file looks damaged and can't be uploaded.",
};

const RETRYABLE = new Set<PhotoEntryError["code"]>(["fetch-failed", "unknown"]);

function TileField(props: { id: string; label: string; placeholder: string; field: Field; onChange: (v: string) => void }) {
  return (
    <div className="tile-field">
      <label className="visually-hidden" htmlFor={props.id}>
        {props.label}
      </label>
      <input
        id={props.id}
        type="text"
        placeholder={props.placeholder}
        value={props.field.value}
        onChange={(e) => props.onChange(e.target.value)}
      />
      {props.field.by === "ai" && <AiMarker />}
    </div>
  );
}

export default function ImageTile(props: Props) {
  const { entry, index, featured, retrying, disabled } = props;
  const n = index + 1;
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({
    id: entry.id,
    disabled,
  });

  const loading = entry.status === "loading" || retrying;
  const error = !loading && entry.status === "error" ? entry.error : undefined;

  return (
    <li
      ref={setNodeRef}
      className={`tile${isDragging ? " is-dragging" : ""}`}
      style={{ transform: CSS.Transform.toString(transform), transition }}
    >
      <div className="thumb">
        {loading && <span className="thumb-status">Loading…</span>}
        {!loading && entry.status === "ready" && entry.previewUrl && (
          <img src={entry.previewUrl} alt="" draggable={false} />
        )}
        {error && (
          <div className="thumb-error">
            <span>{ERROR_TEXT[error.code]}</span>
            {RETRYABLE.has(error.code) && (
              <button type="button" onClick={props.onRetry}>
                Retry
              </button>
            )}
          </div>
        )}
        <button
          type="button"
          className={`tile-star${featured ? " on" : ""}`}
          aria-label={featured ? "Featured" : "Make featured"}
          onClick={props.onFeature}
        >
          {featured ? "★ Featured" : "☆"}
        </button>
        <button type="button" className="tile-remove" aria-label={`Remove photo ${n}`} onClick={props.onRemove}>
          ×
        </button>
        <button
          type="button"
          ref={setActivatorNodeRef}
          className="tile-grip"
          {...attributes}
          {...listeners}
          disabled={disabled}
          aria-label={`Reorder photo ${n}`}
        >
          ⠿
        </button>
      </div>
      <TileField
        id={`caption-${entry.id}`}
        label={`Caption for photo ${n}`}
        placeholder="Caption…"
        field={entry.caption}
        onChange={props.onCaption}
      />
      <TileField
        id={`alt-${entry.id}`}
        label={`Alt text for photo ${n}`}
        placeholder="Alt text…"
        field={entry.alt}
        onChange={props.onAlt}
      />
    </li>
  );
}
