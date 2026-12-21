import { Global, Inject, Module, OnApplicationShutdown } from '@nestjs/common';
import { Pool } from 'pg';
import { env } from '../config/env';
import { createDb, Db } from './client';

export const DB = Symbol('DB');
export const PG_POOL = Symbol('PG_POOL');

const created = () => createDb(env().databaseUrl);
let instance: ReturnType<typeof created> | null = null;
const get = () => (instance ??= created());

@Global()
@Module({
  providers: [
    { provide: DB, useFactory: (): Db => get().db },
    { provide: PG_POOL, useFactory: (): Pool => get().pool },
  ],
  exports: [DB, PG_POOL],
})
export class DbModule implements OnApplicationShutdown {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}
  async onApplicationShutdown() {
    await this.pool.end();
    instance = null;
  }
}
