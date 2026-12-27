import type { QrLinkInput, QrNumberView } from '@flydesk/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';

export const QR_KEY = ['whatsapp-qr'];

/** While something is about to change the screen looks every few seconds, else once a minute. */
export function pollEvery(numbers: QrNumberView[] | undefined): number {
  return numbers?.some(
    (n) => n.unlinking || ['connecting', 'qr', 'reconnecting'].includes(n.status) || n.waiting > 0,
  )
    ? 4_000
    : 30_000;
}

/** Linked, or waiting for the gateway: not something to scan a code for. */
export const isLinked = (n: QrNumberView): boolean =>
  n.status === 'connected' || n.status === 'reconnecting';

export function useQrLink(onStarted: (n: QrNumberView) => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: QrLinkInput) => api<QrNumberView>('/whatsapp/qr/link', { body }),
    onSuccess: (n) => {
      onStarted(n);
      void qc.invalidateQueries({ queryKey: QR_KEY });
    },
  });
}
