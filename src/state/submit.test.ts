// @vitest-environment node
import { describe, expect, test } from "vitest";
import type { DropItem } from "../lib/drop/parse-drop";
import type { LoadedPhoto } from "../lib/photos/load-photo";
import { stripMetadata } from "../lib/strip";
import { InvalidImageError } from "../lib/strip/errors";
import { fixture } from "../lib/strip/test-helpers";
import { buildPostContent, imageUrlFor } from "../lib/wp/blocks";
import { toWpDateGmt } from "../lib/wp/dates";
import type { NewPost, WpApi, WpMedia, WpPost, WpTag } from "../lib/wp/types";
import { initialPost, postReducer, type PostAction, type PostState } from "./post";
import { SubmitError, submitPost, type SubmitEvent, type SubmitProgress } from "./submit";

const NOW = new Date("2026-03-04T05:06:07Z");
const source: DropItem = { kind: "url", url: "https://example.com/a.jpg" };
const JPG = fixture("gps-orient6.jpg");
const PNG = fixture("gps.png");

function photoFor(id: string): LoadedPhoto {
  return id === "b"
    ? { bytes: PNG, mime: "image/png", filename: "b.png" }
    : { bytes: JPG, mime: "image/jpeg", filename: `${id}.jpg` };
}

function build(ids: string[], extra: PostAction[] = []): PostState {
  const actions: PostAction[] = [
    { type: "addPhotos", entries: ids.map((id) => ({ id, source })) },
    ...ids.map((id): PostAction => ({ type: "photoLoaded", id, photo: photoFor(id), previewUrl: `blob:${id}` })),
    ...ids.flatMap((id): PostAction[] => [
      { type: "editCaption", id, value: `cap ${id}` },
      { type: "editAlt", id, value: `alt ${id}` },
    ]),
    { type: "editTitle", value: "  My post  " },
    { type: "setDate", date: NOW },
    ...extra,
  ];
  return actions.reduce(postReducer, initialPost(NOW));
}

interface Call {
  op: string;
  args: unknown[];
}

class FakeApi implements WpApi {
  calls: Call[] = [];
  failUpload: string | null = null; // filename
  failAttach: number | null = null; // media id
  failPost = false;
  private nextTag = 100;
  private nextMedia = 500;
  inFlight = 0;
  maxInFlight = 0;
  /** Optional per-filename delay so uploads can finish out of order. */
  delays: Record<string, number> = {};

  private rec(op: string, ...args: unknown[]) {
    this.calls.push({ op, args });
  }
  of(op: string): Call[] {
    return this.calls.filter((c) => c.op === op);
  }

  async me() {
    return { id: 1, name: "me" };
  }
  async listTags(): Promise<WpTag[]> {
    return [];
  }
  async createTag(name: string): Promise<WpTag> {
    this.rec("createTag", name);
    return { id: this.nextTag++, name };
  }
  async uploadMedia(bytes: Uint8Array, filename: string, mime: string): Promise<WpMedia> {
    this.rec("uploadMedia", bytes, filename, mime);
    this.inFlight++;
    this.maxInFlight = Math.max(this.maxInFlight, this.inFlight);
    try {
      const delay = this.delays[filename];
      if (delay) await new Promise((r) => setTimeout(r, delay));
      else await Promise.resolve();
      if (this.failUpload === filename) throw new Error(`upload failed: ${filename}`);
      const id = this.nextMedia++;
      return { id, source_url: `https://wp.test/${filename}` };
    } finally {
      this.inFlight--;
    }
  }
  async updateMedia(id: number, patch: { caption?: string; alt_text?: string; post?: number }): Promise<WpMedia> {
    this.rec("updateMedia", id, patch);
    if (this.failAttach === id) {
      this.failAttach = null;
      throw new Error("attach failed");
    }
    return { id, source_url: "" };
  }
  async createPost(p: NewPost): Promise<WpPost> {
    this.rec("createPost", p);
    if (this.failPost) throw new Error("post failed");
    return { id: 900, link: "https://wp.test/?p=900", status: p.status };
  }
}

async function failure(p: Promise<unknown>): Promise<SubmitError> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(SubmitError);
    return e as SubmitError;
  }
  throw new Error("expected submitPost to reject");
}

const EXISTING: WpTag[] = [
  { id: 3, name: "Beach" },
  { id: 4, name: "R&amp;D" },
];

describe("happy path with two photos", () => {
  test("uploads stripped bytes, resolves tags, creates the post, attaches media", async () => {
    const state = build(["a", "b"], [{ type: "setTags", values: ["beach", "Sunset"] }]);
    const api = new FakeApi();
    const events: SubmitEvent[] = [];
    const { post, progress } = await submitPost(state, api, EXISTING, undefined, (e) => events.push(e));

    const uploads = api.of("uploadMedia");
    expect(uploads.map((c) => c.args[1])).toEqual(["a.jpg", "b.png"]);
    expect(uploads[0]!.args[0]).toEqual(stripMetadata(JPG, "image/jpeg"));
    expect(uploads[0]!.args[0]).not.toEqual(JPG);
    expect(uploads[1]!.args[0]).toEqual(stripMetadata(PNG, "image/png"));
    expect(uploads.map((c) => c.args[2])).toEqual(["image/jpeg", "image/png"]);

    expect(api.of("createTag").map((c) => c.args[0])).toEqual(["Sunset"]);
    expect(progress.tagIds).toEqual([3, 100]);

    const mediaA = progress.media.a!;
    const mediaB = progress.media.b!;
    const expectedContent = buildPostContent([
      { id: mediaA.id, url: imageUrlFor(mediaA), alt: "alt a", caption: "cap a" },
      { id: mediaB.id, url: imageUrlFor(mediaB), alt: "alt b", caption: "cap b" },
    ]);
    expect(api.of("createPost")).toHaveLength(1);
    expect(api.of("createPost")[0]!.args[0]).toEqual({
      title: "My post",
      content: expectedContent,
      format: "gallery",
      featured_media: mediaA.id,
      tags: [3, 100],
      date_gmt: toWpDateGmt(NOW),
      status: "publish",
    });

    expect(api.of("updateMedia").map((c) => [c.args[0], c.args[1]])).toEqual([
      [mediaA.id, { caption: "cap a", alt_text: "alt a", post: 900 }],
      [mediaB.id, { caption: "cap b", alt_text: "alt b", post: 900 }],
    ]);
    expect(post).toEqual({ id: 900, link: "https://wp.test/?p=900", status: "publish" });
    expect(progress.post).toEqual(post);
    expect([...progress.attached].sort()).toEqual(["a", "b"]);

    expect(events.filter((e) => e.type === "step").map((e) => (e as { step: string }).step)).toEqual([
      "upload",
      "tags",
      "post",
      "attach",
    ]);
    const uploaded = events.filter((e) => e.type === "uploaded");
    expect(uploaded.map((e) => (e as { done: number }).done)).toEqual([1, 2]);
    expect(uploaded.every((e) => (e as { total: number }).total === 2)).toBe(true);
  });

  test("uses a pinned featured photo", async () => {
    const state = build(["a", "b"], [{ type: "setFeatured", id: "b" }]);
    const api = new FakeApi();
    const { progress } = await submitPost(state, api, []);
    expect((api.of("createPost")[0]!.args[0] as NewPost).featured_media).toBe(progress.media.b!.id);
  });

  test("content order follows photo order even when uploads finish out of order", async () => {
    const state = build(["a", "b"]);
    const api = new FakeApi();
    api.delays = { "a.jpg": 30 };
    const { progress } = await submitPost(state, api, []);
    expect(api.maxInFlight).toBe(2);
    const mediaA = progress.media.a!;
    const mediaB = progress.media.b!;
    expect(mediaB.id).toBeLessThan(mediaA.id); // b finished first
    const content = (api.of("createPost")[0]!.args[0] as NewPost).content;
    expect(content.indexOf(`wp-image-${mediaA.id}"`)).toBeLessThan(content.indexOf(`wp-image-${mediaB.id}"`));
    expect((api.of("createPost")[0]!.args[0] as NewPost).featured_media).toBe(mediaA.id);
  });

  test("never more than two uploads at once", async () => {
    const state = build(["a", "c", "d", "e", "f"]);
    const api = new FakeApi();
    for (const id of ["a", "c", "d", "e", "f"]) api.delays[`${id}.jpg`] = 5;
    await submitPost(state, api, []);
    expect(api.maxInFlight).toBe(2);
    expect(api.of("uploadMedia")).toHaveLength(5);
  });
});

describe("single photo", () => {
  test("draft mode sends format image and status draft", async () => {
    const state = build(["a"], [{ type: "setMode", mode: "draft" }]);
    const api = new FakeApi();
    await submitPost(state, api, []);
    const sent = api.of("createPost")[0]!.args[0] as NewPost;
    expect(sent.format).toBe("image");
    expect(sent.status).toBe("draft");
    expect(sent.tags).toEqual([]);
  });

  test("an empty title is sent as an empty string", async () => {
    const state = build(["a"], [{ type: "editTitle", value: "   " }]);
    const api = new FakeApi();
    await submitPost(state, api, []);
    expect((api.of("createPost")[0]!.args[0] as NewPost).title).toBe("");
  });
});

describe("strip", () => {
  test("strip false passes the bytes through untouched", async () => {
    const state = build(["a"], [{ type: "setStrip", value: false }]);
    const api = new FakeApi();
    await submitPost(state, api, []);
    expect(api.of("uploadMedia")[0]!.args[0]).toBe(JPG);
  });

  test("a stripping failure is a SubmitError at the upload step and nothing is uploaded unstripped", async () => {
    const state = build(["a", "b"]);
    state.photos[1] = { ...state.photos[1]!, photo: { bytes: new Uint8Array([1, 2, 3]), mime: "image/jpeg", filename: "b.jpg" } };
    const api = new FakeApi();
    const err = await failure(submitPost(state, api, []));
    expect(err.step).toBe("upload");
    expect(err.cause).toBeInstanceOf(InvalidImageError);
    expect(Object.keys(err.progress.media)).toEqual(["a"]);
    expect(api.of("uploadMedia").map((c) => c.args[1])).toEqual(["a.jpg"]);
    expect(api.of("createPost")).toHaveLength(0);
  });
});

describe("resume", () => {
  test("upload failure keeps finished uploads and a retry only uploads the rest", async () => {
    const state = build(["a", "b"]);
    const api = new FakeApi();
    api.failUpload = "b.png";
    const err = await failure(submitPost(state, api, []));
    expect(err.step).toBe("upload");
    expect(err.message).toContain("upload failed");
    expect(Object.keys(err.progress.media)).toEqual(["a"]);
    expect(err.cause).toBeInstanceOf(Error);

    api.failUpload = null;
    api.calls = [];
    const events: SubmitEvent[] = [];
    const { progress } = await submitPost(state, api, [], err.progress, (e) => events.push(e));
    expect(api.of("uploadMedia").map((c) => c.args[1])).toEqual(["b.png"]);
    expect(Object.keys(progress.media).sort()).toEqual(["a", "b"]);
    expect(api.of("createPost")).toHaveLength(1);
    // The photo skipped through progress counts toward done.
    expect(events.filter((e) => e.type === "uploaded")).toEqual([
      { type: "uploaded", photoId: "b", done: 2, total: 2 },
    ]);
  });

  test("a failed submit does not mutate the progress the caller passed in", async () => {
    const state = build(["a", "b"]);
    const api = new FakeApi();
    const given: SubmitProgress = { media: {}, stripped: {}, attached: [] };
    api.failUpload = "b.png";
    const err = await failure(submitPost(state, api, [], given));
    expect(given).toEqual({ media: {}, stripped: {}, attached: [] });
    expect(err.progress).not.toBe(given);
    expect(Object.keys(err.progress.media)).toEqual(["a"]);
  });

  test("in-flight uploads that succeed are kept when a sibling fails", async () => {
    const state = build(["a", "b"]);
    const api = new FakeApi();
    api.failUpload = "a.jpg";
    api.delays = { "b.png": 20 };
    const err = await failure(submitPost(state, api, []));
    expect(Object.keys(err.progress.media)).toEqual(["b"]);
  });

  test("a failure in attach keeps the post, and a retry does not create it again", async () => {
    const state = build(["a", "b"]);
    const api = new FakeApi();
    // Media ids are assigned in upload order: 500 for a, 501 for b.
    api.failAttach = 501;
    const err = await failure(submitPost(state, api, []));
    expect(err.step).toBe("attach");
    expect(err.progress.post?.id).toBe(900);
    expect(err.progress.attached).toEqual(["a"]);
    expect(api.of("createPost")).toHaveLength(1);

    api.calls = [];
    const { post, progress } = await submitPost(state, api, [], err.progress);
    expect(api.of("uploadMedia")).toHaveLength(0);
    expect(api.of("createTag")).toHaveLength(0);
    expect(api.of("createPost")).toHaveLength(0);
    expect(api.of("updateMedia").map((c) => c.args[0])).toEqual([501]);
    expect(post.id).toBe(900);
    expect(progress.attached.sort()).toEqual(["a", "b"]);
  });

  test("a failure creating the post is reported at the post step with tags kept", async () => {
    const state = build(["a"], [{ type: "setTags", values: ["new"] }]);
    const api = new FakeApi();
    api.failPost = true;
    const err = await failure(submitPost(state, api, []));
    expect(err.step).toBe("post");
    expect(err.progress.tagIds).toEqual([100]);
    expect(err.progress.post).toBeUndefined();

    api.failPost = false;
    api.calls = [];
    await submitPost(state, api, [], err.progress);
    expect(api.of("createTag")).toHaveLength(0);
    expect(api.of("uploadMedia")).toHaveLength(0);
    expect(api.of("createPost")).toHaveLength(1);
  });

  test("a failure creating a tag is reported at the tags step", async () => {
    const state = build(["a"], [{ type: "setTags", values: ["new"] }]);
    const api = new FakeApi();
    api.createTag = async () => {
      throw new Error("tag failed");
    };
    const err = await failure(submitPost(state, api, []));
    expect(err.step).toBe("tags");
    expect(Object.keys(err.progress.media)).toEqual(["a"]);
    expect(err.progress.tagIds).toBeUndefined();
  });
});

describe("not ready", () => {
  test("no photos throws before any API call", async () => {
    const api = new FakeApi();
    await expect(submitPost(initialPost(NOW), api, [])).rejects.toThrow();
    expect(api.calls).toEqual([]);
  });

  test("a photo that is not ready throws a plain Error before any API call", async () => {
    for (const status of ["loading", "error"] as const) {
      const state = build(["a", "b"]);
      state.photos[1] = { ...state.photos[1]!, status }; // an error entry may keep a stale photo
      const api = new FakeApi();
      const err = await submitPost(state, api, []).then(
        () => null,
        (e: unknown) => e,
      );
      expect(err).toBeInstanceOf(Error);
      expect(err).not.toBeInstanceOf(SubmitError);
      expect(api.calls).toEqual([]);
    }
  });
});

describe("tag matching", () => {
  test("decodes entities, ignores case and whitespace, dedupes and skips empties", async () => {
    const state = build(["a"], [
      { type: "setTags", values: ["  beach ", "Beach", "r&d", "", "   ", "R&D", "Fresh", "fresh "] },
    ]);
    const api = new FakeApi();
    const { progress } = await submitPost(state, api, EXISTING);
    expect(api.of("createTag").map((c) => c.args[0])).toEqual(["Fresh"]);
    expect(progress.tagIds).toEqual([3, 4, 100]);
  });

  test("matches numeric entity names", async () => {
    const state = build(["a"], [{ type: "setTags", values: ["Dean’s"] }]);
    const api = new FakeApi();
    const { progress } = await submitPost(state, api, [{ id: 8, name: "Dean&#8217;s" }]);
    expect(api.of("createTag")).toHaveLength(0);
    expect(progress.tagIds).toEqual([8]);
  });

  test("no tags gives an empty list", async () => {
    const api = new FakeApi();
    const { progress } = await submitPost(build(["a"]), api, EXISTING);
    expect(progress.tagIds).toEqual([]);
  });
});

describe("strip changes between attempts", () => {
  test("strip off, failure, then strip on with no post yet: the unstripped photo is uploaded again stripped", async () => {
    const off = build(["a", "b"], [{ type: "setStrip", value: false }]);
    const api = new FakeApi();
    api.failUpload = "b.png";
    const err = await failure(submitPost(off, api, []));
    const oldA = err.progress.media.a!;
    expect(err.progress.stripped).toEqual({ a: false });

    api.failUpload = null;
    api.calls = [];
    const on = { ...off, strip: true };
    const { progress } = await submitPost(on, api, [], err.progress);
    const uploads = api.of("uploadMedia");
    expect(uploads.map((c) => c.args[1])).toEqual(["a.jpg", "b.png"]);
    expect(uploads[0]!.args[0]).toEqual(stripMetadata(JPG, "image/jpeg"));
    expect(uploads[1]!.args[0]).toEqual(stripMetadata(PNG, "image/png"));
    expect(progress.stripped).toEqual({ a: true, b: true });
    const newA = progress.media.a!;
    expect(newA.id).not.toBe(oldA.id);
    const sent = api.of("createPost")[0]!.args[0] as NewPost;
    expect(sent.featured_media).toBe(newA.id);
    expect(sent.content).toContain(`wp-image-${newA.id}"`);
    expect(sent.content).not.toContain(`wp-image-${oldA.id}"`);
    expect(api.of("updateMedia").map((c) => c.args[0]).sort()).toEqual([newA.id, progress.media.b!.id].sort());
  });

  test("a progress with no stripped record counts as unstripped", async () => {
    const state = build(["a"]);
    const api = new FakeApi();
    const old = { media: { a: { id: 77, source_url: "https://wp.test/old.jpg" } }, attached: [] } as unknown as SubmitProgress;
    const { progress } = await submitPost(state, api, [], old);
    expect(api.of("uploadMedia")).toHaveLength(1);
    expect(progress.media.a!.id).not.toBe(77);
  });

  test("strip off, post created, attach failed, then strip on: throws before any API call", async () => {
    const off = build(["a", "b"], [{ type: "setStrip", value: false }]);
    const api = new FakeApi();
    api.failAttach = 501;
    const err = await failure(submitPost(off, api, []));
    expect(err.step).toBe("attach");

    api.calls = [];
    const caught = await submitPost({ ...off, strip: true }, api, [], err.progress).then(
      () => null,
      (e: unknown) => e,
    );
    expect(caught).toBeInstanceOf(Error);
    expect(caught).not.toBeInstanceOf(SubmitError);
    expect((caught as Error).message).toMatch(/unstripped/);
    expect(api.calls).toEqual([]);
  });

  test("strip on, failure, strip on retry: nothing is uploaded again", async () => {
    const state = build(["a", "b"]);
    const api = new FakeApi();
    api.failUpload = "b.png";
    const err = await failure(submitPost(state, api, []));
    api.failUpload = null;
    api.calls = [];
    await submitPost(state, api, [], err.progress);
    expect(api.of("uploadMedia").map((c) => c.args[1])).toEqual(["b.png"]);
  });

  test("strip off retry reuses stripped and unstripped uploads", async () => {
    const on = build(["a", "b"]);
    const api = new FakeApi();
    api.failUpload = "b.png";
    const err = await failure(submitPost(on, api, []));
    api.failUpload = null;
    api.calls = [];
    await submitPost({ ...on, strip: false }, api, [], err.progress);
    expect(api.of("uploadMedia").map((c) => c.args[1])).toEqual(["b.png"]);
  });
});
