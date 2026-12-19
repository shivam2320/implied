import { z } from 'zod';
import { createHash } from 'node:crypto';
import { AppError } from '../lib/errors.js';
import { timestamp } from './validation.js';

const cursorSchema = z.object({ v: z.literal(1), scope: z.string().length(64), at: timestamp, id: z.string().min(1).max(128) }).strict();
export function cursorScope(query: { source: string; expires_at: string; model_version: string; as_of: string; from?: string }) {
  return createHash('sha256').update(JSON.stringify([query.source, new Date(query.expires_at).toISOString(), query.model_version,
    new Date(query.as_of).toISOString(), query.from ? new Date(query.from).toISOString() : null])).digest('hex');
}
export function encodeCursor(scope: string, at: string, id: string): string {
  return Buffer.from(JSON.stringify({ v: 1, scope, at, id })).toString('base64url');
}
export function decodeCursor(cursor: string, scope: string) {
  try {
    if (cursor.length > 2048 || !/^[A-Za-z0-9_-]+$/.test(cursor)) throw new Error('encoding');
    const decoded = cursorSchema.parse(JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')));
    if (decoded.scope !== scope) throw new Error('scope');
    return decoded;
  } catch { throw new AppError(400, 'INVALID_CURSOR', 'Cursor must come from the same source, expiry, model and time filters.'); }
}
