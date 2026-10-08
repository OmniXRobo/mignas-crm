'use client';

import { MessageCircle } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useRouter, useSearchParams } from 'next/navigation';
import { useMe } from '@/lib/me';
import { ChatList } from '../inbox/chat-list';
import { ConversationPane } from '../inbox/conversation';
import { cn } from '../ui/cn';

/**
 * The WhatsApp-style shared inbox: chat list on the start side, the open chat beside it. On phones
 * one pane shows at a time. The open chat lives in the address (?c=…), so links and Back work.
 */
export function InboxPage() {
  const t = useTranslations('inbox');
  const tc = useTranslations('common');
  const me = useMe();
  const params = useSearchParams();
  const router = useRouter();
  const selected = params.get('c');

  if (!me.can('conversation.read')) return <p className="p-6 text-muted">{tc('notAllowed')}</p>;

  return (
    <div className="flex h-[calc(100dvh-7.5rem)] min-h-0 md:h-[calc(100dvh-3.5rem)]">
      <div
        className={cn(
          'min-h-0 w-full border-e border-line md:w-[22rem] md:shrink-0 lg:w-[26rem]',
          selected ? 'hidden md:block' : 'block',
        )}
      >
        <ChatList
          selectedId={selected}
          onSelect={(id) => {
            router.push(`/inbox?c=${id}`);
          }}
        />
      </div>
      <div className={cn('relative min-w-0 flex-1', selected ? 'block' : 'hidden md:block')}>
        {selected ? (
          <ConversationPane
            key={selected}
            id={selected}
            onBack={() => {
              router.push('/inbox');
            }}
          />
        ) : (
          <div className="fd-wall flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
            <MessageCircle className="size-12 text-muted" aria-hidden />
            <p className="max-w-sm rounded-lg bg-surface px-4 py-2 text-sm text-muted">
              {t('pickChat')}
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
