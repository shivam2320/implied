import { z } from 'zod';

/** Reusable Zod fragments for API request/response contracts (and OpenAPI). */

export const PaginationQuery = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

export const AssetParam = z.object({
  asset: z
    .string()
    .min(1)
    .max(12)
    .transform((s) => s.toUpperCase()),
});
