import 'reflect-metadata';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { configureApp, createLogger } from './bootstrap';
import { loadConfig } from './common/config/env';

async function main() {
  // Local development convenience: load the repo-root .env when present (production injects env).
  const envFile = resolve(__dirname, '../../../.env');
  if (process.env.NODE_ENV !== 'production' && existsSync(envFile)) process.loadEnvFile(envFile);

  const config = loadConfig();
  const app = await NestFactory.create(AppModule, { logger: createLogger(config), bufferLogs: true, rawBody: true });
  configureApp(app, config);
  await app.listen(config.PORT, '0.0.0.0');
  new Logger('Bootstrap').log(`Lumio HMS API listening on :${config.PORT} (${config.NODE_ENV}); docs at /api/docs when enabled`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
