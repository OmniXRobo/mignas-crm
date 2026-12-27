import {
  type AnyMessageContent,
  DisconnectReason,
  downloadMediaMessage,
  fetchLatestWaWebVersion,
  generateMessageIDV2,
  makeWASocket,
  proto,
  type WAMessage,
  type WAVersion,
} from 'baileys';
import type { Log } from '../log.js';
import type { QrAuthStore } from './auth-store.js';
import { isPersonalChat, peerOf, tickOf, toIncoming } from './convert.js';
import type { CloseReason, LinkedSocket, SocketEvents, SocketFactory } from './socket.js';

/** The library's logger. Its objects can hold message text and keys, so only its words are kept. */
function quiet(log: Log) {
  const drop = (): void => undefined;
  const logger = {
    level: 'error',
    child: () => logger,
    trace: drop,
    debug: drop,
    info: drop,
    warn: drop,
    error: (_obj: unknown, msg?: string) => {
      if (msg) log.debug('whatsapp library', { problem: msg });
    },
  };
  return logger;
}

export function closeReason(code: number | undefined, paired: boolean): CloseReason {
  switch (code) {
    case DisconnectReason.restartRequired:
      return 'restart';
    case DisconnectReason.loggedOut:
    case DisconnectReason.multideviceMismatch:
      return 'logged_out';
    case DisconnectReason.forbidden:
      return 'restricted';
    case DisconnectReason.timedOut:
      return paired ? 'lost' : 'qr_ended';
    default:
      return 'lost';
  }
}

const VERSION_TTL_MS = 6 * 3_600_000;

/** Connections through Baileys, the open-source WhatsApp Web client (ADR 0073). */
export function baileysFactory(log: Log): SocketFactory {
  const logger = quiet(log);
  let latest: { version: WAVersion; at: number } | null = null;
  // WhatsApp refuses versions that are too old; the library's own is the fallback.
  const version = async (): Promise<{ version: WAVersion } | object> => {
    if (latest && Date.now() - latest.at < VERSION_TTL_MS) return { version: latest.version };
    const r = await fetchLatestWaWebVersion({ signal: AbortSignal.timeout(10_000) }).catch(
      () => null,
    );
    if (!r?.isLatest) return latest ? { version: latest.version } : {};
    latest = { version: r.version, at: Date.now() };
    return { version: r.version };
  };

  return async (store: QrAuthStore, events: SocketEvents): Promise<LinkedSocket> => {
    const sock = makeWASocket({
      ...(await version()),
      auth: store.state,
      logger,
      // What the phone shows under Linked devices.
      browser: ['CRM', 'Chrome', '1.0.0'],
      // The phone keeps ringing and nobody sees the consultant as online because of the CRM.
      markOnlineOnConnect: false,
      // Only new messages: old private chats stay on the phone.
      syncFullHistory: false,
      shouldSyncHistoryMessage: () => false,
      shouldIgnoreJid: (jid) => !isPersonalChat(jid),
      emitOwnEvents: false,
    });

    sock.ev.on('creds.update', (update) => {
      Object.assign(store.creds, update);
      store.saveCreds().catch((e: unknown) => {
        log.error('linked device keys not saved', { error: String(e) });
      });
    });
    sock.ev.on('connection.update', (u) => {
      if (u.qr) events.qr(u.qr);
      if (u.connection === 'open') {
        const me = peerOf([sock.user?.id]).waId;
        if (me) events.open({ waId: me });
      }
      if (u.reachoutTimeLock)
        events.limited(
          u.reachoutTimeLock.timeEnforcementEnds ?? null,
          Boolean(u.reachoutTimeLock.isActive),
        );
      if (u.connection === 'close') {
        const error = u.lastDisconnect?.error as
          (Error & { output?: { statusCode?: number } }) | undefined;
        events.close(
          closeReason(error?.output?.statusCode, Boolean(store.creds.me)),
          error?.message ?? null,
        );
      }
    });
    const incoming = async (msg: WAMessage): Promise<void> => {
      const own = peerOf([sock.user?.id, sock.user?.lid]);
      const peer = peerOf([msg.key.remoteJid, msg.key.remoteJidAlt], msg.pushName);
      if (peer.lid && !peer.waId) {
        const pn = await sock.signalRepository.lidMapping
          .getPNForLID(`${peer.lid}@lid`)
          .catch(() => null);
        peer.waId = peerOf([pn]).waId;
      }
      // "Message yourself" notes are the consultant's own.
      if ((peer.waId && peer.waId === own.waId) || (peer.lid && peer.lid === own.lid)) return;
      const item = toIncoming(msg, peer);
      if (item) events.message(item);
    };
    // `append` is what came while we were offline and what the phone itself sent.
    sock.ev.on('messages.upsert', ({ messages }) => {
      for (const m of messages)
        incoming(m).catch((e: unknown) => {
          log.error('message not read', { error: String(e) });
        });
    });
    sock.ev.on('messages.update', (updates) => {
      for (const { key, update } of updates) {
        const status = tickOf(update.status);
        if (key.fromMe && key.id && status) events.tick(key.id, status);
      }
    });

    const jid = (to: { waId: string | null; lid: string | null }): string => {
      if (to.waId) return `${to.waId}@s.whatsapp.net`;
      if (to.lid) return `${to.lid}@lid`;
      throw new Error('This contact has no WhatsApp address.');
    };
    return {
      newMessageId: () => generateMessageIDV2(sock.user?.id),
      exists: async (waId) => Boolean((await sock.onWhatsApp(waId))?.[0]?.exists),
      send: async (to, content: AnyMessageContent, { id, quoted }) => {
        const chat = jid(to);
        const original: WAMessage | undefined = quoted
          ? {
              message: quoted.web
                ? (proto.WebMessageInfo.decode(Buffer.from(quoted.web, 'base64')).message ?? null)
                : { conversation: quoted.text },
              key: { id: quoted.id, fromMe: quoted.fromMe, remoteJid: chat },
            }
          : undefined;
        await sock.sendMessage(chat, content, {
          messageId: id,
          ...(original ? { quoted: original } : {}),
        });
      },
      download: async (web) => {
        const msg = proto.WebMessageInfo.decode(Buffer.from(web, 'base64'));
        return downloadMediaMessage(
          { key: msg.key ?? {}, message: msg.message ?? null },
          'buffer',
          {},
          { logger, reuploadRequest: sock.updateMediaMessage },
        );
      },
      logout: () => sock.logout(),
      close: () => {
        void sock.end(undefined);
      },
    };
  };
}
