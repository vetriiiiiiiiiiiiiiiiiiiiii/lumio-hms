import { NestFactory } from '@nestjs/core';
import { AppModule } from '../app.module';
import { StorageService } from '../diagnostics/storage.service';

/** One-off: copies files from the server's disk to S3 after switching STORAGE_DRIVER=s3. Safe to repeat. */
async function main() {
  process.env.WORKERS_ENABLED = 'false';
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
  try {
    const r = await app.get(StorageService).copyLocalToS3((m) => console.error(`  could not copy ${m}`));
    process.stdout.write(`Copied ${r.copied}, already there ${r.skipped}, failed ${r.failed}\n`);
    if (r.failed) process.exitCode = 1;
  } finally {
    await app.close();
  }
}

main().catch((e: unknown) => {
  console.error(e);
  process.exit(1);
});
