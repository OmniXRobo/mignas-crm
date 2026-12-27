import { decryptField, encryptField, type Keyring, type PrismaClient } from '@flydesk/db';
import {
  type AuthenticationCreds,
  type AuthenticationState,
  BufferJSON,
  initAuthCreds,
  proto,
  type SignalDataSet,
  type SignalDataTypeMap,
} from 'baileys';

const credsContext = (account: string): string => `whatsapp_qr.creds:${account}`;
const keyContext = (account: string, type: string, id: string): string =>
  `whatsapp_qr.key:${account}:${type}:${id}`;
/** One secret per message is kept for edits and reactions; older ones are never needed. */
const SECRET_DAYS = 90;
const CHUNK = 500;

/**
 * The linked device's identity in our database (ADR 0073). Whoever holds it can read the phone's
 * chats, so every value is encrypted with the field key and bound to its number and key id: a row
 * copied to another number does not decrypt.
 */
export class QrAuthStore {
  creds: AuthenticationCreds = initAuthCreds();
  private closed = false;
  private writes: Promise<void> = Promise.resolve();

  constructor(
    private readonly prisma: PrismaClient,
    private readonly keyring: Keyring,
    private readonly account: string,
  ) {}

  /** False when nothing is stored yet: the phone still has to scan a code. */
  async load(): Promise<boolean> {
    // Right after pairing WhatsApp asks for a new connection while the keys are still being saved.
    await this.writes.catch(() => undefined);
    const row = await this.prisma.whatsAppQrSession.findUnique({
      where: { channelAccountId: this.account },
      select: { credsEnc: true },
    });
    if (!row?.credsEnc) return false;
    this.creds = JSON.parse(
      decryptField(this.keyring, row.credsEnc, credsContext(this.account)),
      BufferJSON.reviver,
    ) as AuthenticationCreds;
    return true;
  }

  get state(): AuthenticationState {
    return {
      creds: this.creds,
      keys: {
        get: (type, ids) => this.get(type, ids),
        set: (data) => this.enqueue(() => this.set(data)),
        clear: () => this.enqueue(() => this.deleteKeys()),
        listIds: (type) => this.listIds(type),
      },
    };
  }

  /** Written one after another, always the newest state. Nothing is written after `close`. */
  saveCreds(): Promise<void> {
    return this.enqueue(async () => {
      await this.prisma.whatsAppQrSession.update({
        where: { channelAccountId: this.account },
        data: {
          credsEnc: new Uint8Array(
            encryptField(
              this.keyring,
              JSON.stringify(this.creds, BufferJSON.replacer),
              credsContext(this.account),
            ),
          ),
        },
      });
    });
  }

  /** Waits for pending writes, then refuses new ones, so a late write cannot revive a session. */
  async close(): Promise<void> {
    this.closed = true;
    await this.writes.catch(() => undefined);
  }

  async wipe(): Promise<void> {
    await this.close();
    await this.prisma.$transaction([
      this.prisma.whatsAppQrKey.deleteMany({ where: { channelAccountId: this.account } }),
      this.prisma.whatsAppQrSession.update({
        where: { channelAccountId: this.account },
        data: { credsEnc: null, qrEnc: null, qrExpiresAt: null },
      }),
    ]);
  }

  async prune(now = Date.now()): Promise<void> {
    await this.prisma.whatsAppQrKey.deleteMany({
      where: {
        channelAccountId: this.account,
        type: 'message-secret',
        updatedAt: { lt: new Date(now - SECRET_DAYS * 86_400_000) },
      },
    });
  }

  private enqueue(write: () => Promise<void>): Promise<void> {
    const run = this.writes.catch(() => undefined).then(() => (this.closed ? undefined : write()));
    this.writes = run;
    return run;
  }

  private async get<T extends keyof SignalDataTypeMap>(
    type: T,
    ids: string[],
  ): Promise<Record<string, SignalDataTypeMap[T]>> {
    const rows = await this.prisma.whatsAppQrKey.findMany({
      where: { channelAccountId: this.account, type, keyId: { in: ids } },
      select: { keyId: true, valueEnc: true },
    });
    const out: Record<string, SignalDataTypeMap[T]> = {};
    for (const r of rows) {
      const value: unknown = JSON.parse(
        decryptField(this.keyring, r.valueEnc, keyContext(this.account, type, r.keyId)),
        BufferJSON.reviver,
      );
      out[r.keyId] = (
        type === 'app-state-sync-key'
          ? proto.Message.AppStateSyncKeyData.fromObject(value as object)
          : value
      ) as SignalDataTypeMap[T];
    }
    return out;
  }

  private async set(data: SignalDataSet): Promise<void> {
    const gone: { type: string; ids: string[] }[] = [];
    const rows: {
      channelAccountId: string;
      type: string;
      keyId: string;
      valueEnc: Uint8Array<ArrayBuffer>;
    }[] = [];
    for (const [type, values] of Object.entries(data)) {
      const entries = Object.entries(values as Record<string, unknown>);
      gone.push({ type, ids: entries.map(([id]) => id) });
      for (const [id, value] of entries) {
        if (value === null || value === undefined) continue;
        rows.push({
          channelAccountId: this.account,
          type,
          keyId: id,
          valueEnc: new Uint8Array(
            encryptField(
              this.keyring,
              JSON.stringify(value, BufferJSON.replacer),
              keyContext(this.account, type, id),
            ),
          ),
        });
      }
    }
    await this.prisma.$transaction(
      async (tx) => {
        for (const g of gone)
          for (let i = 0; i < g.ids.length; i += CHUNK)
            await tx.whatsAppQrKey.deleteMany({
              where: {
                channelAccountId: this.account,
                type: g.type,
                keyId: { in: g.ids.slice(i, i + CHUNK) },
              },
            });
        for (let i = 0; i < rows.length; i += CHUNK)
          await tx.whatsAppQrKey.createMany({ data: rows.slice(i, i + CHUNK) });
      },
      { timeout: 30_000 },
    );
  }

  private async deleteKeys(): Promise<void> {
    await this.prisma.whatsAppQrKey.deleteMany({ where: { channelAccountId: this.account } });
  }

  private async *listIds(type: string): AsyncIterable<string> {
    const rows = await this.prisma.whatsAppQrKey.findMany({
      where: { channelAccountId: this.account, type },
      select: { keyId: true },
    });
    for (const r of rows) yield r.keyId;
  }
}
