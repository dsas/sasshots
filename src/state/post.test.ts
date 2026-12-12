import { describe, expect, test } from "vitest";
import type { DropItem } from "../lib/drop/parse-drop";
import type { LoadedPhoto } from "../lib/photos/load-photo";
import {
  effectiveFeaturedId,
  initialPost,
  postFormat,
  postReducer,
  type PostAction,
  type PostState,
} from "./post";

const NOW = new Date("2026-01-02T03:04:05Z");
const source: DropItem = { kind: "url", url: "https://example.com/a.jpg" };
const photo: LoadedPhoto = { bytes: new Uint8Array([1, 2, 3]), mime: "image/jpeg", filename: "a.jpg" };

function run(actions: PostAction[], start: PostState = initialPost(NOW)): PostState {
  return actions.reduce(postReducer, start);
}

function add(...ids: string[]): PostAction {
  return { type: "addPhotos", entries: ids.map((id) => ({ id, source })) };
}

function ids(state: PostState): string[] {
  return state.photos.map((p) => p.id);
}

describe("initialPost", () => {
  test("defaults", () => {
    const s = initialPost(NOW);
    expect(s.strip).toBe(true);
    expect(s.mode).toBe("publish");
    expect(s.date).toEqual(NOW);
    expect(s.photos).toEqual([]);
    expect(s.featuredId).toBeNull();
    expect(s.featuredPinned).toBe(false);
    expect(s.title).toEqual({ value: "", by: "empty" });
    expect(s.tags).toEqual({ values: [], by: "empty" });
  });

  test("uses the current time when no date is given", () => {
    const before = Date.now();
    const d = initialPost().date.getTime();
    expect(d).toBeGreaterThanOrEqual(before);
    expect(d).toBeLessThanOrEqual(Date.now());
  });
});

describe("photos", () => {
  test("addPhotos appends loading entries with empty fields", () => {
    const s = run([add("a", "b")]);
    expect(s.photos).toHaveLength(2);
    expect(s.photos[0]).toMatchObject({
      id: "a",
      status: "loading",
      caption: { value: "", by: "empty" },
      alt: { value: "", by: "empty" },
    });
  });

  test("addPhotos ignores ids that already exist", () => {
    const s = run([add("a"), add("a", "b")]);
    expect(ids(s)).toEqual(["a", "b"]);
  });

  test("photoLoaded marks ready and stores photo and previewUrl", () => {
    const s = run([add("a"), { type: "photoLoaded", id: "a", photo, previewUrl: "blob:x" }]);
    expect(s.photos[0]).toMatchObject({ status: "ready", photo, previewUrl: "blob:x" });
  });

  test("photoFailed marks error with code, including unknown", () => {
    const s = run([
      add("a", "b"),
      { type: "photoFailed", id: "a", error: { code: "heic", message: "no" } },
      { type: "photoFailed", id: "b", error: { code: "unknown", message: "read failed" } },
    ]);
    expect(s.photos[0]).toMatchObject({ status: "error", error: { code: "heic", message: "no" } });
    expect(s.photos[1]?.error?.code).toBe("unknown");
  });

  test("unknown ids are no-ops for load, fail and edits", () => {
    const start = run([add("a")]);
    const actions: PostAction[] = [
      { type: "photoLoaded", id: "zz", photo, previewUrl: "blob:x" },
      { type: "photoFailed", id: "zz", error: { code: "blocked", message: "m" } },
      { type: "editCaption", id: "zz", value: "c" },
      { type: "editAlt", id: "zz", value: "c" },
    ];
    for (const a of actions) expect(postReducer(start, a)).toEqual(start);
  });

  test("movePhoto uses array-move semantics", () => {
    const s = run([add("a", "b", "c"), { type: "movePhoto", from: 0, to: 2 }]);
    expect(ids(s)).toEqual(["b", "c", "a"]);
    expect(ids(postReducer(s, { type: "movePhoto", from: 2, to: 0 }))).toEqual(["a", "b", "c"]);
  });

  test("movePhoto with out-of-range indexes is a no-op", () => {
    const start = run([add("a", "b")]);
    for (const [from, to] of [[-1, 0], [0, 2], [2, 0], [0, -1]] as const) {
      expect(postReducer(start, { type: "movePhoto", from, to })).toBe(start);
    }
  });

  test("removePhoto removes by id and ignores unknown ids", () => {
    const start = run([add("a", "b")]);
    expect(ids(postReducer(start, { type: "removePhoto", id: "a" }))).toEqual(["b"]);
    expect(ids(postReducer(start, { type: "removePhoto", id: "zz" }))).toEqual(["a", "b"]);
  });
});

describe("postFormat", () => {
  test("0, 1 and 3 photos give null, image, gallery", () => {
    expect(postFormat(run([]))).toBeNull();
    expect(postFormat(run([add("a")]))).toBe("image");
    expect(postFormat(run([add("a", "b", "c")]))).toBe("gallery");
  });

  test("ignores photo status", () => {
    const s = run([add("a"), { type: "photoFailed", id: "a", error: { code: "heic", message: "m" } }]);
    expect(postFormat(s)).toBe("image");
  });
});

describe("featured image", () => {
  test("unpinned follows the first photo through move and remove", () => {
    let s = run([add("a", "b", "c")]);
    expect(effectiveFeaturedId(s)).toBe("a");
    s = postReducer(s, { type: "movePhoto", from: 2, to: 0 });
    expect(effectiveFeaturedId(s)).toBe("c");
    s = postReducer(s, { type: "removePhoto", id: "c" });
    expect(effectiveFeaturedId(s)).toBe("a");
  });

  test("is null with no photos", () => {
    expect(effectiveFeaturedId(initialPost(NOW))).toBeNull();
  });

  test("pinned survives reordering", () => {
    let s = run([add("a", "b", "c"), { type: "setFeatured", id: "b" }]);
    expect(effectiveFeaturedId(s)).toBe("b");
    s = postReducer(s, { type: "movePhoto", from: 1, to: 2 });
    expect(effectiveFeaturedId(s)).toBe("b");
    s = postReducer(s, { type: "movePhoto", from: 2, to: 0 });
    expect(effectiveFeaturedId(s)).toBe("b");
  });

  test("removing the pinned photo unpins and falls back to the first", () => {
    const s = run([add("a", "b", "c"), { type: "setFeatured", id: "b" }, { type: "removePhoto", id: "b" }]);
    expect(s.featuredPinned).toBe(false);
    expect(effectiveFeaturedId(s)).toBe("a");
  });

  test("removing an unpinned-other photo keeps the pin", () => {
    const s = run([add("a", "b", "c"), { type: "setFeatured", id: "b" }, { type: "removePhoto", id: "a" }]);
    expect(s.featuredPinned).toBe(true);
    expect(effectiveFeaturedId(s)).toBe("b");
  });

  test("setFeatured on an unknown id is a no-op", () => {
    const start = run([add("a")]);
    expect(postReducer(start, { type: "setFeatured", id: "zz" })).toBe(start);
  });

  test("effectiveFeaturedId falls back when the pinned photo is gone", () => {
    const s = { ...run([add("a", "b")]), featuredId: "gone", featuredPinned: true };
    expect(effectiveFeaturedId(s)).toBe("a");
  });
});

describe("user edits", () => {
  test("editTitle, editCaption, editAlt set by: user", () => {
    const s = run([add("a"), { type: "editTitle", value: "T" }, { type: "editCaption", id: "a", value: "C" }, { type: "editAlt", id: "a", value: "A" }]);
    expect(s.title).toEqual({ value: "T", by: "user" });
    expect(s.photos[0]?.caption).toEqual({ value: "C", by: "user" });
    expect(s.photos[0]?.alt).toEqual({ value: "A", by: "user" });
  });

  test("clearing to empty keeps by: user so the AI will not refill", () => {
    const s = run([
      add("a"),
      { type: "editTitle", value: "T" },
      { type: "editTitle", value: "" },
      { type: "editCaption", id: "a", value: "C" },
      { type: "editCaption", id: "a", value: "" },
      { type: "setTags", values: ["x"] },
      { type: "setTags", values: [] },
      { type: "applyAi", title: "AI", tags: ["ai"], photos: [{ id: "a", caption: "AC", alt: "AA" }] },
    ]);
    expect(s.title).toEqual({ value: "", by: "user" });
    expect(s.photos[0]?.caption).toEqual({ value: "", by: "user" });
    expect(s.tags).toEqual({ values: [], by: "user" });
    // alt was never edited, so the AI fills it
    expect(s.photos[0]?.alt).toEqual({ value: "AA", by: "ai" });
  });

  test("setDate, setStrip, setMode", () => {
    const d = new Date("2027-05-05T00:00:00Z");
    const s = run([{ type: "setDate", date: d }, { type: "setStrip", value: false }, { type: "setMode", mode: "draft" }]);
    expect(s.date).toEqual(d);
    expect(s.strip).toBe(false);
    expect(s.mode).toBe("draft");
  });
});

describe("applyAi", () => {
  const ai: PostAction = {
    type: "applyAi",
    title: "AI title",
    tags: ["one", "two"],
    photos: [{ id: "a", caption: "AI cap", alt: "AI alt" }],
  };

  test("fills empty fields and marks them ai", () => {
    const s = run([add("a"), ai]);
    expect(s.title).toEqual({ value: "AI title", by: "ai" });
    expect(s.tags).toEqual({ values: ["one", "two"], by: "ai" });
    expect(s.photos[0]?.caption).toEqual({ value: "AI cap", by: "ai" });
    expect(s.photos[0]?.alt).toEqual({ value: "AI alt", by: "ai" });
  });

  test("leaves user fields untouched", () => {
    const s = run([
      add("a"),
      { type: "editTitle", value: "mine" },
      { type: "setTags", values: ["mine"] },
      { type: "editCaption", id: "a", value: "my cap" },
      { type: "editAlt", id: "a", value: "my alt" },
      ai,
    ]);
    expect(s.title).toEqual({ value: "mine", by: "user" });
    expect(s.tags).toEqual({ values: ["mine"], by: "user" });
    expect(s.photos[0]?.caption).toEqual({ value: "my cap", by: "user" });
    expect(s.photos[0]?.alt).toEqual({ value: "my alt", by: "user" });
  });

  test("replaces earlier ai title and tags", () => {
    const s = run([
      add("a"),
      ai,
      add("b"),
      { type: "applyAi", title: "Better", tags: ["three"], photos: [] },
    ]);
    expect(s.title).toEqual({ value: "Better", by: "ai" });
    expect(s.tags).toEqual({ values: ["three"], by: "ai" });
  });

  test("does not replace earlier ai captions or alt text", () => {
    const s = run([
      add("a"),
      ai,
      { type: "applyAi", photos: [{ id: "a", caption: "Newer", alt: "Newer alt" }] },
    ]);
    expect(s.photos[0]?.caption).toEqual({ value: "AI cap", by: "ai" });
    expect(s.photos[0]?.alt).toEqual({ value: "AI alt", by: "ai" });
  });

  test("ignores ids that no longer exist", () => {
    const start = run([add("a")]);
    const s = postReducer(start, { type: "applyAi", photos: [{ id: "gone", caption: "c", alt: "a" }] });
    expect(s.photos).toEqual(start.photos);
  });

  test("ignores empty ai values without changing by", () => {
    const s = run([
      add("a"),
      { type: "applyAi", title: "", tags: [], photos: [{ id: "a", caption: "", alt: "" }] },
    ]);
    expect(s.title).toEqual({ value: "", by: "empty" });
    expect(s.tags).toEqual({ values: [], by: "empty" });
    expect(s.photos[0]?.caption).toEqual({ value: "", by: "empty" });
    expect(s.photos[0]?.alt).toEqual({ value: "", by: "empty" });
  });

  test("empty ai values do not wipe an earlier ai title", () => {
    const s = run([add("a"), ai, { type: "applyAi", title: "", tags: [], photos: [] }]);
    expect(s.title).toEqual({ value: "AI title", by: "ai" });
    expect(s.tags).toEqual({ values: ["one", "two"], by: "ai" });
  });
});

describe("purity", () => {
  test("does not mutate input state", () => {
    const start = run([add("a", "b")]);
    const snapshot = structuredClone(start);
    const actions: PostAction[] = [
      { type: "movePhoto", from: 0, to: 1 },
      { type: "removePhoto", id: "a" },
      { type: "editCaption", id: "a", value: "x" },
      { type: "applyAi", title: "t", tags: ["x"], photos: [{ id: "a", caption: "c", alt: "a" }] },
      { type: "photoLoaded", id: "a", photo, previewUrl: "blob:x" },
    ];
    for (const a of actions) postReducer(start, a);
    expect(start).toEqual(snapshot);
  });
});

describe("reset", () => {
  test("returns initialPost with the carried date", () => {
    const later = new Date("2030-01-01T00:00:00Z");
    const s = run([add("a"), { type: "editTitle", value: "T" }, { type: "setMode", mode: "draft" }, { type: "reset", now: later }]);
    expect(s).toEqual(initialPost(later));
  });
});
