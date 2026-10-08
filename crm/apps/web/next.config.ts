import type { NextConfig } from 'next';
import createNextIntlPlugin from 'next-intl/plugin';

const withNextIntl = createNextIntlPlugin('./src/i18n/request.ts');

/**
 * In production Caddy sends /api/* on both hosts straight to the API, so cookies stay first-party.
 * This rewrite does the same in development (and is harmless behind Caddy). See ADR 0010.
 */
const apiUrl = process.env.API_INTERNAL_URL ?? 'http://localhost:4000';

const config: NextConfig = {
  output: 'standalone',
  outputFileTracingRoot: new URL('../../', import.meta.url).pathname,
  poweredByHeader: false,
  reactStrictMode: true,
  transpilePackages: ['@flydesk/ui'],
  async rewrites() {
    return [{ source: '/api/:path*', destination: `${apiUrl}/api/:path*` }];
  },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'X-Frame-Options', value: 'DENY' },
          // Our own pages may use the microphone (voice notes, WhatsApp calls) and location
          // ("use my location"); embedded content may not. Must match infra/caddy/Caddyfile.
          {
            key: 'Permissions-Policy',
            value: 'camera=(self), microphone=(self), geolocation=(self), autoplay=(self)',
          },
        ],
      },
    ];
  },
};

export default withNextIntl(config);
