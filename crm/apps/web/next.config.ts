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
      {
        // The Android client app (see src/components/portal/portal-app-download.tsx). Saved as a
        // file, and re-checked often so a new version reaches clients the same day.
        source: '/downloads/:path*',
        headers: [
          { key: 'Content-Type', value: 'application/vnd.android.package-archive' },
          { key: 'Content-Disposition', value: 'attachment' },
          { key: 'Cache-Control', value: 'public, max-age=300, must-revalidate' },
        ],
      },
    ];
  },
};

export default withNextIntl(config);
