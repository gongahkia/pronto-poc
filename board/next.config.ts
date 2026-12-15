import path from "node:path";
import type { NextConfig } from "next";

// The team board is its own Next.js app inside the Pronto repo. It uses the
// repo's node_modules (one lockfile) but none of Pronto's code.
const repoRoot = path.join(__dirname, "..");

const nextConfig: NextConfig = {
  output: "standalone",
  outputFileTracingRoot: repoRoot,
  turbopack: { root: repoRoot },
  poweredByHeader: false,
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          // Telegram Web shows Mini Apps in an iframe; nothing else may frame the board.
          { key: "Content-Security-Policy", value: "frame-ancestors 'self' https://web.telegram.org" },
        ],
      },
    ];
  },
};

export default nextConfig;
