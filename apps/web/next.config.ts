import type { NextConfig } from 'next';

// STATIC_EXPORT=1 builds a plain static site (out/) for nginx; the dev server is unaffected.
const exportMode = process.env.STATIC_EXPORT === '1';
const nextConfig: NextConfig = {
  reactStrictMode: true,
  ...(exportMode ? { output: 'export', distDir: '.next-export', images: { unoptimized: true }, trailingSlash: true } : {}),
};
export default nextConfig;
