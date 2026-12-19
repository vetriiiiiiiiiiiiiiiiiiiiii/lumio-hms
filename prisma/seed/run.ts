import { PrismaClient } from '@prisma/client';
import { seedReferenceData } from './reference';
import { seedDemoData } from './demo';

async function main() {
  const prisma = new PrismaClient();
  try {
    await seedReferenceData(prisma);
    console.log('Reference data (permissions, roles) synchronized.');
    if (process.argv.includes('--demo')) await seedDemoData(prisma);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
