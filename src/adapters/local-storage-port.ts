// Storage adapter: Project JSON in localStorage (small), recorded blobs in
// IndexedDB (large).
//
// This file is the only thing standing between a child and losing their work,
// so ticket S6 rewrote its error handling around one rule: NOTHING FAILS
// QUIETLY, and nothing is deleted that a kid could still ask for back.
//
// What changed and why (the fence pass, recorded here because `git log` has
// nothing to say — the whole file arrived in one build-out commit):
//
//   * `readIndex()` used to answer a parse failure with `{}` — "you have no
//     saved projects" — which is the single most destructive sentence this
//     module can say. It now returns a typed failure and the callers decide.
//   * `saveProject`/`putBlob` both ended in `catch { throw new
//     QuotaExceededError(); }`. `putBlob`'s catch covers `openDb()` failing
//     entirely, so a browser with IndexedDB disabled reported "No more room!"
//     on a device with plenty of room. Causes are now classified.
//   * `deleteProject` wrote to localStorage with no catch at all, throwing a raw
//     DOMException straight past the port boundary.
//   * `getBlob`'s `catch { return null }` SURVIVES, deliberately — see its
//     comment. It is the one place where swallowing is the kinder answer.

import { z } from "zod";
import {
  QuotaExceededError,
  StorageError,
  reachableBlobIds,
  type ReachableProjects,
  type SavedProjectMeta,
  type StoragePort,
} from "../ports/storage-port.ts";
import { parseSave, serialize } from "../core/project-state.ts";
import type { Project } from "../core/types.ts";

const KEY = "ibeetkidz:projects";
/** Where an unreadable index is set aside instead of being overwritten. */
const CORRUPT_KEY = `${KEY}:corrupt`;
/** Cross-tab lease protecting newly written blobs before their project index publishes. */
const PENDING_BLOBS_KEY = `${KEY}:pending-blobs`;
const PENDING_BLOB_TTL_MS = 60_000;
const HISTORY_KEY_PREFIX = `${KEY}:history:`;
const HISTORY_BLOBS_SCHEMA = z.array(z.string());
const DB_OPEN_TIMEOUT_MS = 5000;
const DB_NAME = "ibeetkidz";
const BLOB_STORE = "blobs";

interface PendingBlobEntry {
  readonly id: string;
  readonly owner: string;
  readonly expiresAt: number;
}

let nextOwnerSeq = 0;

function readPendingBlobs(now: number): Record<string, PendingBlobEntry> {
  try {
    const raw = localStorage.getItem(PENDING_BLOBS_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, PendingBlobEntry> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (!value || typeof value !== "object") continue;
      const entry = value as Partial<PendingBlobEntry>;
      if (
        typeof entry.id === "string"
        && typeof entry.owner === "string"
        && typeof entry.expiresAt === "number"
        && Number.isFinite(entry.expiresAt)
        && entry.expiresAt > now
      ) {
        out[key] = { id: entry.id, owner: entry.owner, expiresAt: entry.expiresAt };
      }
    }
    return out;
  } catch {
    return {};
  }
}

function writePendingBlobs(entries: Record<string, PendingBlobEntry>): void {
  try {
    if (Object.keys(entries).length === 0) localStorage.removeItem(PENDING_BLOBS_KEY);
    else localStorage.setItem(PENDING_BLOBS_KEY, JSON.stringify(entries));
  } catch {
    // Best-effort cross-tab lease; localStorage quota/lock is surfaced on index write.
  }
}

function markPendingBlob(owner: string, id: string): void {
  const now = Date.now();
  const entries = readPendingBlobs(now);
  entries[`${owner}:${id}`] = { id, owner, expiresAt: now + PENDING_BLOB_TTL_MS };
  writePendingBlobs(entries);
}

function clearPendingBlobs(owner: string, id?: string): void {
  const entries = readPendingBlobs(Date.now());
  let changed = false;
  for (const [key, entry] of Object.entries(entries)) {
    if (entry.owner === owner && (id === undefined || entry.id === id)) {
      delete entries[key];
      changed = true;
    }
  }
  if (changed) writePendingBlobs(entries);
}

function foreignPendingBlobIds(owner: string): Set<string> {
  const entries = readPendingBlobs(Date.now());
  const out = new Set<string>();
  for (const entry of Object.values(entries)) {
    if (entry.owner !== owner) out.add(entry.id);
  }
  return out;
}

// ── The saved-project index ──────────────────────────────────────────────────
// Parsed, not cast (the S5 invariant, one layer out): what comes back from
// localStorage is a string a page from any era may have written. zod because it
// is already the dialect at this boundary — a second validator would be a second
// dialect.

const IndexEntrySchema = z.object({
  name: z.string(),
  savedAt: z.number(),
  json: z.string(),
});

const IndexSchema = z.record(z.string(), IndexEntrySchema);

type Index = z.infer<typeof IndexSchema>;

type IndexRead =
  | { readonly ok: true; readonly index: Index }
  | { readonly ok: false; readonly error: StorageError };

/**
 * Read the index, or say precisely why not.
 *
 * The ONE legitimate empty result is "the key has never been written". Every
 * other emptiness is a failure with a name: `unavailable` (the browser won't
 * let us near localStorage) or `corrupt` (there is something there and it isn't
 * an index). Returning `{}` for those is what this ticket exists to end.
 */
function readIndex(): IndexRead {
  let raw: string | null;
  try {
    raw = localStorage.getItem(KEY);
  } catch (err) {
    // A sandboxed iframe / disabled-storage browser throws on merely TOUCHING
    // localStorage. That is survivable — the app still plays — but it is not
    // "there are no saved projects", so it does not get to look like that.
    return {
      ok: false,
      error: new StorageError("unavailable", "localStorage is not readable", {
        cause: err,
      }),
    };
  }

  if (raw === null) return { ok: true, index: {} }; // nothing saved yet

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    return {
      ok: false,
      error: new StorageError(
        "corrupt",
        "the saved-project index is not JSON (a torn or half-written entry)",
        { cause: err },
      ),
    };
  }

  const index = IndexSchema.safeParse(parsed);
  if (!index.success) {
    const issue = index.error.issues[0];
    return {
      ok: false,
      error: new StorageError(
        "corrupt",
        `the saved-project index is not an index${
          issue ? ` (${issue.path.join(".") || "root"}: ${issue.message})` : ""
        }`,
        { cause: index.error },
      ),
    };
  }
  return { ok: true, index: index.data };
}

/**
 * Move an unreadable index out of the way so a fresh one can be written over
 * the top of it WITHOUT destroying it. Corrupt text is not readable by this
 * app, but it is the only remaining copy of a kid's songs, and a grown-up with
 * devtools can still get at it. Overwriting it would be the same silent loss
 * this ticket is about, one layer down.
 */
function quarantineCorruptIndex(): void {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw === null) return;
    // Rotate up to two prior backups so repeated torn writes keep history.
    try {
      const prev0 = localStorage.getItem(CORRUPT_KEY);
      const prev1 = localStorage.getItem(`${CORRUPT_KEY}:1`);
      if (prev1 !== null) localStorage.setItem(`${CORRUPT_KEY}:2`, prev1);
      if (prev0 !== null) localStorage.setItem(`${CORRUPT_KEY}:1`, prev0);
    } catch {
      // Best-effort backup rotation; keep attempting to store the newest raw index.
    }
    localStorage.setItem(CORRUPT_KEY, raw);
  } catch {
    // Bare on purpose: quarantine is a courtesy for a human debugging later. If
    // it fails (no room for a second copy, storage gone), the SAVE must still
    // go through — refusing to save because we couldn't archive junk would
    // trade the kid's live song for an unreadable one.
  }
}

/**
 * Is this the browser saying "out of room", or something else entirely?
 *
 * Both storage APIs signal a full device with a `DOMException` named
 * `QuotaExceededError` (Firefox: `NS_ERROR_DOM_QUOTA_REACHED`; legacy numeric
 * codes 22 and 1014). ANY other failure — IndexedDB disabled, a sandboxed
 * frame, a transaction abort — is `unavailable`. Guessing "full" for all of
 * them is what told a kid with an empty device that it was full.
 */
function isQuotaError(err: unknown): boolean {
  if (typeof DOMException !== "undefined" && err instanceof DOMException) {
    return (
      err.name === "QuotaExceededError" ||
      err.name === "NS_ERROR_DOM_QUOTA_REACHED" ||
      err.code === 22 ||
      err.code === 1014
    );
  }
  return err instanceof Error && err.name === "QuotaExceededError";
}

/** Turn a raw write failure into a coded one, keeping the original as `cause`. */
function writeFailure(err: unknown, detail: string): StorageError {
  if (err instanceof StorageError) return err; // already classified
  return isQuotaError(err)
    ? new QuotaExceededError(detail, { cause: err })
    : new StorageError("unavailable", detail, { cause: err });
}

// ── IndexedDB blob store (recorded audio is too big for localStorage) ────────

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  const pending = new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      reject(new DOMException("IndexedDB did not open in time", "TimeoutError"));
    }, DB_OPEN_TIMEOUT_MS);
    req.onupgradeneeded = () => {
      if (timedOut) {
        req.transaction?.abort();
        return;
      }
      const db = req.result;
      if (!db.objectStoreNames.contains(BLOB_STORE)) {
        db.createObjectStore(BLOB_STORE);
      }
    };
    req.onsuccess = () => {
      clearTimeout(timeout);
      const db = req.result;
      if (timedOut) {
        db.close();
        return;
      }
      db.onclose = () => {
        if (dbPromise === pending) dbPromise = null;
      };
      db.onversionchange = () => {
        db.close();
        if (dbPromise === pending) dbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => {
      clearTimeout(timeout);
      reject(req.error ?? new Error("IndexedDB open failed"));
    };
  });
  // Cache the handle, but NOT a rejection. Memoizing the failure poisoned the
  // blob store for the whole page load: one transient open error (a tab
  // opening during an upgrade, a storage prompt the kid dismissed) and every
  // later recording failed with the same stale error, with no way back short
  // of a reload. Clearing on rejection makes the next putBlob/getBlob retry.
  dbPromise = pending;
  void pending.catch(() => {
    if (dbPromise === pending) dbPromise = null;
  });
  return pending;
}

/** A recording as IndexedDB holds it: raw bytes plus the MIME type. */
interface StoredRecording {
  readonly type: string;
  readonly bytes: ArrayBuffer;
}

/** Recordings are stored as bytes, never as `Blob` values. iPad Safari in
 *  Private Browsing (seen on iPadOS 26.5, 2026-12-05) refuses to put a Blob
 *  into IndexedDB with `UnknownError` while plain bytes store fine, and that
 *  refusal is what said "I can't save here". The bytes are read before the
 *  transaction opens, because a transaction commits across an `await`. An
 *  engine without `Blob.arrayBuffer` keeps the old Blob value. */
async function toStoredRecording(blob: Blob): Promise<StoredRecording | Blob> {
  if (typeof blob.arrayBuffer !== "function") return blob;
  return { type: blob.type, bytes: await blob.arrayBuffer() };
}

/** Read either shape: bytes written from now on, or a Blob saved by an older
 *  release. */
function fromStoredRecording(value: unknown): Blob | null {
  if (value === undefined || value === null) return null;
  const stored = value as Partial<StoredRecording>;
  // Realm-safe ArrayBuffer test: a structured clone may come from another realm.
  if (
    Object.prototype.toString.call(stored.bytes) === "[object ArrayBuffer]" &&
    typeof stored.type === "string"
  ) {
    return new Blob([stored.bytes as ArrayBuffer], { type: stored.type });
  }
  return value as Blob;
}

function isInvalidStateError(err: unknown): boolean {
  return (
    (typeof DOMException !== "undefined" &&
      err instanceof DOMException &&
      err.name === "InvalidStateError") ||
    (err instanceof Error && err.name === "InvalidStateError")
  );
}

function runTx<T>(
  db: IDBDatabase,
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const transaction = db.transaction(BLOB_STORE, mode);
    const req = run(transaction.objectStore(BLOB_STORE));
    let settled = false;
    let hasResult = false;
    let result: T;
    let lastReqError: unknown = null;

    const fail = (err: unknown) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    req.onsuccess = () => {
      hasResult = true;
      result = req.result;
    };
    req.onerror = () => {
      lastReqError = req.error;
      fail(req.error ?? transaction.error ?? new Error("IndexedDB op failed"));
    };
    // Wait for transaction completion so write durability and commit-time
    // QuotaExceededError / abort failures settle accurately.
    transaction.oncomplete = () => {
      if (settled) return;
      settled = true;
      if (hasResult) resolve(result);
      else reject(new Error("IndexedDB transaction completed without a request result"));
    };
    transaction.onerror = () => {
      fail(transaction.error ?? lastReqError ?? new Error("IndexedDB transaction failed"));
    };
    transaction.onabort = () => {
      fail(transaction.error ?? lastReqError ?? new Error("IndexedDB transaction aborted"));
    };
  });
}

async function tx<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const opening = openDb();
  const db = await opening;
  try {
    return await runTx(db, mode, run);
  } catch (err) {
    if (!isInvalidStateError(err)) throw err;
    if (dbPromise === opening) dbPromise = null;
    const reopened = await openDb();
    return runTx(reopened, mode, run);
  }
}

export class LocalStoragePort implements StoragePort {
  private readonly ownerId = `port-${++nextOwnerSeq}-${globalThis.crypto?.randomUUID?.() ?? Date.now().toString(36)}`;

  private readonly historyKey = HISTORY_KEY_PREFIX + this.ownerId;
  private readonly releaseHistory = (event: PageTransitionEvent): void => {
    if (event.persisted) return; // the back-forward cache preserves history
    try {
      localStorage.removeItem(this.historyKey);
    } catch {
      // Keeping a reference is safe if storage becomes unavailable on exit.
    }
  };

  // Each tab writes its own key so concurrent publishers cannot overwrite
  // one another. A suspended tab can still redo when it wakes, so these
  // references do not expire. A crash may conservatively retain recordings.
  private publishHistory(ids: ReadonlySet<string>): void {
    if (ids.size === 0) {
      localStorage.removeItem(this.historyKey);
      return;
    }
    const json = JSON.stringify([...ids]);
    if (localStorage.getItem(this.historyKey) === json) return;
    globalThis.addEventListener?.("pagehide", this.releaseHistory);
    localStorage.setItem(this.historyKey, json);
  }

  async saveProject(
    project: Project,
    reachable?: ReachableProjects,
  ): Promise<void> {
    const read = readIndex();
    if (!read.ok) {
      // Unreadable-because-unavailable means the write is going to fail too;
      // say so with the real cause rather than pretending we started fresh.
      if (read.error.code !== "corrupt") throw read.error;
      // Unreadable-because-corrupt is recoverable, and recovering is the kind
      // thing to do: set the junk aside and give this kid a working save again.
      quarantineCorruptIndex();
    }
    const idx: Index = read.ok ? read.index : {};
    idx[project.id] = {
      name: project.name,
      savedAt: Date.now(),
      json: serialize(project),
    };
    try {
      // Publish history before the index drops a saved reference to audio.
      if (reachable) this.publishHistory(reachableBlobIds(reachable, [project]));
      localStorage.setItem(KEY, JSON.stringify(idx));
    } catch (err) {
      throw writeFailure(err, "could not write the saved-project index");
    }
    clearPendingBlobs(this.ownerId);

    // Housekeeping is opt-in and cannot undo a successful song save.
    if (reachable && read.ok) {
      try {
        await collectBlobs(this.ownerId, reachable);
      } catch {
        // A failed sweep keeps extra recordings. The song is already saved.
      }
    }
  }

  async listProjects(): Promise<readonly SavedProjectMeta[]> {
    const read = readIndex();
    if (!read.ok) throw read.error; // an unreadable index is not an empty one
    return Object.entries(read.index).map(([id, v]) => ({
      id,
      name: v.name,
      savedAt: v.savedAt,
    }));
  }

  async loadProject(id: string): Promise<Project | null> {
    const read = readIndex();
    if (!read.ok) throw read.error;
    const entry = read.index[id];
    if (!entry) return null; // genuinely absent — the only null this returns
    // S5's boundary: the save text stops being `unknown` exactly here, once.
    const parsed = parseSave(entry.json);
    if (parsed.ok) return parsed.value;
    throw new StorageError(
      parsed.error.code === "too-new" ? "too-new" : "corrupt",
      `saved project ${id}: ${parsed.error.detail}`,
      // The parse layer owns the words a child reads about an unreadable save;
      // they ride along so the notice can show them without a translation.
      { kidMessage: parsed.error.kidMessage, cause: parsed.error },
    );
  }

  async deleteProject(id: string): Promise<void> {
    const read = readIndex();
    // Refuse rather than rewrite: we cannot delete one project out of a document
    // we can't read without throwing away the rest of it.
    if (!read.ok) throw read.error;
    if (!(id in read.index)) return; // idempotent
    delete read.index[id];
    try {
      localStorage.setItem(KEY, JSON.stringify(read.index));
    } catch (err) {
      // Previously uncaught: a raw DOMException went straight past the port.
      throw writeFailure(err, `could not delete saved project ${id}`);
    }
  }

  async putBlob(id: string, blob: Blob): Promise<void> {
    markPendingBlob(this.ownerId, id);
    try {
      const value = await toStoredRecording(blob);
      await tx("readwrite", (store) => store.put(value, id));
    } catch (err) {
      clearPendingBlobs(this.ownerId, id);
      // Classified, not assumed: this catch also covers `openDb()` rejecting,
      // which is "this browser has no usable IndexedDB", not "your device is
      // full" — reporting the latter was S4's mislabelled-quota bug.
      throw writeFailure(err, `could not store recording ${id}`);
    }
  }

  async getBlob(id: string): Promise<Blob | null> {
    try {
      const result = await tx<unknown>("readonly", (store) => store.get(id));
      return fromStoredRecording(result);
    } catch {
      // Bare, and it SURVIVES the "don't swallow" pass on purpose. This is the
      // rehydrate path: `loadLast` calls it once per recorded clip while
      // restoring a song. Throwing here would reject the whole load, so a
      // browser with a broken blob store would cost a kid their entire song —
      // notes, tempo, train and all — to save one recording that is gone
      // either way. Silence is the kinder failure: the song comes back, that
      // one clip is quiet. (The port's doc types this as total for exactly this
      // reason.) Follow-up written down in S6: report the unreadable store on a
      // soft channel so it isn't invisible to a grown-up.
      return null;
    }
  }

  async deleteBlob(id: string): Promise<void> {
    try {
      await tx("readwrite", (store) => store.delete(id));
    } catch (err) {
      throw writeFailure(err, `could not delete recording ${id}`);
    }
  }

  async reclaimBlobs(reachable: ReachableProjects): Promise<void> {
    this.publishHistory(reachableBlobIds(reachable, []));
    await collectBlobs(this.ownerId, reachable);
  }
}

function retainedBlobIds(owner: string, reachable: ReachableProjects): Set<string> | null {
  const read = readIndex();
  if (!read.ok) return null;
  const saved: Project[] = [];
  for (const entry of Object.values(read.index)) {
    const parsed = parseSave(entry.json);
    if (!parsed.ok) return null; // a newer or unreadable project may own audio
    saved.push(parsed.value);
  }
  const retained = new Set(reachableBlobIds(reachable, saved));
  for (const id of foreignPendingBlobIds(owner)) retained.add(id);
  for (const key of Object.keys(localStorage)) {
    if (!key.startsWith(HISTORY_KEY_PREFIX)) continue;
    const json = localStorage.getItem(key);
    if (json === null) continue;
    const ids = HISTORY_BLOBS_SCHEMA.parse(JSON.parse(json));
    for (const id of ids) retained.add(id);
  }
  return retained;
}

async function collectBlobs(owner: string, reachable: ReachableProjects): Promise<void> {
  await tx("readwrite", (store) => {
    const keys = store.getAllKeys();
    keys.addEventListener("success", () => {
      // Take the latest references when the sweep transaction actually runs.
      // Queue the deletes in that same transaction so a new blob write cannot
      // land between enumerating keys and deleting them.
      let retained: Set<string> | null;
      try {
        retained = retainedBlobIds(owner, reachable);
      } catch {
        store.transaction.abort(); // uncertain reachability is unsafe to sweep
        return;
      }
      if (!retained) return;
      for (const id of keys.result) {
        if (typeof id === "string" && !retained.has(id)) store.delete(id);
      }
    });
    return keys;
  });
}
