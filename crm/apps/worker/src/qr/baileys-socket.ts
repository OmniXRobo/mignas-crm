import {
  type AnyMessageContent,
  type Contact,
  DisconnectReason,
  downloadMediaMessage,
  fetchLatestWaWebVersion,
  generateMessageIDV2,
  makeWASocket,
  proto,
  type WAMessage,
  type WAVersion,
} from 'baileys';
import type { QrPast, QrPeer } from '@flydesk/inbox';
import { QR_HISTORY_DAYS } from '@flydesk/shared';
import type { Log } from '../log.js';
import type { QrAuthStore } from './auth-store.js';
import { isPersonalChat, peerOf, tickOf, toIncoming, toPast } from './convert.js';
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

  return async (store: QrAuthStore, events: SocketEvents, { history }): Promise<LinkedSocket> => {
    const sock = makeWASocket({
      ...(await version()),
      auth: store.state,
      logger,
      // What the phone shows under Linked devices.
      browser: ['CRM', 'Chrome', '1.0.0'],
      // The phone keeps ringing and nobody sees the consultant as online because of the CRM.
      markOnlineOnConnect: false,
      // The phone hands over older chats once, right after the scan, and only when asked here.
      syncFullHistory: history,
      shouldSyncHistoryMessage: () => history,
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
    const reveal = async (peer: QrPeer): Promise<QrPeer> => {
      if (!peer.lid || peer.waId) return peer;
      const pn = await sock.signalRepository.lidMapping
        .getPNForLID(`${peer.lid}@lid`)
        .catch(() => null);
      return { ...peer, waId: peerOf([pn]).waId };
    };
    /** "Message yourself" notes are the consultant's own. */
    const isSelf = (peer: QrPeer): boolean => {
      const own = peerOf([sock.user?.id, sock.user?.lid]);
      return Boolean((peer.waId && peer.waId === own.waId) || (peer.lid && peer.lid === own.lid));
    };
    const incoming = async (msg: WAMessage): Promise<void> => {
      const peer = await reveal(
        peerOf([msg.key.remoteJid, msg.key.remoteJidAlt], msg.key.fromMe ? null : msg.pushName),
      );
      if (isSelf(peer)) return;
      const item = toIncoming(msg, peer);
      if (item) events.message(item);
    };
    const past = async (messages: WAMessage[], contacts: Contact[]): Promise<void> => {
      const since = Date.now() - QR_HISTORY_DAYS * 86_400_000;
      const people = new Map<string, QrPeer>();
      const names = new Map<string, string>();
      for (const c of contacts) {
        if (!isPersonalChat(c.id)) continue;
        const peer = await reveal(
          peerOf([c.id, c.phoneNumber, c.lid], c.name ?? c.verifiedName ?? c.notify),
        );
        people.set(c.id, peer);
        // WhatsApp puts the number itself where a name is missing.
        if (peer.waId && peer.name && /\p{L}/u.test(peer.name)) names.set(peer.waId, peer.name);
      }
      const items: QrPast[] = [];
      for (const msg of messages) {
        const chat = msg.key.remoteJid;
        if (!chat || !isPersonalChat(chat)) continue;
        let peer = people.get(chat);
        if (!peer) {
          peer = await reveal(peerOf([chat, msg.key.remoteJidAlt]));
          people.set(chat, peer);
        }
        if (isSelf(peer)) continue;
        const name = peer.waId ? names.get(peer.waId) : undefined;
        const item = toPast(msg, { ...peer, name }, since);
        if (item) items.push(item);
      }
      events.history(
        items,
        [...names].map(([waId, name]) => ({ waId, name })),
      );
    };
    sock.ev.on('messaging-history.set', ({ messages, contacts }) => {
      if (!history) return;
      past(messages, contacts).catch((e: unknown) => {
        log.error('older chats not read', { error: String(e) });
      });
    });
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
