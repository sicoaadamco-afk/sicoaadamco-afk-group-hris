import { Inject, Injectable } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { DB } from '../db/db.module';
import type { Db } from '../db/client';
import { lookupValues } from '../db/schema';

export interface LookupRule {
  code: string;
  label: string;
  meta: Record<string, unknown>;
}

/**
 * Business rules read from configurable lookups instead of hard-coded values:
 * - EMPLOYMENT_STATUS meta.countsAsActive  → counted in headcount
 * - EMPLOYMENT_STATUS meta.separated       → separated / archived population
 * - EMPLOYMENT_CLASSIFICATION meta.probationMonths     → probation review date
 * - EMPLOYMENT_CLASSIFICATION meta.requiresContractEnd → contract end date required
 * Cached briefly; settings changes take effect within a minute.
 */
@Injectable()
export class RulesService {
  private cache: { at: number; data: Map<string, LookupRule[]> } | null = null;

  constructor(@Inject(DB) private readonly db: Db) {}

  private async load() {
    if (this.cache && Date.now() - this.cache.at < 60_000) return this.cache.data;
    const rows = await this.db.select().from(lookupValues).where(eq(lookupValues.isActive, true));
    const data = new Map<string, LookupRule[]>();
    for (const r of rows) {
      const list = data.get(r.category) ?? [];
      list.push({ code: r.code, label: r.label, meta: (r.meta ?? {}) as Record<string, unknown> });
      data.set(r.category, list);
    }
    this.cache = { at: Date.now(), data };
    return data;
  }

  invalidate() {
    this.cache = null;
  }

  async list(category: string) {
    return (await this.load()).get(category) ?? [];
  }

  async activeStatuses(): Promise<string[]> {
    const s = (await this.list('EMPLOYMENT_STATUS')).filter((x) => x.meta.countsAsActive).map((x) => x.code);
    return s.length ? s : ['__none__'];
  }

  async separatedStatuses(): Promise<string[]> {
    const s = (await this.list('EMPLOYMENT_STATUS')).filter((x) => x.meta.separated).map((x) => x.code);
    return s.length ? s : ['__none__'];
  }

  async classification(code: string) {
    return (await this.list('EMPLOYMENT_CLASSIFICATION')).find((x) => x.code === code);
  }

  async isValid(category: string, code: string) {
    return (await this.list(category)).some((x) => x.code === code);
  }

  /** Probationary classifications and their review period in months. */
  async probationRules(): Promise<{ code: string; months: number }[]> {
    return (await this.list('EMPLOYMENT_CLASSIFICATION'))
      .filter((x) => typeof x.meta.probationMonths === 'number')
      .map((x) => ({ code: x.code, months: x.meta.probationMonths as number }));
  }

  async contractClassifications(): Promise<string[]> {
    const s = (await this.list('EMPLOYMENT_CLASSIFICATION')).filter((x) => x.meta.requiresContractEnd).map((x) => x.code);
    return s.length ? s : ['__none__'];
  }
}


