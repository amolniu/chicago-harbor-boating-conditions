// Plain ESM on purpose, not next.config.ts. Firebase's frameworks adapter compiles a .ts
// config to CommonJS ({ __esModule, default }), and the deployed Next reads that object
// as the config itself — every setting is dropped ("Invalid next.config.js options
// detected: Unrecognized key(s) in object: '__esModule', 'default'" in production logs).
// .mts isn't an option either: Next only loads it where Node can strip types itself.

// Stops the deployed function rebuilding Next's server on every request (lib/prepareOnce.mjs).
// Only where Firebase's web-frameworks adapter runs the app: firebase-tools writes
// __FIREBASE_FRAMEWORKS_ENTRY__ into the generated function's .env (the deployed function, and
// the functions emulator in production mode), and firebase-frameworks — the code that calls
// prepare() per request — reads it and won't serve without it. `next build`, `next start` and
// `next dev` never take this branch.
//
// Dynamic import inside try/catch, never a static one: if firebase-tools fails to bundle this
// file it copies it into the function as-is, without lib/, and a static import of a missing
// module would fail every request. This way the site keeps serving and the log says why.
if (process.env.__FIREBASE_FRAMEWORKS_ENTRY__) {
  try {
    const { createRequire } = await import("node:module");
    const { installPrepareOnce } = await import("./lib/prepareOnce.mjs");
    const result = installPrepareOnce(createRequire(import.meta.url)("next"), process.cwd());
    if (result === "patched") console.log("prepare-once: firebase-frameworks prepare() now runs once per instance");
    if (result === "unsupported") {
      console.warn("prepare-once: Next's custom server changed shape; NOT patched — expect a per-request memory leak");
    }
  } catch (e) {
    console.warn(`prepare-once: NOT installed (${e?.code || e?.message || e}) — expect a per-request memory leak`);
  }

  // Each rebuild adds a process 'uncaughtException' listener, so their count is the leak gauge.
  // Node's own MaxListenersExceededWarning can't be: it prints once per process, and a cold start
  // already trips it (requests racing the first config load each build one server, up to Cloud
  // Run's concurrency of 80). Past 150, servers are being rebuilt per request again; warn at each
  // doubling so a growing leak shows up in the logs.
  let warnAt = 150;
  setInterval(() => {
    const n = process.listenerCount("uncaughtException");
    if (n < warnAt) return;
    console.warn(`prepare-once: ${n} uncaughtException listeners — Next is being rebuilt per request (memory leak)`);
    while (warnAt <= n) warnAt *= 2;
  }, 60_000).unref();
}

/** @type {import("next").NextConfig} */
const nextConfig = {
  // The app never uses next/image, and the optimizer behind /_next/image is where most of
  // Next's critical advisories have landed (remote code execution via AVIF/SVG, SSRF).
  // Off, the endpoint returns 404 for everything.
  images: { unoptimized: true },
  experimental: {
    // Since 16.3 `next build` writes a Turbopack cache to .next/cache (~35 MB). The deploy
    // wrapper wipes .next/cache before every build and Firebase copies all of .next into
    // the function, so the cache would only ever be uploaded, never read.
    turbopackFileSystemCacheForBuild: false,
  },
};

export default nextConfig;
