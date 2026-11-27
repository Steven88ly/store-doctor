/**
 * Security headers on every route (pages and API).
 *
 * CSP is deliberately partial: it locks framing, plugins and form
 * targets. No base-uri: the store preview is an <iframe srcdoc>, which
 * inherits this policy, and it needs its own <base href=store> (it sets
 * its own base-uri, pinned to the store). It does not restrict script-src, because Next.js
 * inlines its bootstrap scripts and a nonce setup isn't worth the
 * demo-day risk; React escapes all rendered store text, and the store
 * preview runs in a script-less sandboxed iframe with its own CSP
 * (lib/snapshot.ts).
 *
 * @type {import('next').NextConfig}
 */
const nextConfig = {
  poweredByHeader: false,
  // Tier 2 render: load Playwright + serverless Chromium from node_modules
  // at runtime instead of bundling them, and ship Chromium's compressed
  // binary (read from disk, so the file tracer can't see it) with the
  // audit function.
  serverExternalPackages: ["playwright-core", "@sparticuz/chromium"],
  outputFileTracingIncludes: {
    "/api/audit": ["./node_modules/@sparticuz/chromium/bin/**"],
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          {
            key: "Content-Security-Policy",
            value: "frame-ancestors 'none'; object-src 'none'; form-action 'self'",
          },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          // The app links out to audited stores ("Open live"); don't tell them who's auditing.
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=()" },
        ],
      },
    ];
  },
};

module.exports = nextConfig;
