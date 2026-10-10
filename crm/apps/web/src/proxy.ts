import { type NextRequest, NextResponse } from 'next/server';

/**
 * One Next.js app serves two hosts:
 * - soft.omnixglobalai.com: staff (L0–L3), every route except /portal.
 * - user.omnixglobalai.com: clients (L4), whose paths are rewritten under /portal.
 * The staff host never serves /portal, and the portal host can only reach /portal pages.
 * /privacy (the privacy policy) and /downloads (the Android app) are the same on both hosts.
 */
const PORTAL_HOST = (process.env.PORTAL_HOST ?? 'my.localhost').toLowerCase();

export function proxy(req: NextRequest): NextResponse {
  const host = (req.headers.get('host') ?? '').split(':')[0]?.toLowerCase() ?? '';
  const { pathname } = req.nextUrl;
  const isPortalPath = pathname === '/portal' || pathname.startsWith('/portal/');
  // The privacy policy is served as-is on every host.
  if (pathname === '/privacy') return NextResponse.next();

  if (host === PORTAL_HOST) {
    const url = req.nextUrl.clone();
    url.pathname = isPortalPath ? pathname : `/portal${pathname === '/' ? '' : pathname}`;
    return NextResponse.rewrite(url);
  }
  if (isPortalPath) return new NextResponse('Not found', { status: 404 });
  return NextResponse.next();
}

export const config = {
  matcher: [
    '/((?!api/|_next/|brand/|icons/|downloads/|icon.png|apple-icon.png|manifest.webmanifest|favicon.ico).*)',
  ],
};
