import { prisma } from '../src/lib/prisma.js';
import { pruneHistory } from '../src/lib/retention.js';

try {
  console.log(JSON.stringify(await pruneHistory(new Date(), process.argv.includes('--apply'))));
} finally {
  await prisma.$disconnect();
}
