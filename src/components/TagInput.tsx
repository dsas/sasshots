import { useId, useState, type KeyboardEvent } from "react";
import { AiMarker } from "./Notice";

interface Props {
  values: string[];
  byAi: boolean;
  /** Decoded names of the site's existing tags. */
  suggestions: string[];
  onChange: (values: string[]) => void;
}

const MAX_SUGGESTIONS = 8;

const key = (s: string) => s.trim().toLowerCase();

export default function TagInput({ values, byAi, suggestions, onChange }: Props) {
  const id = useId();
  const listId = `${id}-list`;
  const [text, setText] = useState("");
  const [active, setActive] = useState(-1);

  const taken = new Set(values.map(key));
  const query = key(text);
  const matches = query
    ? suggestions.filter((s) => key(s).startsWith(query) && !taken.has(key(s))).slice(0, MAX_SUGGESTIONS)
    : [];
  const open = matches.length > 0;

  function add(name: string) {
    const clean = name.trim();
    setText("");
    setActive(-1);
    if (clean === "" || taken.has(key(clean))) return;
    onChange([...values, clean]);
  }

  function remove(index: number) {
    onChange(values.filter((_, i) => i !== index));
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter" || e.key === ",") {
      if (e.key === "Enter" && text.trim() === "") return;
      e.preventDefault();
      add(open && active >= 0 ? matches[active]! : text);
    } else if (e.key === "Backspace" && text === "" && values.length > 0) {
      remove(values.length - 1);
    } else if (e.key === "ArrowDown" && open) {
      e.preventDefault();
      setActive((a) => (a + 1) % matches.length);
    } else if (e.key === "ArrowUp" && open) {
      e.preventDefault();
      setActive((a) => (a <= 0 ? matches.length - 1 : a - 1));
    } else if (e.key === "Escape") {
      setActive(-1);
      setText("");
    }
  }

  return (
    <div className="tag-input">
      <label htmlFor={id}>Tags</label>
      {byAi && values.length > 0 && <AiMarker />}
      <div className="tag-box">
        {values.length > 0 && (
          <ul className="tag-tokens" aria-label="Selected tags">
            {values.map((v, i) => (
              <li key={`${v}-${i}`} className="tag-token">
                <span>{v}</span>
                <button type="button" aria-label={`Remove tag ${v}`} onClick={() => remove(i)}>
                  ×
                </button>
              </li>
            ))}
          </ul>
        )}
        <input
          id={id}
          type="text"
          role="combobox"
          autoComplete="off"
          aria-autocomplete="list"
          aria-expanded={open}
          aria-controls={listId}
          aria-activedescendant={open && active >= 0 ? `${listId}-${active}` : undefined}
          placeholder="Type to add…"
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setActive(-1);
          }}
          onKeyDown={onKeyDown}
          onBlur={() => add(text)}
        />
      </div>
      <ul id={listId} className="tag-suggestions" role="listbox" aria-label="Tag suggestions" hidden={!open}>
        {matches.map((m, i) => (
          <li
            key={m}
            id={`${listId}-${i}`}
            role="option"
            aria-selected={i === active}
            // mousedown keeps focus in the input, so blur doesn't add the half-typed text first.
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => add(m)}
          >
            {m}
          </li>
        ))}
      </ul>
    </div>
  );
}
