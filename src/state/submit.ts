import { stripMetadata } from "../lib/strip";
import { buildPostContent, imageUrlFor, type BlockImage } from "../lib/wp/blocks";
import { toWpDateGmt } from "../lib/wp/dates";
import { decodeEntities } from "../lib/wp/entities";
import type { WpApi, WpMedia, WpPost, WpTag } from "../lib/wp/types";
import { effectiveFeaturedId, postFormat, type PhotoEntry, type PostState } from "./post";

export interface SubmitProgress {
  /** Uploaded media, keyed by photo id. */
  media: Record<string, WpMedia>;
  /** Whether each photo's upload was stripped, keyed by photo id. */
  stripped: Record<string, boolean>;
  /** Resolved tag ids, set once the tags step has finished. */
  tagIds?: number[];
  /** The created post, set once the post step has finished. */
  post?: WpPost;
  /** Photo ids whose media has been updated with caption, alt text and post. */
  attached: string[];
}

export type SubmitStep = "upload" | "tags" | "post" | "attach";

export class SubmitError extends Error {
  readonly step: SubmitStep;
  readonly progress: SubmitProgress;
  override readonly cause: unknown;

  constructor(step: SubmitStep, progress: SubmitProgress, cause: unknown) {
    super(cause instanceof Error && cause.message ? cause.message : `Submit failed at the ${step} step`);
    this.name = "SubmitError";
    this.step = step;
    this.progress = progress;
    this.cause = cause;
  }
}

export type SubmitEvent =
  | { type: "step"; step: SubmitStep }
  | { type: "uploaded"; photoId: string; done: number; total: number };

const UPLOAD_CONCURRENCY = 2;

const tagKey = (name: string): string => name.trim().toLowerCase();

/**
 * Runs `worker` over `items` with at most `limit` in flight. After the first
 * failure no new item starts, but items already running are awaited so their
 * results are not lost. Resolves to the first failure, if any.
 */
async function runPool<T>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<void>,
): Promise<{ failed: false } | { failed: true; error: unknown }> {
  let next = 0;
  const state: { failure: { error: unknown } | null } = { failure: null };
  const lane = async () => {
    while (state.failure === null && next < items.length) {
      const item = items[next++]!;
      try {
        await worker(item);
      } catch (error) {
        state.failure ??= { error };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, lane));
  return state.failure === null ? { failed: false } : { failed: true, error: state.failure.error };
}

function assertReady(state: PostState): void {
  if (state.photos.length === 0) throw new Error("Add at least one photo before posting");
  if (state.photos.some((p) => p.status !== "ready" || !p.photo)) {
    throw new Error("Every photo must be ready before posting");
  }
}

/**
 * Uploads the photos, creates any new tags, creates the post and attaches the
 * media to it. Work already recorded in `progress` is skipped, so a failed run
 * can be retried with `SubmitError.progress`. `progress` itself is never
 * mutated; the updated copy comes back in the result or in the `SubmitError`.
 *
 * Throws a plain `Error`, before any API call, if there are no photos or one
 * is not ready, or if strip is on but the post was already created from
 * unstripped uploads. With strip on and no post yet, unstripped uploads in
 * `progress` are uploaded again stripped.
 */
export async function submitPost(
  state: PostState,
  api: WpApi,
  existingTags: WpTag[],
  progress?: SubmitProgress,
  onEvent?: (e: SubmitEvent) => void,
): Promise<{ post: WpPost; progress: SubmitProgress }> {
  assertReady(state);

  const work: SubmitProgress = {
    media: { ...progress?.media },
    stripped: { ...progress?.stripped },
    tagIds: progress?.tagIds ? [...progress.tagIds] : undefined,
    post: progress?.post,
    attached: [...(progress?.attached ?? [])],
  };
  const fail = (step: SubmitStep, cause: unknown): never => {
    throw new SubmitError(step, work, cause);
  };
  const emit = (e: SubmitEvent) => onEvent?.(e);
  const photos = state.photos;

  // Media uploaded unstripped (or with no record) must not be reused once strip is on.
  if (state.strip) {
    for (const p of photos) {
      if (!work.media[p.id] || work.stripped[p.id] === true) continue;
      if (work.post !== undefined) {
        throw new Error(
          "The post was already created with unstripped photos, so stripping can no longer be applied. Start over to post them stripped.",
        );
      }
      // The old media is left behind as an orphan; the photo is uploaded again stripped.
      delete work.media[p.id];
      delete work.stripped[p.id];
    }
  }

  // Upload (stripping each photo right before its upload).
  const pending = photos.filter((p) => !work.media[p.id]);
  if (pending.length > 0) {
    emit({ type: "step", step: "upload" });
    let done = photos.length - pending.length;
    const result = await runPool(pending, UPLOAD_CONCURRENCY, async (entry: PhotoEntry) => {
      const { bytes, mime, filename } = entry.photo!;
      let body = bytes;
      // A stripping failure fails the upload; the unstripped bytes are never sent instead.
      if (state.strip) body = stripMetadata(bytes, mime);
      work.media[entry.id] = await api.uploadMedia(body, filename, mime);
      work.stripped[entry.id] = state.strip;
      emit({ type: "uploaded", photoId: entry.id, done: ++done, total: photos.length });
    });
    if (result.failed) fail("upload", result.error);
  }

  // Tags.
  if (work.tagIds === undefined) {
    emit({ type: "step", step: "tags" });
    try {
      work.tagIds = await resolveTags(state.tags.values, existingTags, api);
    } catch (error) {
      fail("tags", error);
    }
  }

  // Post.
  if (work.post === undefined) {
    emit({ type: "step", step: "post" });
    try {
      const images: BlockImage[] = photos.map((p) => ({
        id: work.media[p.id]!.id,
        url: imageUrlFor(work.media[p.id]!),
        alt: p.alt.value,
        caption: p.caption.value,
      }));
      work.post = await api.createPost({
        title: state.title.value.trim(),
        content: buildPostContent(images),
        format: postFormat(state)!,
        featured_media: work.media[effectiveFeaturedId(state)!]!.id,
        tags: work.tagIds!,
        date_gmt: toWpDateGmt(state.date),
        status: state.mode,
      });
    } catch (error) {
      fail("post", error);
    }
  }
  const post = work.post!;

  // Attach media to the post with its caption and alt text.
  const unattached = photos.filter((p) => !work.attached.includes(p.id));
  if (unattached.length > 0) {
    emit({ type: "step", step: "attach" });
    const result = await runPool(unattached, UPLOAD_CONCURRENCY, async (entry) => {
      await api.updateMedia(work.media[entry.id]!.id, {
        caption: entry.caption.value,
        alt_text: entry.alt.value,
        post: post.id,
      });
      work.attached.push(entry.id);
    });
    if (result.failed) fail("attach", result.error);
  }

  return { post, progress: work };
}

async function resolveTags(values: string[], existing: WpTag[], api: WpApi): Promise<number[]> {
  const known = new Map<string, number>();
  for (const tag of existing) {
    const key = tagKey(decodeEntities(tag.name));
    if (!known.has(key)) known.set(key, tag.id);
  }
  const ids: number[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    const name = value.trim();
    const key = tagKey(name);
    if (key === "" || seen.has(key)) continue;
    seen.add(key);
    let id = known.get(key);
    if (id === undefined) id = (await api.createTag(name)).id;
    ids.push(id);
  }
  return ids;
}
