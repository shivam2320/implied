/** @type {import('next').NextConfig} */
// Normalize the deploy value so `https://api.example.com/` does not produce
// rewrite destinations such as `https://api.example.com//v1/...`.
const DEFAULT_API_ORIGIN = process.env.NODE_ENV === 'production'
  ? 'https://implied.osirislabs.xyz'
  : 'http://localhost:4000';
const API_ORIGIN = (process.env.API_ORIGIN || DEFAULT_API_ORIGIN).replace(/\/+$/, '');
const nextConfig = {
  // Isolate verification builds from a running development server's cache.
  distDir: process.env.IMPLIED_NEXT_DIST_DIR || '.next',
  reactStrictMode: true,
  // Shared probability code uses NodeNext .js specifiers for its TypeScript sources.
  webpack(config) {
    config.resolve.extensionAlias = { ...config.resolve.extensionAlias, '.js': ['.ts', '.tsx', '.js'] };
    return config;
  },
  // Proxy API + websocket to the Implied backend so the browser talks same-origin
  // (no CORS). Point API_ORIGIN at the deployed backend in production.
  async rewrites() {
    return [
      { source: '/v1/:path*', destination: `${API_ORIGIN}/v1/:path*` },
      { source: '/ws/:path*', destination: `${API_ORIGIN}/ws/:path*` },
    ];
  },
};
export default nextConfig;
