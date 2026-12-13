import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  devIndicators: false,
  turbopack: {},
  webpack(config, { dev }) {
    // The unminified PDF.js webpack bootstrap collides with Next's dev runtime.
    if (dev) {
      config.resolve.alias["./build/pdf.worker.mjs$"] = require.resolve("pdfjs-dist/build/pdf.worker.min.mjs");
      config.resolve.alias["./build/pdf.mjs$"] = require.resolve("pdfjs-dist/build/pdf.min.mjs");
    }
    return config;
  },
};

export default nextConfig;
