import { editLink, type WpPost } from "../lib/wp/client";
import type { SubmitError, SubmitEvent, SubmitStep } from "../state/submit";
import Notice from "./Notice";

export interface Success {
  text: string;
  href: string;
  linkText: "View post" | "Edit draft";
}

/** WordPress reports a future-dated published post as "future": it is scheduled, so it links to the post. */
export function successFor(post: WpPost, siteUrl: string): Success {
  if (post.status === "publish") return { text: "Published.", href: post.link, linkText: "View post" };
  if (post.status === "future") return { text: "Scheduled.", href: post.link, linkText: "View post" };
  const text = post.status === "draft" ? "Draft saved." : "Saved.";
  return { text, href: editLink(siteUrl, post.id), linkText: "Edit draft" };
}

export function SuccessNotice({ success, onDismiss }: { success: Success; onDismiss: () => void }) {
  return (
    <Notice onDismiss={onDismiss}>
      {success.text}{" "}
      <a href={success.href} target="_blank" rel="noopener noreferrer">
        {success.linkText}
      </a>
    </Notice>
  );
}

interface Props {
  /** The latest progress event of a running submit. */
  event: SubmitEvent | null;
  held: SubmitError | null;
  photoCount: number;
  /** A plain error message from submitPost (not a resumable failure). */
  message: string | null;
  busy: boolean;
  onRetry: () => void;
  onStartOver: () => void;
}

const FAILED_AT: Record<SubmitStep, string> = {
  upload: "uploading the photos",
  tags: "creating the tags",
  post: "creating the post",
  attach: "attaching the photos to the post",
};

const RUNNING: Record<SubmitStep, string> = {
  upload: "Uploading photos…",
  tags: "Creating tags…",
  post: "Creating the post…",
  attach: "Attaching photos to the post…",
};

function progressText(event: SubmitEvent): string {
  if (event.type === "uploaded") return `Uploading photos… ${event.done} of ${event.total} done`;
  return RUNNING[event.step];
}

function alreadyDone(error: SubmitError, photoCount: number): string | null {
  const parts: string[] = [];
  const uploaded = Object.keys(error.progress.media).length;
  if (uploaded > 0) parts.push(`${uploaded} of ${photoCount} photos uploaded`);
  if (error.progress.post) parts.push("the post was created");
  return parts.length > 0 ? `Already done: ${parts.join("; ")}. Retry continues from here.` : null;
}

export default function SubmitStatus(props: Props) {
  const { event, held, message, busy } = props;
  const done = held ? alreadyDone(held, props.photoCount) : null;
  return (
    <>
      <p className="submit-progress" aria-live="polite">
        {event ? progressText(event) : ""}
      </p>
      {held && (
        <Notice tone="alert">
          <p>
            Posting stopped while {FAILED_AT[held.step]}: {held.message}
          </p>
          {done && <p>{done}</p>}
          <div className="notice-actions">
            <button type="button" disabled={busy} onClick={props.onRetry}>
              Retry
            </button>
            <button type="button" className="secondary" disabled={busy} onClick={props.onStartOver}>
              Start over
            </button>
          </div>
        </Notice>
      )}
      {message && <Notice tone="alert">{message}</Notice>}
    </>
  );
}
