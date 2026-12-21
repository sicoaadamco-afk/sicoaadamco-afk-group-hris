# Deployment guide

> The Docker files below have not been build-tested in CI yet. The API and web builds, the migrations, the seed script and the end-to-end tests were verified on Node 22 with PostgreSQL 16. Run a test build on your server before relying on the images.

## Option A: Docker Compose (single server)
```bash
cp .env.example .env      # fill POSTGRES_PASSWORD, JWT_SECRET, DATA_ENCRYPTION_KEY
docker compose up -d --build
```
- The API applies pending migrations on start.
- The web app listens on port 3000 and forwards `/api` to the API container.
- Put a reverse proxy (Nginx, Caddy, IIS) with HTTPS in front, then set `COOKIE_SECURE=true` and `PUBLIC_URL=https://hris.yourdomain`.

Sample data for a UAT environment only:
```bash
docker compose exec -e SEED_ALLOW_PRODUCTION=true api node dist/db/seed.js
```

## Option B: Node directly
```bash
npm ci
npm run build
cd apps/api && node dist/db/migrate.js && node dist/main.js        # API on :4000
cd apps/web && API_URL=http://localhost:4000 node .next/standalone/apps/web/server.js   # web on :3000
```
Copy `apps/web/.next/static` into `.next/standalone/apps/web/.next/static` when you use the standalone server. Run both processes under a process manager such as systemd, PM2 or NSSM.

## Production checklist
- [ ] HTTPS only, with `COOKIE_SECURE=true`
- [ ] A fresh `JWT_SECRET` (48+ random bytes) and `DATA_ENCRYPTION_KEY` (exactly 32 bytes, base64) for each environment
- [ ] **Back up `DATA_ENCRYPTION_KEY` separately from database backups.** Without it, the encrypted government numbers cannot be read. With it and a backup, they can, so store the two apart.
- [ ] The database user owns the `hris` database but is not a superuser. The `pg_trgm` extension is trusted on PostgreSQL 13+ and installs under the database owner.
- [ ] Nightly `pg_dump` with off-server copies, and a restore test at least once a quarter
- [ ] Back up the `STORAGE_DIR` volume (201 documents) together with the database
- [ ] Do not load sample data. Create real users from the Super Administrator account, then deactivate or remove the sample accounts if you seeded a UAT copy.
- [ ] Restrict the server firewall to the reverse proxy. The API port (4000) does not need to be public.
- [ ] Review the roles and scopes in **Users and roles** with HR and Internal Audit before go-live

## Configuration reference
See `apps/api/.env.example` for every API setting and its default:
- session timeouts
- lockout thresholds
- rate limits
- upload size
- CORS origin

## Upgrades
Pull the new version and rebuild. The API applies new migrations on start.

Migrations are forward-only SQL files in `apps/api/drizzle/`. Review them before deploying, and back up the database first.
