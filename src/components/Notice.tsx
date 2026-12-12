import type { ReactNode } from "react";

interface Props {
  /** "status" for quiet, non-blocking notices; "alert" for errors that need attention. */
  tone?: "status" | "alert";
  children: ReactNode;
  onDismiss?: () => void;
}

export default function Notice({ tone = "status", children, onDismiss }: Props) {
  return (
    <div className={`notice notice-${tone}`} role={tone}>
      <div className="notice-body">{children}</div>
      {onDismiss && (
        <button type="button" className="notice-dismiss" aria-label="Dismiss" onClick={onDismiss}>
          ×
        </button>
      )}
    </div>
  );
}

/** The small "AI" badge next to an AI-filled field. */
export function AiMarker() {
  return (
    <span className="ai-marker" role="img" aria-label="AI suggestion">
      AI
    </span>
  );
}
