import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { runApiAcceptance, type AcceptanceSettings } from './lib/api-acceptance.js';

async function main() {
  const url = process.env.IMPLIED_ACCEPTANCE_URL;
  const apiKey = process.env.IMPLIED_ACCEPTANCE_KEY;
  if (process.argv.length !== 2 || !url || !apiKey) {
    throw new Error('Set IMPLIED_ACCEPTANCE_URL and IMPLIED_ACCEPTANCE_KEY; this command takes no arguments.');
  }
  const report = await runApiAcceptance({
    url, apiKey, source: (process.env.IMPLIED_ACCEPTANCE_SOURCE ?? 'deribit') as AcceptanceSettings['source'],
    expiresAt: process.env.IMPLIED_ACCEPTANCE_EXPIRY,
  });
  const path = resolve('artifacts/api-acceptance', randomUUID(), 'report.json');
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(report, null, 2) + '\n');
  console.log(`API acceptance ${report.status}. Report: ${path}`);
  if (report.status !== 'passed') {
    console.error(`Failed check: ${report.checks.find((check) => check.status === 'failed')?.name ?? 'unknown'}`);
    process.exitCode = 1;
  }
}

main().catch(() => {
  console.error('API acceptance could not run. Check environment settings and local report directory permissions.');
  process.exitCode = 1;
});
