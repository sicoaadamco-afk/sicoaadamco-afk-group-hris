import { Injectable } from '@nestjs/common';
import { createReadStream } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { env } from '../../config/env';

/**
 * Document storage. Files are written under STORAGE_DIR with random names
 * (never the uploaded file name) and are only served through the API, which
 * checks permissions first. Swap this class for an S3/Azure implementation
 * without touching callers.
 */
@Injectable()
export class StorageService {
  private root() {
    return path.resolve(env().storageDir);
  }

  async put(data: Buffer, ext: string): Promise<string> {
    const d = new Date();
    const key = `${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${randomUUID()}${ext}`;
    const full = path.join(this.root(), key);
    await mkdir(path.dirname(full), { recursive: true, mode: 0o750 });
    await writeFile(full, data, { mode: 0o640, flag: 'wx' });
    return key;
  }

  stream(key: string) {
    const full = path.resolve(this.root(), key);
    if (!full.startsWith(this.root() + path.sep)) throw new Error('Invalid storage key');
    return createReadStream(full);
  }
}

/** Allowed uploads, identified by content (magic bytes), not by the file name. */
export function sniffType(buf: Buffer): { mime: string; ext: string } | null {
  if (buf.subarray(0, 5).toString('latin1') === '%PDF-') return { mime: 'application/pdf', ext: '.pdf' };
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { mime: 'image/jpeg', ext: '.jpg' };
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { mime: 'image/png', ext: '.png' };
  if (buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04 && buf.includes(Buffer.from('word/'))) {
    return { mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', ext: '.docx' };
  }
  return null;
}
