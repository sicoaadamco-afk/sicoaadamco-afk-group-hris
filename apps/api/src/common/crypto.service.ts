import { Injectable } from '@nestjs/common';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { env } from '../config/env';

/**
 * Field-level encryption for government identifiers (AES-256-GCM).
 * Format: v1.<iv b64>.<tag b64>.<ciphertext b64>. The key version prefix
 * leaves room for key rotation.
 */
@Injectable()
export class CryptoService {
  encrypt(plain: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', env().dataEncryptionKey, iv);
    const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    return ['v1', iv.toString('base64'), cipher.getAuthTag().toString('base64'), ct.toString('base64')].join('.');
  }

  decrypt(token: string): string {
    const [v, iv, tag, ct] = token.split('.');
    if (v !== 'v1') throw new Error('Unknown encryption version');
    const d = createDecipheriv('aes-256-gcm', env().dataEncryptionKey, Buffer.from(iv, 'base64'));
    d.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([d.update(Buffer.from(ct, 'base64')), d.final()]).toString('utf8');
  }

  static sha256(data: string | Buffer): string {
    return createHash('sha256').update(data).digest('hex');
  }

  static last4(value: string): string {
    const digits = value.replace(/\D/g, '');
    return digits.slice(-4);
  }
}
