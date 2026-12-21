/** Validated environment configuration. Fails fast on missing or weak secrets. */
function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing required environment variable ${name}`);
  return v;
}

function key32(name: string): Buffer {
  const raw = required(name);
  const buf = Buffer.from(raw, 'base64');
  if (buf.length !== 32) throw new Error(`${name} must be 32 bytes, base64-encoded (openssl rand -base64 32)`);
  return buf;
}

export interface AppEnv {
  nodeEnv: string;
  port: number;
  databaseUrl: string;
  jwtSecret: string;
  accessTokenMinutes: number;
  sessionIdleMinutes: number;
  sessionAbsoluteHours: number;
  dataEncryptionKey: Buffer;
  storageDir: string;
  maxUploadMb: number;
  corsOrigin: string;
  cookieSecure: boolean;
  loginMaxAttempts: number;
  loginLockMinutes: number;
}

let cached: AppEnv | null = null;

export function env(): AppEnv {
  if (cached) return cached;
  const jwtSecret = required('JWT_SECRET');
  if (jwtSecret.length < 32) throw new Error('JWT_SECRET must be at least 32 characters');
  cached = {
    nodeEnv: process.env.NODE_ENV ?? 'development',
    port: Number(process.env.PORT ?? 4000),
    databaseUrl: required('DATABASE_URL'),
    jwtSecret,
    accessTokenMinutes: Number(process.env.ACCESS_TOKEN_MINUTES ?? 15),
    sessionIdleMinutes: Number(process.env.SESSION_IDLE_MINUTES ?? 30),
    sessionAbsoluteHours: Number(process.env.SESSION_ABSOLUTE_HOURS ?? 12),
    dataEncryptionKey: key32('DATA_ENCRYPTION_KEY'),
    storageDir: process.env.STORAGE_DIR ?? './storage',
    maxUploadMb: Number(process.env.MAX_UPLOAD_MB ?? 10),
    corsOrigin: process.env.CORS_ORIGIN ?? 'http://localhost:3000',
    cookieSecure: (process.env.COOKIE_SECURE ?? (process.env.NODE_ENV === 'production' ? 'true' : 'false')) === 'true',
    loginMaxAttempts: Number(process.env.LOGIN_MAX_ATTEMPTS ?? 5),
    loginLockMinutes: Number(process.env.LOGIN_LOCK_MINUTES ?? 15),
  };
  return cached;
}
