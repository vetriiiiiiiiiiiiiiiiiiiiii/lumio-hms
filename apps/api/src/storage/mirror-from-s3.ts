import { NestFactory } from '@nestjs/core';
import { AppModule } from '../app.module';
import { StorageService } from '../diagnostics/storage.service';

/** Nightly, before the backup: copies the S3 bucket into STORAGE_LOCAL_DIR so the archive includes it. */
async function main() {
  process.env.WORKERS_ENABLED = 'false';
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
  try {
    const r = await app.get(StorageService).mirrorS3ToLocal((m) => console.error(`  ${m}`));
    process.stdout.write(`S3 mirror: downloaded ${r.downloaded}, already here ${r.kept}, removed ${r.removed}, problems ${r.failed}\n`);
    if (r.failed) process.exitCode = 1;
  } finally {
    await app.close();
  }
}

main().catch((e: unknown) => {
  console.error(e);
  process.exit(1);
});
