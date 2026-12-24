import { readFile } from 'node:fs/promises';
import { verifyFindingArithmetic } from '../src/intelligence/research.js';

try {
  if (process.argv.length !== 3) throw new Error('Usage: pnpm verify:research path/to/finding.json');
  const value = JSON.parse(await readFile(process.argv[2]!, 'utf8')) as unknown;
  console.log(JSON.stringify(verifyFindingArithmetic(value), null, 2));
} catch {
  console.error('Verification failed. Provide one valid finding JSON export; probability arithmetic and snapshot identities must agree.');
  process.exitCode = 1;
}
