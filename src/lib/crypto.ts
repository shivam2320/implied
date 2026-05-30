import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/** SHA-256 hex digest — used to store/compare API keys without plaintext. */
export function sha256(input: string): string {
  return createHash('sha256').update(input).digest('hex');
}

/** Generate a new opaque API key (shown once to the operator). */
export function generateApiKey(): string {
  return `imp_${randomBytes(24).toString('hex')}`;
}

/** Constant-time string comparison to avoid timing leaks on key checks. */
export function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ba.length !== bb.length) return false;
  return timingSafeEqual(ba, bb);
}
