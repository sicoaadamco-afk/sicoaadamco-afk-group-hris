import { Inject, Injectable } from '@nestjs/common';
import { DB } from '../db/db.module';
import type { Db, Tx } from '../db/client';
import { auditLogs } from '../db/schema';
import type { AuthUser } from './types';

export interface AuditEntry {
  action: string;
  entity: string;
  entityId?: string | null;
  companyId?: string | null;
  before?: unknown;
  after?: unknown;
  approvalRef?: string | null;
  remarks?: string | null;
}

export interface AuditActor {
  user?: Pick<AuthUser, 'id' | 'email'> | null;
  email?: string | null;
  ipAddress?: string | null;
  userAgent?: string | null;
}

const REDACT = new Set(['passwordHash', 'password', 'refreshHash', 'sssEnc', 'philhealthEnc', 'pagibigEnc', 'tinEnc']);

/** Removes secrets so audit rows never hold passwords or decryptable IDs. */
function redact(value: unknown): unknown {
  if (value == null || typeof value !== 'object') return value;
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(redact);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = REDACT.has(k) ? '[redacted]' : redact(v);
  return out;
}

@Injectable()
export class AuditService {
  constructor(@Inject(DB) private readonly db: Db) {}

  /** Writes inside the caller's transaction when one is given, so the trail commits with the change. */
  async log(actor: AuditActor, entry: AuditEntry, tx: Tx = this.db) {
    await tx.insert(auditLogs).values({
      userId: actor.user?.id ?? null,
      userEmail: actor.user?.email ?? actor.email ?? null,
      action: entry.action,
      entity: entry.entity,
      entityId: entry.entityId ?? null,
      companyId: entry.companyId ?? null,
      before: (redact(entry.before) as object) ?? null,
      after: (redact(entry.after) as object) ?? null,
      approvalRef: entry.approvalRef ?? null,
      remarks: entry.remarks ?? null,
      ipAddress: actor.ipAddress ?? null,
      userAgent: actor.userAgent ?? null,
    });
  }
}

/** Shallow diff: returns only the keys whose values changed. */
export function diff(before: Record<string, unknown>, after: Record<string, unknown>) {
  const b: Record<string, unknown> = {};
  const a: Record<string, unknown> = {};
  for (const k of Object.keys(after)) {
    const x = before[k] instanceof Date ? (before[k] as Date).toISOString() : before[k];
    const y = after[k] instanceof Date ? (after[k] as Date).toISOString() : after[k];
    if (JSON.stringify(x ?? null) !== JSON.stringify(y ?? null)) {
      b[k] = before[k] ?? null;
      a[k] = after[k] ?? null;
    }
  }
  return { before: b, after: a, changed: Object.keys(a) };
}
