import { INestApplication, ValidationPipe } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { env } from './config/env';
import { CSRF_HEADER } from './common/guards/auth.guard';

/** Shared HTTP setup for the server and the end-to-end tests. */
export function configureApp(app: INestApplication) {
  const e = env();
  (app as NestExpressApplication).set('trust proxy', 1);
  (app as NestExpressApplication).disable('x-powered-by');
  app.use(helmet());
  app.use(cookieParser());
  app.setGlobalPrefix('api');
  app.enableCors({ origin: e.corsOrigin.split(','), credentials: true, allowedHeaders: ['Content-Type', 'Authorization', CSRF_HEADER] });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  app.enableShutdownHooks();
  return app;
}
