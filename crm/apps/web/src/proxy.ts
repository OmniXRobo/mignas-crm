import { type NextRequest, NextResponse } from 'next/server';

/**
 * One Next.js app serves two hosts:
 * - crm.demotravel.example: staff (L0–L3), every route except /portal.
 * - my.demotravel.example: clients (L4), whose paths are rewritten under /portal.
 * The staff host never serves /portal, and the portal host can only reach /portal pages.
 * /careers (public job openings) and /privacy (the privacy policy) are the same on both hosts.
 */
const PORTAL_HOST = (process.env.PORTAL_HOST ?? 'my.localhost').toLowerCase();

export function proxy(req: NextRequest): NextResponse {
  const host = (req.headers.get('host') ?? '').split(':')[0]?.toLowerCase() ?? '';
  const { pathname } = req.nextUrl;
  const isPortalPath = pathname === '/portal' || pathname.startsWith('/portal/');
  // The public careers page (ADR 0024) is served as-is on every host.
  if (pathname === '/careers' || pathname.startsWith('/careers/') || pathname === '/privacy')
    return NextResponse.next();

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
    '/((?!api/|_next/|brand/|icons/|icon.png|apple-icon.png|manifest.webmanifest|favicon.ico).*)',
  ],
};
