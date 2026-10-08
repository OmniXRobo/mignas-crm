import type { CookieOptions, Response } from 'express';

export const COOKIE = {
  staffAccess: 'fd_at',
  staffRefresh: 'fd_rt',
  portalAccess: 'fd_pat',
  portalRefresh: 'fd_prt',
  /** Trusted-device token: lets this browser skip the authenticator code (ADR 0008). */
  trustedDevice: 'fd_dev',
} as const;

const DEVICE_PATH = '/api/v1/auth';

export function setDeviceCookie(
  res: Response,
  device: { token: string; expiresAt: Date },
  secure: boolean,
): void {
  res.cookie(COOKIE.trustedDevice, device.token, {
    httpOnly: true,
    sameSite: 'lax',
    secure,
    path: DEVICE_PATH,
    expires: device.expiresAt,
  });
}

export function clearDeviceCookie(res: Response, secure: boolean): void {
  res.clearCookie(COOKIE.trustedDevice, {
    httpOnly: true,
    sameSite: 'lax',
    secure,
    path: DEVICE_PATH,
  });
}

/** Host-only, HttpOnly, SameSite=Lax. The refresh cookie is only sent to the refresh endpoint. */
export function setAuthCookies(
  res: Response,
  kind: 'staff' | 'portal',
  tokens: { access: string; accessExpiresAt: Date; refresh: string; refreshExpiresAt: Date },
  secure: boolean,
): void {
  const base: CookieOptions = { httpOnly: true, sameSite: 'lax', secure };
  const [a, r, refreshPath] =
    kind === 'staff'
      ? [COOKIE.staffAccess, COOKIE.staffRefresh, '/api/v1/auth/refresh']
      : [COOKIE.portalAccess, COOKIE.portalRefresh, '/api/v1/portal/auth/refresh'];
  res.cookie(a, tokens.access, { ...base, path: '/', expires: tokens.accessExpiresAt });
  res.cookie(r, tokens.refresh, { ...base, path: refreshPath, expires: tokens.refreshExpiresAt });
}

export function clearAuthCookies(res: Response, kind: 'staff' | 'portal', secure: boolean): void {
  const base: CookieOptions = { httpOnly: true, sameSite: 'lax', secure };
  if (kind === 'staff') {
    res.clearCookie(COOKIE.staffAccess, { ...base, path: '/' });
    res.clearCookie(COOKIE.staffRefresh, { ...base, path: '/api/v1/auth/refresh' });
  } else {
    res.clearCookie(COOKIE.portalAccess, { ...base, path: '/' });
    res.clearCookie(COOKIE.portalRefresh, { ...base, path: '/api/v1/portal/auth/refresh' });
  }
}
