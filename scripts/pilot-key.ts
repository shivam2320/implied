import { randomBytes, createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { prisma } from '../src/lib/prisma.js';

// No plaintext key is printed or put in shell arguments. Share the file through
// an approved secure channel, then remove the local copy when no longer needed.
async function main() {
  const [action, labelOrId, duration = '30'] = process.argv.slice(2);
  if (action === 'revoke' && labelOrId) {
    await prisma.apiKey.update({ where: { id: labelOrId }, data: { active: false, revokedAt: new Date() } });
    console.log('Pilot key revoked.'); return;
  }
  const days = Number(duration);
  if (action !== 'create' || !labelOrId || labelOrId.length > 120 || !Number.isInteger(days) || days < 1 || days > 90)
    throw new Error('Usage: pnpm exec tsx scripts/pilot-key.ts create <label> [days:1–90] | revoke <key-id>');
  const directory = join(homedir(), '.config', 'implied', 'pilot-keys');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const key = randomBytes(32).toString('base64url');
  const row = await prisma.apiKey.create({ data: { label: labelOrId, keyHash: createHash('sha256').update(key).digest('hex'),
    tier: 'PRO', rateLimitPerMin: 120, expiresAt: new Date(Date.now() + days * 86_400_000) } });
  const path = join(directory, `${row.id}.key`);
  try { await writeFile(path, key, { mode: 0o600, flag: 'wx' }); }
  catch (error) { await prisma.apiKey.update({ where: { id: row.id }, data: { active: false, revokedAt: new Date() } }); throw error; }
  console.log(JSON.stringify({ id: row.id, expires_at: row.expiresAt, key_file: path }));
}
main().catch((error) => { console.error(error instanceof Error ? error.message : 'Pilot key operation failed'); process.exitCode = 1; }).finally(() => prisma.$disconnect());
