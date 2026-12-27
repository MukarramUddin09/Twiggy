import type { NextConfig } from "next";

const backendUrl = (process.env.BACKEND_URL || "http://localhost:3000").replace(
  /\/$/,
  ""
);

const nextConfig: NextConfig = {
  async rewrites() {
    return [
      {
        source: "/api/:path*",
        destination: `${backendUrl}/api/:path*`,
      },
      {
        source: "/mcp",
        destination: `${backendUrl}/mcp`,
      },
    ];
  },
};

export default nextConfig;
