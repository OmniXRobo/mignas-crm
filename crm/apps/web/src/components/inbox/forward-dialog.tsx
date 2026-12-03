'use client';

import type { ForwardResult, MessageView } from '@flydesk/shared';
import { useTranslations } from 'next-intl';
import { api } from '@/lib/api';
import { useContentText } from './bubble';
import { PickChatsDialog } from './pick-chats-dialog';

/** Pick up to five chats, as in WhatsApp, and send the message on to each. */
export function ForwardDialog({ m, onClose }: { m: MessageView; onClose: () => void }) {
  const t = useTranslations('inbox');
  const text = useContentText();
  return (
    <PickChatsDialog
      title={t('forwardTitle')}
      actionLabel={t('forward')}
      onClose={onClose}
      preview={
        <p className="line-clamp-2 rounded-lg bg-surface2 px-3 py-2 text-sm" dir="auto">
          {text(m.content)}
        </p>
      }
      send={(conversationIds, clientId) =>
        api<ForwardResult>(`/inbox/messages/${m.id}/forward`, {
          body: { conversationIds, clientId },
        })
      }
    />
  );
}
