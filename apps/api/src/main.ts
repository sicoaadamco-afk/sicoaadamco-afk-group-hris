import 'dotenv/config';
import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { env } from './config/env';
import { AppModule } from './app.module';
import { configureApp } from './bootstrap';

async function main() {
  const app = configureApp(await NestFactory.create(AppModule, { logger: ['error', 'warn', 'log'] }));
  await app.listen(env().port);
  Logger.log(`Group HRIS API listening on :${env().port}`, 'Bootstrap');
}

main();
