'use client';

import { Plus, X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Button } from '../ui/button';
import { Dialog } from '../ui/dialog';
import { Field, Input } from '../ui/field';

export interface ContactCard {
  name: string;
  phones: string[];
}

const PHONE = /^\+?[\d\s().-]{6,24}$/;

/** WhatsApp's "Contact" attachment: a name and up to five phone numbers. */
export function ContactCardDialog({
  onSend,
  onClose,
}: {
  onSend: (c: ContactCard) => void;
  onClose: () => void;
}) {
  const t = useTranslations('inbox');
  const tc = useTranslations('common');
  const [name, setName] = useState('');
  const [phones, setPhones] = useState<string[]>(['']);
  const [error, setError] = useState<string | undefined>();

  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={t('sendContact')}
      description={t('sendContactHelp')}
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          const list = phones.map((p) => p.trim()).filter(Boolean);
          if (!list.length || list.some((p) => !PHONE.test(p))) {
            setError(t('contactPhoneInvalid'));
            return;
          }
          onSend({ name: name.trim(), phones: list });
          onClose();
        }}
      >
        <Field label={t('contactName')}>
          {(p) => (
            <Input
              {...p}
              value={name}
              maxLength={200}
              required
              dir="auto"
              onChange={(e) => {
                setName(e.target.value);
              }}
            />
          )}
        </Field>
        {phones.map((phone, i) => (
          <div key={i} className="flex items-end gap-2">
            <div className="flex-1">
              <Field
                label={t('contactPhone', { n: i + 1 })}
                error={i === phones.length - 1 ? error : undefined}
              >
                {(p) => (
                  <Input
                    {...p}
                    value={phone}
                    type="tel"
                    dir="ltr"
                    placeholder="+971 50 123 4567"
                    required={i === 0}
                    onChange={(e) => {
                      const v = e.target.value;
                      setPhones((all) => all.map((x, j) => (j === i ? v : x)));
                      setError(undefined);
                    }}
                  />
                )}
              </Field>
            </div>
            {phones.length > 1 ? (
              <Button
                variant="ghost"
                aria-label={t('contactRemovePhone')}
                onClick={() => {
                  setPhones((all) => all.filter((_, j) => j !== i));
                }}
              >
                <X className="size-4" aria-hidden />
              </Button>
            ) : null}
          </div>
        ))}
        {phones.length < 5 ? (
          <div>
            <Button
              variant="secondary"
              onClick={() => {
                setPhones((all) => [...all, '']);
              }}
            >
              <Plus className="size-4" aria-hidden />
              {t('contactAddPhone')}
            </Button>
          </div>
        ) : null}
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
