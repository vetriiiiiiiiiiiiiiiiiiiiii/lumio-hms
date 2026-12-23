/** @type {import('next').NextConfig} */
const API_INTERNAL_URL = process.env.API_INTERNAL_URL ?? 'http://127.0.0.1:4000';

export default {
  poweredByHeader: false,
  reactStrictMode: true,
  // Shared React pieces are TypeScript source.
  transpilePackages: ['@lumio/ui'],
  // In production nginx sends /api straight to the API; this rewrite covers local dev and
  // deployments without nginx. NOTE: rewrites are fixed at build time, so set
  // API_INTERNAL_URL when running `next build` on the server. The browser always talks to its own origin (no CORS).
  async rewrites() {
    return [
      { source: '/api/v1/:path*', destination: `${API_INTERNAL_URL}/api/v1/:path*` },
      // The hospital app in the browser: its files are copied into public/app at build time.
      { source: '/app', destination: '/app/index.html' },
      // Demonstration script for hospitals; contains demo logins but never a password.
      { source: '/roleplay', destination: '/roleplay/index.html' },
    ];
  },
  // Links in prescription messages sent before 2026-12-23.
  async redirects() {
    return [{ source: '/patient/prescriptions', destination: '/patient/records', permanent: false }];
  },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
        ],
      },
    ];
  },
};
