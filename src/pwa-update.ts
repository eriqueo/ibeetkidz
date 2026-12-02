import protocol from "./pwa-update-protocol.json";

export interface WaitingWorker {
  postMessage(message: { readonly type: string }, transfer?: Transferable[]): void;
}

export interface ActiveWorker {
  postMessage(message: { readonly type: string }, transfer: Transferable[]): void;
}

export interface PwaRegistration {
  readonly waiting: WaitingWorker | null;
  readonly active: ActiveWorker | null;
}

export interface ActiveReleaseProbe {
  readonly result: Promise<string | null>;
  stop(): void;
}

export type WaitingActivationStatus = "activated" | "deferred" | "rejected";

export interface WaitingActivationRequest {
  readonly result: Promise<WaitingActivationStatus>;
  stop(): void;
}

export interface PwaUpdatePort {
  readonly controlledAtLoad: boolean;
  register(): Promise<PwaRegistration>;
  probeControllingRelease(): ActiveReleaseProbe;
  requestWaitingActivation?(waiting: WaitingWorker): WaitingActivationRequest;
  onControllerChange(listener: () => void): () => void;
  onTimeout(timeoutMs: number, listener: () => void): () => void;
  reload(): void;
  /** Did a previous load of THIS release already reload because the
   *  controlling worker reported a different one? A reload that does not
   *  change what the controller serves (a stale HTTP-cached document, a
   *  worker that cannot take over this client) would otherwise reload again
   *  on every load — the once-a-second loop Eric saw on 2026-10-05. */
  reloadedForMismatch(loadedReleaseId: string): boolean;
  rememberMismatchReload(loadedReleaseId: string): void;
}

export type PwaUpdateDisposition = "boot-current" | "reload-requested";

/**
 * Activates only a worker that was already waiting when this page loaded.
 * Workers discovered later remain waiting until the child's next explicit load.
 */
export async function prepareWaitingPwaUpdate(
  port: PwaUpdatePort,
  bootTimeoutMs: number,
  loadedReleaseId: string,
): Promise<PwaUpdateDisposition> {
  let stopTimeout: () => void = () => undefined;
  const deadline = new Promise<"timed-out">((resolve) => {
    stopTimeout = port.onTimeout(bootTimeoutMs, () => resolve("timed-out"));
  });
  let stopControllerChange: () => void = () => undefined;
  let controllerChanged = false;
  let reloadRequested = false;
  let resolveActivation: () => void = () => undefined;
  const activation = new Promise<"activated">((resolve) => {
    resolveActivation = () => resolve("activated");
  });
  const reloadOnce = () => {
    if (reloadRequested) return;
    reloadRequested = true;
    stopControllerChange();
    port.reload();
  };
  if (port.controlledAtLoad) {
    try {
      // Subscribe before registration: an update may naturally activate while
      // the explicit navigation is between its old response and composition.
      stopControllerChange = port.onControllerChange(() => {
        if (controllerChanged) return;
        controllerChanged = true;
        resolveActivation();
        reloadOnce();
      });
    } catch {
      stopTimeout();
      return "boot-current";
    }
  }

  const registrationResult = Promise.resolve()
    .then(() => port.register())
    .then(
      (registration) => ({ kind: "registered", registration }) as const,
      () => ({ kind: "registration-failed" }) as const,
    );
  const firstResult = await Promise.race([
    registrationResult,
    deadline.then(() => ({ kind: "timed-out" }) as const),
    activation.then(() => ({ kind: "controller-changed" }) as const),
  ]);
  if (firstResult.kind === "controller-changed") {
    stopTimeout();
    return "reload-requested";
  }
  if (firstResult.kind !== "registered") {
    stopControllerChange();
    stopTimeout();
    return "boot-current";
  }

  if (controllerChanged) {
    stopTimeout();
    return "reload-requested";
  }

  const waiting = firstResult.registration.waiting;
  if (!waiting) {
    const probe = port.probeControllingRelease();
    const releaseResult = await Promise.race([
      probe.result.then(
        (releaseId) => ({ kind: "release", releaseId }) as const,
        () => ({ kind: "probe-failed" }) as const,
      ),
      deadline.then(() => ({ kind: "timed-out" }) as const),
    ]);
    probe.stop();
    stopTimeout();
    if (controllerChanged) return "reload-requested";
    if (
      releaseResult.kind === "release"
      && releaseResult.releaseId !== null
      && releaseResult.releaseId !== loadedReleaseId
    ) {
      // One reload per loaded release. If the document that comes back is
      // still this release, the controller is not going to serve a newer one
      // by reloading again; boot what we have rather than loop.
      if (port.reloadedForMismatch(loadedReleaseId)) {
        stopControllerChange();
        return "boot-current";
      }
      port.rememberMismatchReload(loadedReleaseId);
      reloadOnce();
      return "reload-requested";
    }
    stopControllerChange();
    return "boot-current";
  }

  const activationRequest = port.requestWaitingActivation?.(waiting);
  let earlyBoot: Promise<"deferred" | "rejected">;
  if (activationRequest) {
    earlyBoot = activationRequest.result.then(
      (status): Promise<"deferred" | "rejected"> =>
        status === "deferred" || status === "rejected"
          ? Promise.resolve(status)
          : new Promise(() => undefined),
      (): Promise<"deferred" | "rejected"> => Promise.resolve("rejected"),
    );
  } else {
    earlyBoot = new Promise(() => undefined);
    try {
      waiting.postMessage({ type: protocol.messageType });
    } catch {
      stopControllerChange();
      stopTimeout();
      return "boot-current";
    }
  }

  const result = await Promise.race([activation, deadline, earlyBoot]);
  activationRequest?.stop();
  stopTimeout();
  if (result === "timed-out") {
    // Covers the narrow ordering where both promises settled before this
    // continuation ran but the deadline won Promise.race.
    if (controllerChanged) reloadOnce();
    return "boot-current";
  }
  if (result === "deferred" || result === "rejected") {
    if (controllerChanged) {
      reloadOnce();
      return "reload-requested";
    }
    stopControllerChange();
    return "boot-current";
  }

  // controllerchange can be emitted more than once, but this boundary performs
  // one non-retriable navigation for the worker activated by this page load.
  reloadOnce();
  return "reload-requested";
}

const RELEASE_PROBE_TIMEOUT_MS = 250;
const ACTIVATION_ACK_TIMEOUT_MS = 2_000;

export function createBrowserPwaUpdatePort(baseUrl: string): PwaUpdatePort | null {
  if (!("serviceWorker" in navigator)) return null;

  return {
    controlledAtLoad: navigator.serviceWorker.controller !== null,
    register: () => navigator.serviceWorker.register(`${baseUrl}sw.js`, { scope: baseUrl }),
    probeControllingRelease: () => {
      // The controller is authoritative for this document's requests. The
      // registration's active worker can be newer while the old controller is
      // still serving this client; controllerchange covers the transition.
      const controller = navigator.serviceWorker.controller;
      const channel = new MessageChannel();
      let stopped = false;
      let fallbackTimer: number | undefined;
      const result = new Promise<string | null>((resolve) => {
        const finish = (value: string | null) => {
          if (stopped) return;
          stopped = true;
          if (fallbackTimer !== undefined) window.clearTimeout(fallbackTimer);
          resolve(value);
        };
        channel.port1.onmessage = (event: MessageEvent<unknown>) => {
          const response = event.data;
          finish(
            typeof response === "object"
              && response !== null
              && "type" in response
              && response.type === protocol.releaseResponseType
              && "releaseId" in response
              && typeof response.releaseId === "string"
              ? response.releaseId
              : null,
          );
        };
        if (!controller) {
          finish(null);
          return;
        }
        // Fail fast when a legacy pre-handshake controller ignores GET_RELEASE_ID.
        fallbackTimer = window.setTimeout(() => finish(null), RELEASE_PROBE_TIMEOUT_MS);
        try {
          controller.postMessage(
            { type: protocol.releaseRequestType },
            [channel.port2],
          );
        } catch {
          finish(null);
        }
      });
      return {
        result,
        stop: () => {
          stopped = true;
          if (fallbackTimer !== undefined) window.clearTimeout(fallbackTimer);
          channel.port1.close();
          channel.port2.close();
        },
      };
    },
    requestWaitingActivation: (waiting) => {
      const channel = new MessageChannel();
      let stopped = false;
      let fallbackTimer: number | undefined;
      const result = new Promise<WaitingActivationStatus>((resolve) => {
        const finish = (status: WaitingActivationStatus) => {
          if (stopped) return;
          stopped = true;
          if (fallbackTimer !== undefined) window.clearTimeout(fallbackTimer);
          resolve(status);
        };
        channel.port1.onmessage = (event: MessageEvent<unknown>) => {
          const response = event.data;
          if (
            typeof response === "object"
            && response !== null
            && "type" in response
            && response.type === protocol.activationResultType
            && "status" in response
            && (response.status === "activated" || response.status === "deferred")
          ) {
            finish(response.status);
          }
        };
        fallbackTimer = window.setTimeout(() => finish("activated"), ACTIVATION_ACK_TIMEOUT_MS);
        try {
          waiting.postMessage({ type: protocol.messageType }, [channel.port2]);
        } catch {
          finish("rejected");
        }
      });
      return {
        result,
        stop: () => {
          stopped = true;
          if (fallbackTimer !== undefined) window.clearTimeout(fallbackTimer);
          channel.port1.close();
          channel.port2.close();
        },
      };
    },
    onControllerChange: (listener) => {
      navigator.serviceWorker.addEventListener(protocol.controllerChangeEvent, listener, { once: true });
      return () => navigator.serviceWorker.removeEventListener(protocol.controllerChangeEvent, listener);
    },
    onTimeout: (timeoutMs, listener) => {
      const timeout = window.setTimeout(listener, timeoutMs);
      return () => window.clearTimeout(timeout);
    },
    reload: () => window.location.reload(),
    // sessionStorage: scoped to this tab, gone when it closes, so the next
    // visit gets its one honest reload again. A storage that refuses (private
    // mode, quota) reads as "not yet", which is the pre-guard behaviour.
    reloadedForMismatch: (loadedReleaseId) => {
      try {
        return window.sessionStorage.getItem(MISMATCH_RELOAD_KEY) === loadedReleaseId;
      } catch {
        return false;
      }
    },
    rememberMismatchReload: (loadedReleaseId) => {
      try {
        window.sessionStorage.setItem(MISMATCH_RELOAD_KEY, loadedReleaseId);
      } catch {
        // Nothing to do: the guard degrades to the pre-guard behaviour.
      }
    },
  };
}

const MISMATCH_RELOAD_KEY = "ibeetkidz.pwa.mismatch-reload";

export function prepareBrowserPwaUpdate(
  baseUrl: string,
  bootTimeoutMs: number,
  loadedReleaseId: string,
): Promise<PwaUpdateDisposition> {
  const port = createBrowserPwaUpdatePort(baseUrl);
  return port
    ? prepareWaitingPwaUpdate(port, bootTimeoutMs, loadedReleaseId)
    : Promise.resolve("boot-current");
}
