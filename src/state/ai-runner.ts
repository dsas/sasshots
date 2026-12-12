import { APIUserAbortError } from "@anthropic-ai/sdk";
import { AiError, generateFill } from "../lib/ai/claude";
import { makeAiPreview } from "../lib/ai/preview";
import type { PostAction, PostState } from "./post";

export interface RunAiArgs {
  state: PostState;
  photoIds: string[];
  apiKey: string | undefined;
  existingTags: string[];
  dispatch: (a: PostAction) => void;
  signal: AbortSignal;
  generate?: typeof generateFill;
  preview?: typeof makeAiPreview;
}

export type RunAiResult = { ok: true } | { ok: false; error: AiError };

const OK: RunAiResult = { ok: true };

/**
 * Makes previews for the batch's ready photos, asks Claude once, and dispatches
 * a single applyAi. Only what the user typed is sent as context; the reducer
 * guarantees the result never overwrites it.
 */
export async function runAiForBatch(args: RunAiArgs): Promise<RunAiResult> {
  const { state, photoIds, existingTags, dispatch, signal } = args;
  const generate = args.generate ?? generateFill;
  const preview = args.preview ?? makeAiPreview;
  const apiKey = args.apiKey?.trim() ? args.apiKey : undefined;
  if (!apiKey || signal.aborted) return OK;

  const used = photoIds.flatMap((id) => {
    const entry = state.photos.find((p) => p.id === id);
    return entry && entry.status === "ready" && entry.photo ? [{ entry, photo: entry.photo }] : [];
  });
  if (used.length === 0) return OK;

  // One at a time: each preview decodes a full-size bitmap (50–200 MB for a
  // camera original), so a parallel batch can exhaust the tab's memory.
  const previews: string[] = [];
  try {
    for (const u of used) {
      if (signal.aborted) return OK;
      previews.push(await preview(u.photo));
    }
  } catch {
    if (signal.aborted) return OK;
    return { ok: false, error: new AiError("invalid", "Could not prepare a photo for AI") };
  }
  if (signal.aborted) return OK;

  const userTitle = state.title.by === "user" && state.title.value.trim() ? state.title.value : undefined;
  const userTags = state.tags.by === "user" && state.tags.values.length > 0 ? state.tags.values : undefined;

  let fill;
  try {
    fill = await generate(
      {
        apiKey,
        images: previews.map((jpegBase64) => ({ jpegBase64 })),
        existingTags,
        ...(userTitle !== undefined ? { title: userTitle } : {}),
        ...(userTags !== undefined ? { tags: userTags } : {}),
        captions: used.map(({ entry }) =>
          entry.caption.by === "user" && entry.caption.value ? entry.caption.value : null,
        ),
      },
      { signal },
    );
  } catch (err) {
    if (signal.aborted || err instanceof APIUserAbortError) return OK;
    if (err instanceof AiError) return { ok: false, error: err };
    if (err instanceof TypeError) return { ok: false, error: new AiError("network", "Network error") };
    return { ok: false, error: new AiError("invalid", "Unexpected AI error") };
  }
  if (signal.aborted) return OK;

  dispatch({
    type: "applyAi",
    title: fill.title,
    tags: fill.tags,
    photos: used.flatMap(({ entry }, i) => {
      const img = fill.images[i];
      return img ? [{ id: entry.id, caption: img.caption, alt: img.alt }] : [];
    }),
  });
  return OK;
}
