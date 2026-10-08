'use client';

import { Toast } from 'radix-ui';
import { createContext, type ReactNode, useCallback, useContext, useState } from 'react';

type Notify = (message: string, tone?: 'success' | 'danger') => void;
const Ctx = createContext<Notify>(() => undefined);

export const useToast = (): Notify => useContext(Ctx);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<{ id: number; message: string; tone: string }[]>([]);
  const notify = useCallback<Notify>((message, tone = 'success') => {
    setItems((xs) => [...xs, { id: Date.now() + Math.random(), message, tone }]);
  }, []);
  return (
    <Ctx.Provider value={notify}>
      <Toast.Provider duration={4000}>
        {children}
        {items.map((i) => (
          <Toast.Root
            key={i.id}
            onOpenChange={(open) => {
              if (!open) setItems((xs) => xs.filter((x) => x.id !== i.id));
            }}
            className={`rounded-lg border border-line bg-surface px-4 py-3 text-sm shadow-lg ${
              i.tone === 'danger' ? 'text-danger' : 'text-text'
            }`}
          >
            <Toast.Description>{i.message}</Toast.Description>
          </Toast.Root>
        ))}
        <Toast.Viewport className="fixed bottom-4 end-4 z-50 flex w-80 max-w-[calc(100%-2rem)] flex-col gap-2" />
      </Toast.Provider>
    </Ctx.Provider>
  );
}
