import { Inject, Injectable } from '@nestjs/common';
import { decryptField, encryptField, type Keyring, parseKeyring } from '@flydesk/db';
import { ENV, type Env } from '../config/env.js';

@Injectable()
export class FieldCrypto {
  /** Also handed to @flydesk/store, which encrypts licence keys inside its own transactions. */
  readonly keyring: Keyring;

  constructor(@Inject(ENV) env: Env) {
    this.keyring = parseKeyring(env.FIELD_ENCRYPTION_KEYS, env.FIELD_ENCRYPTION_ACTIVE_KEY);
  }

  encrypt(plaintext: string, context: string): Uint8Array<ArrayBuffer> {
    return new Uint8Array(encryptField(this.keyring, plaintext, context));
  }

  decrypt(blob: Uint8Array, context: string): string {
    return decryptField(this.keyring, blob, context);
  }
}
