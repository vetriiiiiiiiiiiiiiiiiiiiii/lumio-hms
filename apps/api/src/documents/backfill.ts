import { NestFactory } from '@nestjs/core';
import { AppModule } from '../app.module';
import { DocumentsService } from './documents.service';

/**
 * One-off: saves PDF copies of records finalized before saved documents existed.
 * Run by the deploy after migrations (`node dist/documents/backfill.js`); safe to repeat.
 */
async function main() {
  process.env.WORKERS_ENABLED = 'false';
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
  try {
    const result = await app.get(DocumentsService).backfill((m) => console.error(`  could not save: ${m}`));
    process.stdout.write(`Saved documents backfill: ${JSON.stringify(result)}\n`);
  } finally {
    await app.close();
  }
}

main().catch((e: unknown) => {
  console.error(e);
  process.exit(1);
});
