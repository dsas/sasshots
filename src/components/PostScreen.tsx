import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Connection } from "../lib/connection/storage";
import type { DropItem } from "../lib/drop/parse-drop";
import { loadPhoto as loadPhotoImpl, PhotoLoadError, type LoadedPhoto } from "../lib/photos/load-photo";
import { createWpClient, type WpApi, type WpConnection } from "../lib/wp/client";
import { stripMetadata } from "../lib/strip";
import { runAiForBatch as runAiImpl, type RunAiArgs, type RunAiResult } from "../state/ai-runner";
import { initialPost, postReducer, type PhotoEntryError, type PostAction } from "../state/post";
import { submitPost as submitPostImpl, SubmitError, type SubmitEvent } from "../state/submit";
import DropZone from "./DropZone";
import Notice from "./Notice";
import PostForm from "./PostForm";
import SubmitStatus, { successFor, SuccessNotice, type Success } from "./SubmitStatus";
import { useAiRuns } from "./useAiRuns";
import { useSiteTags } from "./useSiteTags";

type Loadable = Extract<DropItem, { kind: "file" | "url" }>;
type Rejection = Extract<DropItem, { kind: "rejected" }>["reason"];

export interface PostStatus {
  /** Photos exist. */
  hasPost: boolean;
  /** A submit is running, or a failed submit's progress is held. */
  busy: boolean;
}

interface Props {
  connection: Connection;
  /** Lets the app guard actions (Edit, Disconnect) that would unmount this screen. */
  onStatusChange?: (status: PostStatus) => void;
  loadPhoto?: (item: Loadable) => Promise<LoadedPhoto>;
  createClient?: (c: WpConnection) => WpApi;
  submitPost?: typeof submitPostImpl;
  runAiForBatch?: (args: RunAiArgs) => Promise<RunAiResult>;
  now?: () => Date;
}

const REJECTION_TEXT: Record<Rejection, string> = {
  "google-needs-file": "Drag from Google Photos in Chrome, or download the photo and drop the file here.",
  "blob-url": "That image can't be fetched from the other tab. Download the photo and drop the file here.",
  "not-image": "Nothing in that drop looked like a photo. Drop JPEG, PNG or WebP images.",
};

const defaultNow = () => new Date();

function toEntryError(e: unknown): PhotoEntryError {
  if (e instanceof PhotoLoadError) return { code: e.code, message: e.message };
  return { code: "unknown", message: e instanceof Error ? e.message : "Couldn't read this photo" };
}

export default function PostScreen({
  connection,
  loadPhoto = loadPhotoImpl,
  createClient = createWpClient,
  submitPost = submitPostImpl,
  runAiForBatch = runAiImpl,
  now = defaultNow,
  onStatusChange,
}: Props) {
  // The ref is the source of truth so async work (loads, the AI runner) always sees the latest state.
  const [state, setState] = useState(() => initialPost(now()));
  const stateRef = useRef(state);
  const dispatch = useCallback((a: PostAction) => {
    stateRef.current = postReducer(stateRef.current, a);
    setState(stateRef.current);
  }, []);

  const [retrying, setRetrying] = useState<ReadonlySet<string>>(new Set());
  const [rejections, setRejections] = useState<Rejection[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [submitEvent, setSubmitEvent] = useState<SubmitEvent | null>(null);
  const [held, setHeld] = useState<SubmitError | null>(null);
  const [submitMessage, setSubmitMessage] = useState<string | null>(null);
  const [success, setSuccess] = useState<Success | null>(null);
  const submittingRef = useRef(false);
  const disposed = useRef(false);

  const { restRoot, username, appPassword } = connection;
  const api = useMemo(
    () => createClient({ restRoot, username, appPassword }),
    [createClient, restRoot, username, appPassword],
  );

  const { tags, failed: tagsFailed, ref: tagsRef } = useSiteTags(api);
  const ai = useAiRuns(runAiForBatch);

  const revokeAll = useCallback(() => {
    for (const p of stateRef.current.photos) if (p.previewUrl) URL.revokeObjectURL(p.previewUrl);
  }, []);

  useEffect(() => {
    disposed.current = false;
    return () => {
      disposed.current = true;
      revokeAll();
    };
  }, [revokeAll]);

  const hasPost = state.photos.length > 0;
  const busy = submitting || held !== null;
  const statusRef = useRef(onStatusChange);
  statusRef.current = onStatusChange;
  useEffect(() => {
    statusRef.current?.({ hasPost, busy });
  }, [hasPost, busy]);
  useEffect(() => () => statusRef.current?.({ hasPost: false, busy: false }), []);

  const exists = (id: string) => stateRef.current.photos.find((p) => p.id === id);

  /** Loads one photo; resolves true when it ended up ready. Never rejects. */
  async function loadOne(id: string, item: Loadable): Promise<boolean> {
    let loaded: LoadedPhoto;
    try {
      loaded = await loadPhoto(item);
    } catch (e) {
      if (!disposed.current && exists(id)) dispatch({ type: "photoFailed", id, error: toEntryError(e) });
      return false;
    }
    // Removed (or reset, or unmounted) while loading: no preview URL is created, so none can leak.
    const entry = disposed.current ? undefined : exists(id);
    if (!entry) return false;
    // Upload strips at submit time; a file the stripper can't parse would fail
    // there and lock the post, so find out now. Checked whatever the strip
    // setting is, since it can be turned on later. HEIC is converted elsewhere.
    if (loaded.mime !== "image/heic") {
      try {
        stripMetadata(loaded.bytes, loaded.mime);
      } catch {
        dispatch({ type: "photoFailed", id, error: { code: "damaged", message: "Photo file is damaged" } });
        return false;
      }
    }
    const previewUrl = URL.createObjectURL(new Blob([loaded.bytes as BlobPart], { type: loaded.mime }));
    dispatch({ type: "photoLoaded", id, photo: loaded, previewUrl });
    if (entry.previewUrl) URL.revokeObjectURL(entry.previewUrl);
    return true;
  }

  function startAi(photoIds: string[]) {
    if (disposed.current || submittingRef.current) return;
    const existingTags = tagsRef.current.names;
    ai.start({ state: stateRef.current, photoIds, apiKey: connection.aiKey, existingTags, dispatch });
  }

  function addItems(items: DropItem[]) {
    if (submittingRef.current || held) return;
    const loadable = items.filter((i): i is Loadable => i.kind !== "rejected");
    const reasons = [...new Set(items.flatMap((i) => (i.kind === "rejected" ? [i.reason] : [])))];
    setRejections(items.length === 0 ? ["not-image"] : reasons);
    if (loadable.length === 0) return;

    setSuccess(null);
    // A new post is dated when its first photos arrive, not when the page was opened.
    if (stateRef.current.photos.length === 0) dispatch({ type: "setDate", date: now() });
    const entries = loadable.map((source) => ({ id: crypto.randomUUID(), source }));
    dispatch({ type: "addPhotos", entries });
    void Promise.allSettled(entries.map((e) => loadOne(e.id, e.source))).then((results) => {
      startAi(entries.filter((_, i) => results[i]!.status === "fulfilled" && results[i]!.value).map((e) => e.id));
    });
  }

  function setRetry(id: string, on: boolean) {
    setRetrying((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  function retryPhoto(id: string) {
    const entry = exists(id);
    if (!entry || entry.source.kind === "rejected" || retrying.has(id)) return;
    setRetry(id, true);
    void loadOne(id, entry.source).then((ok) => {
      if (disposed.current) return;
      setRetry(id, false);
      if (ok) startAi([id]);
    });
  }

  function removePhoto(id: string) {
    const entry = exists(id);
    if (entry?.previewUrl) URL.revokeObjectURL(entry.previewUrl);
    dispatch({ type: "removePhoto", id });
    setRetry(id, false);
  }

  function resetPost() {
    ai.abortAll();
    revokeAll();
    dispatch({ type: "reset", now: now() });
    setRetrying(new Set());
    setRejections([]);
    ai.dismiss();
    setHeld(null);
    setSubmitMessage(null);
  }

  async function submit() {
    if (submittingRef.current) return;
    ai.abortAll();
    submittingRef.current = true;
    setSubmitting(true);
    setSubmitMessage(null);
    setSubmitEvent(null);
    try {
      const { post } = await submitPost(stateRef.current, api, tagsRef.current.raw, held?.progress, setSubmitEvent);
      if (disposed.current) return;
      setSuccess(successFor(post, connection.siteUrl));
      resetPost();
    } catch (e) {
      if (disposed.current) return;
      if (e instanceof SubmitError) setHeld(e);
      else setSubmitMessage(e instanceof Error && e.message ? e.message : "Something went wrong. Try again.");
    } finally {
      submittingRef.current = false;
      if (!disposed.current) {
        setSubmitting(false);
        setSubmitEvent(null);
      }
    }
  }

  const locked = held !== null;
  const anyLoading = retrying.size > 0 || state.photos.some((p) => p.status === "loading");
  const anyFailed = state.photos.some((p) => p.status === "error" && !retrying.has(p.id));
  const canSubmit =
    !submitting && !locked && !anyLoading && !anyFailed && state.photos.some((p) => p.status === "ready");

  return (
    <div className="post-screen">
      {success && <SuccessNotice success={success} onDismiss={() => setSuccess(null)} />}
      {tagsFailed && <Notice>Couldn't load your site's tags, so there's no autocomplete. Posting still works.</Notice>}
      {rejections.map((r) => (
        <Notice key={r} onDismiss={() => setRejections((rs) => rs.filter((x) => x !== r))}>
          {REJECTION_TEXT[r]}
        </Notice>
      ))}
      {ai.notice && <Notice onDismiss={ai.dismiss}>{ai.notice}</Notice>}
      <DropZone compact={state.photos.length > 0} disabled={submitting || locked} onItems={addItems} />
      {state.photos.length > 0 && (
        <PostForm
          state={state}
          dispatch={dispatch}
          frozen={submitting || locked}
          canSubmit={canSubmit}
          submitHint={anyFailed ? "Remove or retry the photos that didn't load." : null}
          retrying={retrying}
          tagSuggestions={tagsFailed ? [] : tags.names}
          onSubmit={() => void submit()}
          onRemove={removePhoto}
          onRetry={retryPhoto}
        />
      )}
      <SubmitStatus
        event={submitting ? submitEvent : null}
        held={held}
        photoCount={state.photos.length}
        message={submitMessage}
        busy={submitting}
        onRetry={() => void submit()}
        onStartOver={resetPost}
      />
    </div>
  );
}
