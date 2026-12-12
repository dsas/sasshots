import { APIUserAbortError } from "@anthropic-ai/sdk";
import { describe, expect, test, vi } from "vitest";
import { AiError, type AiFill, type AiInput } from "../lib/ai/claude";
import type { DropItem } from "../lib/drop/parse-drop";
import type { LoadedPhoto } from "../lib/photos/load-photo";
import { runAiForBatch } from "./ai-runner";
import { initialPost, postReducer, type PostAction, type PostState } from "./post";

const source: DropItem = { kind: "url", url: "https://example.com/a.jpg" };
const photo: LoadedPhoto = { bytes: new Uint8Array([1]), mime: "image/jpeg", filename: "a.jpg" };

function build(ids: string[], extra: PostAction[] = []): PostState {
  const actions: PostAction[] = [
    { type: "addPhotos", entries: ids.map((id) => ({ id, source })) },
    ...ids.map((id): PostAction => ({ type: "photoLoaded", id, photo, previewUrl: `blob:${id}` })),
    ...extra,
  ];
  return actions.reduce(postReducer, initialPost(new Date("2026-01-02T03:04:05Z")));
}

const fill: AiFill = {
  title: "AI title",
  tags: ["ai-tag"],
  images: [
    { caption: "cap a", alt: "alt a" },
    { caption: "cap b", alt: "alt b" },
  ],
};

function setup(overrides: Partial<Parameters<typeof runAiForBatch>[0]> = {}) {
  const dispatch = vi.fn<(a: PostAction) => void>();
  const generate = vi.fn(async (_input: AiInput) => fill);
  const preview = vi.fn(async (p: LoadedPhoto) => `jpeg-of-${p.filename}`);
  const args = {
    state: build(["a", "b"]),
    photoIds: ["a", "b"],
    apiKey: "sk-test",
    existingTags: ["x"],
    dispatch,
    signal: new AbortController().signal,
    generate: generate as never,
    preview,
    ...overrides,
  };
  return { args, dispatch, generate, preview };
}

describe("runAiForBatch", () => {
  test.each([undefined, "", "   "])("does nothing without a key (%j)", async (apiKey) => {
    const { args, dispatch, generate, preview } = setup({ apiKey });
    expect(await runAiForBatch(args)).toEqual({ ok: true });
    expect(generate).not.toHaveBeenCalled();
    expect(preview).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  test("calls generate once and dispatches one applyAi mapped to ids in order", async () => {
    const { args, dispatch, generate } = setup();
    expect(await runAiForBatch(args)).toEqual({ ok: true });
    expect(generate).toHaveBeenCalledTimes(1);
    const input = generate.mock.calls[0][0];
    expect(input.apiKey).toBe("sk-test");
    expect(input.images).toEqual([{ jpegBase64: "jpeg-of-a.jpg" }, { jpegBase64: "jpeg-of-a.jpg" }]);
    expect(input.existingTags).toEqual(["x"]);
    expect(input.captions).toEqual([null, null]);
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch).toHaveBeenCalledWith({
      type: "applyAi",
      title: "AI title",
      tags: ["ai-tag"],
      photos: [
        { id: "a", caption: "cap a", alt: "alt a" },
        { id: "b", caption: "cap b", alt: "alt b" },
      ],
    });
  });

  test("sends title, tags and captions only when the user wrote them", async () => {
    const state = build(
      ["a", "b"],
      [
        { type: "editTitle", value: "  My title " },
        { type: "setTags", values: ["mine"] },
        { type: "editCaption", id: "a", value: "user caption" },
      ],
    );
    const { args, generate } = setup({ state });
    await runAiForBatch(args);
    const input = generate.mock.calls[0][0];
    expect(input.title).toBe("  My title ");
    expect(input.tags).toEqual(["mine"]);
    expect(input.captions).toEqual(["user caption", null]);
  });

  test("omits blank user title, empty tags and AI-origin values", async () => {
    const state = build(
      ["a", "b"],
      [
        { type: "editTitle", value: "   " },
        { type: "setTags", values: [] },
        { type: "applyAi", title: "old ai", tags: ["old"], photos: [{ id: "a", caption: "ai cap", alt: "" }] },
      ],
    );
    const { args, generate } = setup({ state });
    await runAiForBatch(args);
    const input = generate.mock.calls[0][0];
    expect(input.title).toBeUndefined();
    expect(input.tags).toBeUndefined();
    expect(input.captions).toEqual([null, null]);
  });

  test("uses only ready photos from photoIds, skipping the rest", async () => {
    let state = build(["a", "b"]);
    state = postReducer(state, { type: "addPhotos", entries: [{ id: "c", source }] });
    const { args, dispatch, generate } = setup({ state, photoIds: ["a", "missing", "c", "b"] });
    await runAiForBatch(args);
    expect(generate.mock.calls[0][0].images).toHaveLength(2);
    const action = dispatch.mock.calls[0][0] as Extract<PostAction, { type: "applyAi" }>;
    expect(action.photos.map((p) => p.id)).toEqual(["a", "b"]);
  });

  test("returns ok without calling generate when no photos are usable", async () => {
    const { args, dispatch, generate } = setup({ photoIds: ["missing"] });
    expect(await runAiForBatch(args)).toEqual({ ok: true });
    expect(generate).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  test("dispatches nothing when aborted before starting", async () => {
    const ac = new AbortController();
    ac.abort();
    const { args, dispatch, generate } = setup({ signal: ac.signal });
    expect(await runAiForBatch(args)).toEqual({ ok: true });
    expect(generate).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  test("dispatches nothing when aborted while generate is pending", async () => {
    const ac = new AbortController();
    const generate = vi.fn(async () => {
      ac.abort();
      return fill;
    });
    const { args, dispatch } = setup({ signal: ac.signal, generate: generate as never });
    expect(await runAiForBatch(args)).toEqual({ ok: true });
    expect(dispatch).not.toHaveBeenCalled();
  });

  test("dispatches nothing when aborted during previews", async () => {
    const ac = new AbortController();
    const preview = vi.fn(async () => {
      ac.abort();
      return "j";
    });
    const { args, dispatch, generate } = setup({ signal: ac.signal, preview });
    expect(await runAiForBatch(args)).toEqual({ ok: true });
    expect(generate).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  test("makes previews one at a time", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const preview = vi.fn(async (p: LoadedPhoto) => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 0));
      inFlight--;
      return `jpeg-of-${p.filename}`;
    });
    const state = build(["a", "b", "c"]);
    const { args, generate } = setup({ state, photoIds: ["a", "b", "c"], preview });
    expect(await runAiForBatch(args)).toEqual({ ok: true });
    expect(preview).toHaveBeenCalledTimes(3);
    expect(maxInFlight).toBe(1);
    expect(generate.mock.calls[0][0].images).toHaveLength(3);
  });

  test("stops making previews once aborted between photos", async () => {
    const ac = new AbortController();
    const preview = vi.fn(async () => {
      ac.abort();
      return "j";
    });
    const state = build(["a", "b", "c"]);
    const { args, dispatch, generate } = setup({ state, photoIds: ["a", "b", "c"], signal: ac.signal, preview });
    expect(await runAiForBatch(args)).toEqual({ ok: true });
    expect(preview).toHaveBeenCalledTimes(1);
    expect(generate).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  test("a preview failure stops further previews", async () => {
    const preview = vi.fn(async () => {
      throw new Error("canvas");
    });
    const state = build(["a", "b", "c"]);
    const { args, generate } = setup({ state, photoIds: ["a", "b", "c"], preview });
    const result = await runAiForBatch(args);
    expect(result.ok).toBe(false);
    expect(preview).toHaveBeenCalledTimes(1);
    expect(generate).not.toHaveBeenCalled();
  });

  test("swallows APIUserAbortError", async () => {
    const generate = vi.fn(async () => {
      throw new APIUserAbortError();
    });
    const { args, dispatch } = setup({ generate: generate as never });
    expect(await runAiForBatch(args)).toEqual({ ok: true });
    expect(dispatch).not.toHaveBeenCalled();
  });

  test("swallows any error thrown while aborted", async () => {
    const ac = new AbortController();
    const generate = vi.fn(async () => {
      ac.abort();
      throw new Error("boom");
    });
    const { args, dispatch } = setup({ signal: ac.signal, generate: generate as never });
    expect(await runAiForBatch(args)).toEqual({ ok: true });
    expect(dispatch).not.toHaveBeenCalled();
  });

  test("returns AiError from generate without dispatching", async () => {
    const error = new AiError("auth", "bad key");
    const generate = vi.fn(async () => {
      throw error;
    });
    const { args, dispatch } = setup({ generate: generate as never });
    expect(await runAiForBatch(args)).toEqual({ ok: false, error });
    expect(dispatch).not.toHaveBeenCalled();
  });

  test("wraps TypeError as network and other errors as invalid", async () => {
    for (const [thrown, kind] of [
      [new TypeError("Failed to fetch"), "network"],
      [new Error("weird"), "invalid"],
      ["a string", "invalid"],
    ] as const) {
      const generate = vi.fn(async () => {
        throw thrown;
      });
      const { args, dispatch } = setup({ generate: generate as never });
      const result = await runAiForBatch(args);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toBeInstanceOf(AiError);
        expect(result.error.kind).toBe(kind);
      }
      expect(dispatch).not.toHaveBeenCalled();
    }
  });

  test("preview failure returns invalid and skips generate", async () => {
    const preview = vi.fn(async () => {
      throw new Error("canvas");
    });
    const { args, dispatch, generate } = setup({ preview });
    const result = await runAiForBatch(args);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.kind).toBe("invalid");
    expect(generate).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  test("passes the abort signal to generate", async () => {
    const { args, generate } = setup();
    await runAiForBatch(args);
    expect((generate.mock.calls[0] as unknown[])[1]).toEqual({ signal: args.signal });
  });
});
