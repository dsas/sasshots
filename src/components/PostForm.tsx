import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type Announcements,
  type DragEndEvent,
  type UniqueIdentifier,
} from "@dnd-kit/core";
import { rectSortingStrategy, SortableContext, sortableKeyboardCoordinates } from "@dnd-kit/sortable";
import { effectiveFeaturedId, postFormat, type PostAction, type PostState } from "../state/post";
import ImageTile from "./ImageTile";
import { AiMarker } from "./Notice";
import SubmitButton from "./SubmitButton";
import TagInput from "./TagInput";

interface Props {
  state: PostState;
  dispatch: (a: PostAction) => void;
  /** Every control is disabled: while submitting, or while a failed submit is held. */
  frozen: boolean;
  canSubmit: boolean;
  /** A quiet note beside the submit button saying why it is disabled. */
  submitHint: string | null;
  retrying: ReadonlySet<string>;
  tagSuggestions: string[];
  onSubmit: () => void;
  onRemove: (id: string) => void;
  onRetry: (id: string) => void;
}

const pad = (n: number) => String(n).padStart(2, "0");

/** `YYYY-MM-DDTHH:mm` in local time, for `<input type="datetime-local">`. */
export function toLocalInputValue(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Parses a datetime-local value as local time; null when empty or malformed. */
export function fromLocalInputValue(value: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?/.exec(value);
  if (!m) return null;
  const [, y, mo, d, h, mi, s] = m;
  const date = new Date(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s ?? 0));
  return Number.isNaN(date.getTime()) ? null : date;
}

function formatLabel(state: PostState): string {
  return postFormat(state) === "gallery" ? `Gallery · ${state.photos.length} images` : "Image";
}

export default function PostForm(props: Props) {
  const { state, dispatch, frozen } = props;
  const featuredId = effectiveFeaturedId(state);
  const ids = state.photos.map((p) => p.id);
  const position = (id: UniqueIdentifier) => ids.indexOf(String(id)) + 1;

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const announcements: Announcements = {
    onDragStart: ({ active }) => `Picked up photo ${position(active.id)}.`,
    onDragOver: ({ active, over }) =>
      over ? `Photo ${position(active.id)} is over position ${position(over.id)}.` : undefined,
    onDragEnd: ({ active, over }) =>
      over ? `Photo ${position(active.id)} dropped at position ${position(over.id)}.` : "Photo dropped.",
    onDragCancel: ({ active }) => `Reordering cancelled. Photo ${position(active.id)} stayed in place.`,
  };

  function onDragEnd({ active, over }: DragEndEvent) {
    if (!over || active.id === over.id) return;
    dispatch({ type: "movePhoto", from: ids.indexOf(String(active.id)), to: ids.indexOf(String(over.id)) });
  }

  return (
    <form className="post-card" onSubmit={(e) => e.preventDefault()}>
      <fieldset className="post-fields" disabled={frozen}>
        <legend className="visually-hidden">Post</legend>
        <div className="row">
          <label htmlFor="post-title">Title</label>
          <input
            id="post-title"
            className="grow"
            type="text"
            value={state.title.value}
            onChange={(e) => dispatch({ type: "editTitle", value: e.target.value })}
          />
          {state.title.by === "ai" && <AiMarker />}
          <span className="badge">{formatLabel(state)}</span>
        </div>

        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragEnd={onDragEnd}
          accessibility={{ announcements }}
        >
          <SortableContext items={ids} strategy={rectSortingStrategy}>
            <ul className="tiles" aria-label="Photos">
              {state.photos.map((entry, index) => (
                <ImageTile
                  key={entry.id}
                  entry={entry}
                  index={index}
                  featured={entry.id === featuredId}
                  retrying={props.retrying.has(entry.id)}
                  disabled={frozen}
                  onFeature={() => dispatch({ type: "setFeatured", id: entry.id })}
                  onRemove={() => props.onRemove(entry.id)}
                  onRetry={() => props.onRetry(entry.id)}
                  onCaption={(value) => dispatch({ type: "editCaption", id: entry.id, value })}
                  onAlt={(value) => dispatch({ type: "editAlt", id: entry.id, value })}
                />
              ))}
            </ul>
          </SortableContext>
        </DndContext>

        <div className="row">
          <label htmlFor="post-date">Date</label>
          <input
            id="post-date"
            type="datetime-local"
            value={toLocalInputValue(state.date)}
            onChange={(e) => {
              const date = fromLocalInputValue(e.target.value);
              if (date) dispatch({ type: "setDate", date });
            }}
          />
          <TagInput
            values={state.tags.values}
            byAi={state.tags.by === "ai"}
            suggestions={props.tagSuggestions}
            onChange={(values) => dispatch({ type: "setTags", values })}
          />
        </div>

        <div className="row">
          <input
            id="post-strip"
            type="checkbox"
            checked={state.strip}
            onChange={(e) => dispatch({ type: "setStrip", value: e.target.checked })}
          />
          <label htmlFor="post-strip">Strip location &amp; metadata from these photos</label>
        </div>

        <div className="row row-end">
          {props.submitHint && <p className="submit-hint">{props.submitHint}</p>}
          <SubmitButton
            mode={state.mode}
            onModeChange={(mode) => dispatch({ type: "setMode", mode })}
            onSubmit={props.onSubmit}
            disabled={!props.canSubmit}
          />
        </div>
      </fieldset>
    </form>
  );
}
