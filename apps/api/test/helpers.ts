import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/bootstrap';

export const PASSWORD = 'Sample#Pass2026';

export async function createApp(): Promise<INestApplication> {
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = configureApp(mod.createNestApplication());
  await app.init();
  return app;
}

/** Signs in and returns a bearer token. */
export async function login(app: INestApplication, email: string, password = PASSWORD): Promise<string> {
  const res = await request(app.getHttpServer()).post('/api/auth/login').send({ email, password });
  if (res.status !== 200) throw new Error(`login ${email} failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body.accessToken;
}

export function api(app: INestApplication, token?: string) {
  const s = request(app.getHttpServer());
  const auth = (r: request.Test) => (token ? r.set('Authorization', `Bearer ${token}`) : r);
  return {
    get: (u: string) => auth(s.get(`/api${u}`)),
    post: (u: string) => auth(s.post(`/api${u}`)),
    patch: (u: string) => auth(s.patch(`/api${u}`)),
    put: (u: string) => auth(s.put(`/api${u}`)),
  };
}
