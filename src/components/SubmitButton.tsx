import { useRef, useState } from "react";

type Mode = "publish" | "draft";

const LABEL: Record<Mode, string> = { publish: "Publish", draft: "Save draft" };

interface Props {
  mode: Mode;
  onModeChange: (mode: Mode) => void;
  onSubmit: () => void;
  /** Disables the main button only; the mode can still be chosen. */
  disabled: boolean;
}

export default function SubmitButton({ mode, onModeChange, onSubmit, disabled }: Props) {
  const [open, setOpen] = useState(false);
  const mainRef = useRef<HTMLButtonElement>(null);

  function choose(next: Mode) {
    onModeChange(next);
    setOpen(false);
    mainRef.current?.focus();
  }

  return (
    <div
      className="split-button"
      onKeyDown={(e) => {
        if (e.key === "Escape" && open) {
          e.stopPropagation();
          setOpen(false);
        }
      }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOpen(false);
      }}
    >
      <button ref={mainRef} type="button" className="split-main" disabled={disabled} onClick={onSubmit}>
        {LABEL[mode]}
      </button>
      <button
        type="button"
        className="split-toggle"
        aria-label="Choose publish or draft"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        ▾
      </button>
      {open && (
        <ul className="split-menu" role="menu" aria-label="Choose publish or draft">
          {(["publish", "draft"] as const).map((m) => (
            <li key={m} role="none">
              <button type="button" role="menuitemradio" aria-checked={mode === m} onClick={() => choose(m)}>
                <span className="split-check" aria-hidden="true">
                  {mode === m ? "✓" : ""}
                </span>
                {LABEL[m]}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
