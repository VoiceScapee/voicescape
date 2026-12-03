/** @type {import('next').NextConfig} */
const nextConfig = {
  async redirects() {
    return [
      // /townhall is the natural URL users type/bookmark, but the actual
      // Town Hall forum lives at /forum. Redirect instead of 404ing.
      { source: "/townhall", destination: "/forum", permanent: true },
      { source: "/townhall/", destination: "/forum", permanent: true },
      // /treasury was retired; treasury content now lives on the fundraiser board.
      { source: "/treasury", destination: "/fundraiser", permanent: true },
      { source: "/treasury/", destination: "/fundraiser", permanent: true },
    ];
  },
  // Security headers (CSP, X-Frame-Options, Permissions-Policy) live in
  // vercel.json ONLY — it is the single source of truth. A headers()
  // entry here used to set `frame-ancestors *` for /embed/*, but live
  // probes (Dec 3, 2026 audit) showed Vercel serves vercel.json's CSP
  // instead and this file's CSP never reaches the browser, so the entry
  // was dead config that misled readers about what /embed/* allows.
  // Do not re-add CSP here: two CSP headers are enforced together by
  // browsers (intersection), so a duplicate would silently tighten the
  // policy. /embed/* framing is allowed via vercel.json's /embed/:path*
  // entry (frame-ancestors *); every other path gets frame-ancestors
  // 'self' plus X-Frame-Options: SAMEORIGIN from the global entry.
  async headers() {
    return [];
  },
  webpack: (config, { isServer }) => {
    if (isServer) {
      config.externals.push("hashconnect", "@hashgraph/sdk");
    } else {
      // Split the large wallet chunk into smaller pieces (<500KB).
      // Vercel's CDN fails to serve the single 2.2MB chunk (ChunkLoadError).
      // (Fully defensive: optimization structure may not exist in dev mode.)
      config.optimization = config.optimization || {};
      config.optimization.splitChunks = config.optimization.splitChunks || {};
      config.optimization.splitChunks.cacheGroups =
        config.optimization.splitChunks.cacheGroups || {};
      config.optimization.splitChunks.cacheGroups.walletSplit = {
        test: /[\\/]node_modules[\\/](hashconnect|@walletconnect|@hashgraph|@hiero-ledger)[\\/]/,
        name: "wallet-chunk",
        chunks: "all",
        enforce: true,
        maxSize: 500000, // 500KB max per chunk
      };
    }
    return config;
  },
};
module.exports = nextConfig;
