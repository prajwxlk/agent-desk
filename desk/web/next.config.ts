import type { NextConfig } from "next";
import { join } from "node:path";

const DESK_SERVER = `http://127.0.0.1:${process.env.DESK_SERVER_PORT ?? 4311}`;

const nextConfig: NextConfig = {
  // The event stream must not be buffered by compression.
  compress: false,
  devIndicators: false,
  // The web app only talks to the desk server, through this rewrite.
  async rewrites() {
    return [{ source: "/api/:path*", destination: `${DESK_SERVER}/api/:path*` }];
  },
  turbopack: {
    root: join(process.cwd(), "..", ".."),
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
