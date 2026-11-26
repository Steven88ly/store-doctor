/**
 * Security headers on every route (pages and API).
 *
 * CSP is deliberately partial: it locks framing, plugins, <base> and
 * form targets. It does not restrict script-src, because Next.js
 * inlines its bootstrap scripts and a nonce setup isn't worth the
 * demo-day risk; React escapes all rendered store text, and the store
 * preview runs in a script-less sandboxed iframe with its own CSP
 * (lib/snapshot.ts).
 *
 * @type {import('next').NextConfig}
 */
const nextConfig = {
  poweredByHeader: false,
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          {
            key: "Content-Security-Policy",
            value: "frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'",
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
