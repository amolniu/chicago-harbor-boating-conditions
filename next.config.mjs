// Plain ESM on purpose, not next.config.ts. Firebase's frameworks adapter compiles a .ts
// config to CommonJS ({ __esModule, default }), and the deployed Next reads that object
// as the config itself — every setting is dropped ("Invalid next.config.js options
// detected: Unrecognized key(s) in object: '__esModule', 'default'" in production logs).
// .mts isn't an option either: Next only loads it where Node can strip types itself.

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
