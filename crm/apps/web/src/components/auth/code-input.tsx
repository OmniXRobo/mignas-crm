'use client';

import { Field, Input } from '../ui/field';

/** Six-digit one-time code: numeric keypad on phones, paste-friendly, autofill from SMS/OTP apps. */
export function CodeInput({
  label,
  value,
  onChange,
  error,
  autoFocus = true,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  error?: string | undefined;
  autoFocus?: boolean;
}) {
  return (
    <Field label={label} error={error}>
      {(p) => (
        <Input
          {...p}
          value={value}
          onChange={(e) => {
            onChange(e.target.value.replace(/\D/g, '').slice(0, 6));
          }}
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="\d{6}"
          maxLength={6}
          autoFocus={autoFocus}
          dir="ltr"
          className="text-center font-mono text-xl tracking-[0.5em]"
        />
      )}
    </Field>
  );
}
