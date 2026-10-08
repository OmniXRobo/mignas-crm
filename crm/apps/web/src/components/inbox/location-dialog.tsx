'use client';

import { LocateFixed } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Button } from '../ui/button';
import { Dialog } from '../ui/dialog';
import { Field, Input } from '../ui/field';

export interface Place {
  latitude: number;
  longitude: number;
  name?: string;
  address?: string;
}

/**
 * Reads coordinates from what staff usually have at hand: "25.2048, 55.2708", or a Google Maps,
 * Apple Maps or OpenStreetMap link.
 */
export function parseCoordinates(text: string): { latitude: number; longitude: number } | null {
  const s = decodeURIComponent(text.trim());
  const patterns = [
    /@(-?\d{1,2}(?:\.\d+)?),\s*(-?\d{1,3}(?:\.\d+)?)/, // google.com/maps/@lat,lng,zoom
    /[?&](?:q|query|ll|sll|daddr)=(-?\d{1,2}(?:\.\d+)?),\s*(-?\d{1,3}(?:\.\d+)?)/, // ?q=lat,lng
    /mlat=(-?\d{1,2}(?:\.\d+)?)&mlon=(-?\d{1,3}(?:\.\d+)?)/, // openstreetmap
    /!3d(-?\d{1,2}(?:\.\d+)?)!4d(-?\d{1,3}(?:\.\d+)?)/, // google place data
    /^(-?\d{1,2}(?:\.\d+)?)\s*[, ]\s*(-?\d{1,3}(?:\.\d+)?)$/, // plain "lat, lng"
  ];
  for (const p of patterns) {
    const m = p.exec(s);
    if (m) {
      const latitude = Number(m[1]);
      const longitude = Number(m[2]);
      if (Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180) return { latitude, longitude };
    }
  }
  return null;
}

export function LocationDialog({
  onSend,
  onClose,
}: {
  onSend: (p: Place) => void;
  onClose: () => void;
}) {
  const t = useTranslations('inbox');
  const tc = useTranslations('common');
  const [where, setWhere] = useState('');
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [error, setError] = useState<string | undefined>();
  const [locating, setLocating] = useState(false);

  const here = () => {
    if (!('geolocation' in navigator)) {
      setError(t('locationUnavailable'));
      return;
    }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocating(false);
        setWhere(`${pos.coords.latitude.toFixed(6)}, ${pos.coords.longitude.toFixed(6)}`);
        setError(undefined);
      },
      () => {
        setLocating(false);
        setError(t('locationDenied'));
      },
      { enableHighAccuracy: true, timeout: 15_000 },
    );
  };

  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={t('sendLocation')}
      description={t('sendLocationHelp')}
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          const c = parseCoordinates(where);
          if (!c) {
            setError(t('locationInvalid'));
            return;
          }
          onSend({
            ...c,
            ...(name.trim() ? { name: name.trim() } : {}),
            ...(address.trim() ? { address: address.trim() } : {}),
          });
          onClose();
        }}
      >
        <Button variant="secondary" onClick={here} busy={locating}>
          <LocateFixed className="size-4" aria-hidden />
          {t('useMyLocation')}
        </Button>
        <Field label={t('locationWhere')} error={error} hint={t('locationWhereHint')}>
          {(p) => (
            <Input
              {...p}
              value={where}
              onChange={(e) => {
                setWhere(e.target.value);
                setError(undefined);
              }}
              dir="ltr"
              required
            />
          )}
        </Field>
        <Field label={t('locationName')}>
          {(p) => (
            <Input
              {...p}
              value={name}
              maxLength={200}
              onChange={(e) => {
                setName(e.target.value);
              }}
              dir="auto"
            />
          )}
        </Field>
        <Field label={t('locationAddress')}>
          {(p) => (
            <Input
              {...p}
              value={address}
              maxLength={500}
              onChange={(e) => {
                setAddress(e.target.value);
              }}
              dir="auto"
            />
          )}
        </Field>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            {tc('cancel')}
          </Button>
          <Button type="submit">{t('send')}</Button>
        </div>
      </form>
    </Dialog>
  );
}
