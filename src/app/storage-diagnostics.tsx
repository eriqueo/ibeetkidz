import { useSyncExternalStore } from "react";

// Field evidence, held only in memory. One latest result per finite operation
// bounds the report even when autosave keeps failing. No song data or error
// messages (which can quote saved content) enter it — only operation names and
// error names/codes. The latest failure is always kept so the save notice can
// say what broke; the full report panel is opt-in (`?storagecheck`).
export type StorageStep =
  | "probe-write" | "probe-remove" | "probe-indexeddb"
  | "list-projects" | "load-project" | "load-recordings" | "save-recordings" | "save-project"
  | "after-save";

const enabled = new URLSearchParams(window.location.search).has("storagecheck");
const results = new Map<StorageStep, { current: string; firstFailure?: string }>();
const listeners = new Set<() => void>();
let snapshot = "Waiting for TAP TO START.";
let latestFailure: string | null = null;

/** The most recent failed storage operation and its error chain, e.g.
 *  "save-project: StorageError (unavailable) → SecurityError (18)". */
export function latestStorageFailure(): string | null {
  return latestFailure;
}

export function recordStorageResult(step: StorageStep, error?: unknown): void {
  const causes: string[] = [];
  let cause = error;
  for (let depth = 0; cause && depth < 4; depth++) {
    // Read by shape, not `instanceof Error`: a DOMException is not an Error in
    // every engine, and it is the error that names the browser's refusal.
    const named = cause as { name?: unknown; code?: unknown; cause?: unknown };
    if (typeof cause !== "object" || typeof named.name !== "string") {
      causes.push(typeof cause);
      break;
    }
    const code = named.code === undefined ? "" : String(named.code);
    causes.push(`${named.name}${code ? ` (${code})` : ""}`);
    cause = named.cause;
  }
  if (error !== undefined) latestFailure = `${step} failed: ${causes.join(" → ") || "unknown"}`;
  if (!enabled) return;
  const current = error === undefined ? "OK" : `FAILED: ${causes.join(" → ") || "unknown"}`;
  const firstFailure = results.get(step)?.firstFailure ?? (error === undefined ? undefined : current);
  results.set(step, { current, ...(firstFailure ? { firstFailure } : {}) });
  snapshot = [...results].map(([operation, result]) =>
    `${operation}: ${result.current}${result.firstFailure && result.firstFailure !== result.current ? `; earlier ${result.firstFailure}` : ""}`,
  ).join("\n");
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

export function StorageDiagnosticReport() {
  const report = useSyncExternalStore(subscribe, () => snapshot);
  if (!enabled) return null;
  return (
    <details id="storage-diagnostics" open>
      <summary>Storage report</summary>
      <p>Tap START, then make one edit. Send a screenshot of this report.</p>
      <pre>{location.origin}{"\n"}{navigator.userAgent}{"\n"}
        {[...document.scripts].filter((script) => script.type === "module").map((script) => script.src).join("\n")}
        {"\n"}{report}
      </pre>
    </details>
  );
}
