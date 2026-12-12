import { useEffect, useRef, useState } from "react";
import type { WpApi, WpTag } from "../lib/wp/client";
import { decodeEntities } from "../lib/wp/entities";

export interface SiteTags {
  /** As WordPress sent them (entity-encoded); submitPost decodes these itself. */
  raw: WpTag[];
  /** Decoded, de-duplicated names for autocomplete and the AI. */
  names: string[];
}

const NONE: SiteTags = { raw: [], names: [] };

/**
 * Loads the site's tags once per client. A failure leaves the list empty and sets `failed`;
 * posting still works without them. `ref` always holds the latest list for async callers.
 */
export function useSiteTags(api: WpApi) {
  const [tags, setTags] = useState<SiteTags>(NONE);
  const [failed, setFailed] = useState(false);
  const ref = useRef(tags);
  ref.current = tags;

  useEffect(() => {
    let live = true;
    setTags(NONE);
    setFailed(false);
    // Through a promise so even a synchronous throw from the client becomes a quiet failure.
    Promise.resolve()
      .then(() => api.listTags())
      .then(
        (raw) => {
          if (live) setTags({ raw, names: [...new Set(raw.map((t) => decodeEntities(t.name)))] });
        },
        () => {
          if (live) setFailed(true);
        },
      );
    return () => {
      live = false;
    };
  }, [api]);

  return { tags, failed, ref };
}
