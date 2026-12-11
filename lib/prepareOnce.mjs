// Makes a Next.js custom server's prepare() run once per server instead of once per request.
//
// Why: Firebase's web-frameworks adapter (firebase-frameworks 0.11.8, the latest) calls
// `await nextApp.prepare()` at the top of EVERY request. In Next 16, NextCustomServer.prepare()
// is not idempotent: each call runs getRequestHandlers() again, which builds a whole new
// router server and registers a fresh process 'uncaughtException' listener whose closure keeps
// that server reachable forever. Measured on the deployed bundle (2026-12-11, local harness):
// ~70 KB retained and ~10 ms of rebuild per request, +1 listener per request — a slow leak
// ("MaxListenersExceededWarning: 11 uncaughtException listeners" is its symptom in the logs).
// With this patch: listeners flat, responses byte-identical. A normal custom server calls
// prepare() once; this makes firebase-frameworks behave like one.
//
// Pure on purpose (no Node APIs, no env): next.config.mjs passes in `require("next")` and
// decides whether to call this at all, so the logic is unit-testable without a server.

const MARK = Symbol.for("harbor-report.prepareOnce");

/**
 * Patches NextCustomServer.prototype.prepare in place, through the prototype of a throwaway
 * instance (the class itself is not exported; constructing one only stores its options).
 *
 * After the patch, for a production server:
 * - prepare() on a server that already finished preparing resolves at once (this also covers
 *   a server prepared by an unpatched call that started before the patch was installed);
 * - concurrent first calls share one in-flight preparation;
 * - a failed preparation is not cached, so the next request retries it.
 * Dev servers are left on the original behaviour.
 *
 * @param {(options: object) => any} createServer the default export of "next"
 * @param {string} dir the app directory (only used to build the throwaway instance)
 * @returns {"patched" | "already-patched" | "unsupported"}
 *   "unsupported" when Next's shape is not what this expects; nothing is changed then.
 */
export function installPrepareOnce(createServer, dir) {
  let probe;
  try {
    probe = createServer({ dev: false, dir });
  } catch {
    return "unsupported";
  }
  const proto = probe && Object.getPrototypeOf(probe);
  // The contract this relies on, checked rather than assumed: NextCustomServer serves through
  // getInit(), which throws until prepare() has finished. "Prepared" is decided by calling it, not
  // by reading the private-ish field behind it, so a renamed field can't silently undo the fix. And
  // if an unprepared server's getInit() did NOT throw, every server would look ready and never be
  // prepared at all — so that shape is refused instead of patched.
  if (!proto || typeof proto.prepare !== "function" || typeof proto.getInit !== "function") {
    return "unsupported";
  }
  if (proto.prepare[MARK]) return "already-patched";
  if (isPrepared(probe)) return "unsupported";

  const original = proto.prepare;
  /** @type {WeakMap<object, Promise<void>>} */
  const inFlight = new WeakMap();

  function prepareOnce(...args) {
    if (this?.options?.dev) return original.apply(this, args);
    if (isPrepared(this)) return Promise.resolve();
    let pending = inFlight.get(this);
    if (!pending) {
      pending = Promise.resolve()
        .then(() => original.apply(this, args))
        .finally(() => inFlight.delete(this));
      inFlight.set(this, pending);
    }
    return pending;
  }
  prepareOnce[MARK] = true;
  proto.prepare = prepareOnce;
  return "patched";
}

function isPrepared(server) {
  try {
    server.getInit();
    return true;
  } catch {
    return false;
  }
}
