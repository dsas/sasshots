import type { DropItem } from "../lib/drop/parse-drop";
import type { LoadedPhoto, PhotoLoadError } from "../lib/photos/load-photo";

export type Origin = "empty" | "user" | "ai";

export interface Field {
  value: string;
  by: Origin;
}

/** `damaged`: the photo loaded but its bytes can't be parsed for metadata stripping, so it can't be uploaded. */
export type PhotoEntryError = { code: PhotoLoadError["code"] | "unknown" | "damaged"; message: string };

export interface PhotoEntry {
  id: string;
  source: DropItem;
  status: "loading" | "ready" | "error";
  photo?: LoadedPhoto;
  previewUrl?: string;
  error?: PhotoEntryError;
  caption: Field;
  alt: Field;
}

export interface PostState {
  title: Field;
  photos: PhotoEntry[];
  featuredId: string | null;
  featuredPinned: boolean;
  date: Date;
  tags: { values: string[]; by: Origin };
  strip: boolean;
  mode: "publish" | "draft";
}

export type PostAction =
  | { type: "addPhotos"; entries: { id: string; source: DropItem }[] }
  | { type: "photoLoaded"; id: string; photo: LoadedPhoto; previewUrl: string }
  | { type: "photoFailed"; id: string; error: PhotoEntryError }
  | { type: "removePhoto"; id: string }
  | { type: "movePhoto"; from: number; to: number }
  | { type: "setFeatured"; id: string }
  | { type: "editTitle"; value: string }
  | { type: "editCaption"; id: string; value: string }
  | { type: "editAlt"; id: string; value: string }
  | { type: "setTags"; values: string[] }
  | { type: "setDate"; date: Date }
  | { type: "setStrip"; value: boolean }
  | { type: "setMode"; mode: "publish" | "draft" }
  | { type: "applyAi"; title?: string; tags?: string[]; photos: { id: string; caption: string; alt: string }[] }
  | { type: "reset"; now: Date };

export function initialPost(now: Date = new Date()): PostState {
  return {
    title: { value: "", by: "empty" },
    photos: [],
    featuredId: null,
    featuredPinned: false,
    date: now,
    tags: { values: [], by: "empty" },
    strip: true,
    mode: "publish",
  };
}

export function postFormat(state: PostState): "image" | "gallery" | null {
  const count = state.photos.length;
  if (count === 0) return null;
  return count === 1 ? "image" : "gallery";
}

export function effectiveFeaturedId(state: PostState): string | null {
  if (state.featuredPinned && state.featuredId !== null && state.photos.some((p) => p.id === state.featuredId)) {
    return state.featuredId;
  }
  return state.photos[0]?.id ?? null;
}

function mapPhoto(state: PostState, id: string, update: (p: PhotoEntry) => PhotoEntry): PostState {
  if (!state.photos.some((p) => p.id === id)) return state;
  return { ...state, photos: state.photos.map((p) => (p.id === id ? update(p) : p)) };
}

// Captions and alt text are filled only when empty; an earlier AI value is kept.
function fillEmpty(field: Field, value: string): Field {
  return value !== "" && field.by === "empty" ? { value, by: "ai" } : field;
}

export function postReducer(state: PostState, action: PostAction): PostState {
  switch (action.type) {
    case "addPhotos": {
      const seen = new Set(state.photos.map((p) => p.id));
      const added: PhotoEntry[] = [];
      for (const { id, source } of action.entries) {
        if (seen.has(id)) continue;
        seen.add(id);
        added.push({
          id,
          source,
          status: "loading",
          caption: { value: "", by: "empty" },
          alt: { value: "", by: "empty" },
        });
      }
      return added.length === 0 ? state : { ...state, photos: [...state.photos, ...added] };
    }
    case "photoLoaded":
      return mapPhoto(state, action.id, (p) => ({
        ...p,
        status: "ready",
        photo: action.photo,
        previewUrl: action.previewUrl,
        error: undefined,
      }));
    case "photoFailed":
      return mapPhoto(state, action.id, (p) => ({ ...p, status: "error", error: action.error }));
    case "removePhoto": {
      if (!state.photos.some((p) => p.id === action.id)) return state;
      const unpin = state.featuredPinned && state.featuredId === action.id;
      return {
        ...state,
        photos: state.photos.filter((p) => p.id !== action.id),
        featuredId: unpin ? null : state.featuredId,
        featuredPinned: unpin ? false : state.featuredPinned,
      };
    }
    case "movePhoto": {
      const { from, to } = action;
      const last = state.photos.length - 1;
      if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < 0 || from > last || to > last) {
        return state;
      }
      if (from === to) return state;
      const photos = [...state.photos];
      const [moved] = photos.splice(from, 1);
      photos.splice(to, 0, moved!);
      return { ...state, photos };
    }
    case "setFeatured":
      if (!state.photos.some((p) => p.id === action.id)) return state;
      return { ...state, featuredId: action.id, featuredPinned: true };
    case "editTitle":
      return { ...state, title: { value: action.value, by: "user" } };
    case "editCaption":
      return mapPhoto(state, action.id, (p) => ({ ...p, caption: { value: action.value, by: "user" } }));
    case "editAlt":
      return mapPhoto(state, action.id, (p) => ({ ...p, alt: { value: action.value, by: "user" } }));
    case "setTags":
      return { ...state, tags: { values: [...action.values], by: "user" } };
    case "setDate":
      return { ...state, date: action.date };
    case "setStrip":
      return { ...state, strip: action.value };
    case "setMode":
      return { ...state, mode: action.mode };
    case "applyAi": {
      const next = { ...state };
      if (action.title && state.title.by !== "user") {
        next.title = { value: action.title, by: "ai" };
      }
      if (action.tags && action.tags.length > 0 && state.tags.by !== "user") {
        next.tags = { values: [...action.tags], by: "ai" };
      }
      const byId = new Map(action.photos.map((p) => [p.id, p]));
      if (byId.size > 0) {
        next.photos = state.photos.map((p) => {
          const ai = byId.get(p.id);
          return ai ? { ...p, caption: fillEmpty(p.caption, ai.caption), alt: fillEmpty(p.alt, ai.alt) } : p;
        });
      }
      return next;
    }
    case "reset":
      return initialPost(action.now);
  }
}
