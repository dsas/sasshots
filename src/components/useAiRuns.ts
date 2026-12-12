import { useCallback, useEffect, useRef, useState } from "react";
import type { RunAiArgs, RunAiResult } from "../state/ai-runner";

const AI_FAILED = "AI suggestions didn't work this time.";
const AI_AUTH = "AI key was rejected — check it in the site menu.";

/**
 * Starts AI runs, each with its own AbortController, and keeps the quiet failure notice.
 * Aborted runs are dropped silently; every run is aborted on unmount.
 */
export function useAiRuns(runAiForBatch: (args: RunAiArgs) => Promise<RunAiResult>) {
  const [notice, setNotice] = useState<string | null>(null);
  const runs = useRef(new Set<AbortController>());

  const abortAll = useCallback(() => {
    for (const c of runs.current) c.abort();
    runs.current.clear();
  }, []);

  useEffect(() => abortAll, [abortAll]);

  function start(args: Omit<RunAiArgs, "signal">) {
    if (args.photoIds.length === 0) return;
    const controller = new AbortController();
    runs.current.add(controller);
    const { signal } = controller;
    runAiForBatch({ ...args, signal })
      .then(
        (result) => {
          if (!signal.aborted) setNotice(result.ok ? null : result.error.kind === "auth" ? AI_AUTH : AI_FAILED);
        },
        () => {
          if (!signal.aborted) setNotice(AI_FAILED);
        },
      )
      .finally(() => runs.current.delete(controller));
  }

  return { notice, dismiss: () => setNotice(null), start, abortAll };
}
