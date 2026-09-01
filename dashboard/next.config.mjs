/** @type {import('next').NextConfig} */
const API_ORIGIN = process.env.API_ORIGIN || 'http://localhost:4000';
const nextConfig = {
  reactStrictMode: true,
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
