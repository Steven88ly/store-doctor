/** @type {import('next').NextConfig} */
const nextConfig = {
  // Tier 2 rendering (Playwright) is server-only and dynamically
  // imported in lib/render.ts, so nothing special is needed here.
  // Audits run server-side; the route allows up to 5 minutes.
};

module.exports = nextConfig;
