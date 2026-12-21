import { execSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { Client } from 'pg';
import './env';

export default async function globalSetup() {
  const name = process.env.TEST_DB_NAME!;
  const c = new Client({ connectionString: process.env.TEST_PG_ADMIN_URL });
  await c.connect();
  await c.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  await c.query(`CREATE DATABASE ${name}`);
  await c.end();
  rmSync('./storage-test', { recursive: true, force: true });
  const opts = { env: process.env, stdio: 'inherit' as const };
  execSync('npx ts-node --transpile-only src/db/migrate.ts', opts);
  execSync('npx ts-node --transpile-only src/db/seed.ts', opts);
}
