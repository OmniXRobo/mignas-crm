'use client';

import { Eye, EyeOff } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { type InputHTMLAttributes, useState } from 'react';
import { cn } from './cn';
import { Input } from './field';

/** Password field with a show/hide button, so people can check what they typed or pasted. */
export function PasswordInput({
  className,
  dir,
  ...props
}: Omit<InputHTMLAttributes<HTMLInputElement>, 'type'>) {
  const t = useTranslations('common');
  const [visible, setVisible] = useState(false);
  return (
    // The wrapper takes the input's direction so the button always sits at the text's end.
    <div className="relative" dir={dir}>
      <Input {...props} type={visible ? 'text' : 'password'} className={cn('pe-11', className)} />
      <button
        type="button"
        onClick={() => {
          setVisible((v) => !v);
        }}
        aria-label={visible ? t('hidePassword') : t('showPassword')}
        aria-pressed={visible}
        aria-controls={props.id}
        className="absolute inset-y-0 end-0 flex w-10 items-center justify-center rounded-e-lg text-muted hover:text-text focus-visible:outline-2 focus-visible:outline-primary"
      >
        {visible ? (
          <EyeOff className="size-5" aria-hidden />
        ) : (
          <Eye className="size-5" aria-hidden />
        )}
      </button>
    </div>
  );
}
