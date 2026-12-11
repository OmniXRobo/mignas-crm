'use client';

import type { AttendanceSource, GeoPoint } from '@flydesk/shared';

export type GeoFailure = 'unsupported' | 'denied' | 'unavailable' | 'timeout';

export class GeoError extends Error {
  constructor(readonly reason: GeoFailure) {
    super(reason);
  }
}

/** The phone app adds "FlyDeskApp" to its user agent; an installed PWA runs standalone. */
export function attendanceSource(): AttendanceSource {
  if (typeof navigator === 'undefined') return 'web';
  if (navigator.userAgent.includes('FlyDeskApp')) return 'app';
  if (typeof window !== 'undefined' && window.matchMedia('(display-mode: standalone)').matches)
    return 'app';
  return 'web';
}

export function toPoint(pos: GeolocationPosition): GeoPoint {
  return {
    latitude: pos.coords.latitude,
    longitude: pos.coords.longitude,
    accuracyM: Number.isFinite(pos.coords.accuracy) ? Math.round(pos.coords.accuracy) : null,
  };
}

export function failureOf(err: GeolocationPositionError): GeoFailure {
  if (err.code === err.PERMISSION_DENIED) return 'denied';
  if (err.code === err.TIMEOUT) return 'timeout';
  return 'unavailable';
}

/**
 * The device's current position, asking for permission the first time. `maxAgeMs` 0 asks for a
 * fresh fix (sign-in and sign-out, where the office range needs where the person is now).
 */
export function currentPosition(timeoutMs = 20_000, maxAgeMs = 30_000): Promise<GeoPoint> {
  return new Promise((resolve, reject) => {
    if (typeof navigator === 'undefined' || !('geolocation' in navigator)) {
      reject(new GeoError('unsupported'));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        resolve(toPoint(pos));
      },
      (err) => {
        reject(new GeoError(failureOf(err)));
      },
      { enableHighAccuracy: true, timeout: timeoutMs, maximumAge: maxAgeMs },
    );
  });
}

/** A link that opens a point in OpenStreetMap (works on every device, no key needed). */
export function mapLink(p: { latitude: number; longitude: number }): string {
  const lat = p.latitude.toFixed(6);
  const lng = p.longitude.toFixed(6);
  return `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lng}#map=17/${lat}/${lng}`;
}
