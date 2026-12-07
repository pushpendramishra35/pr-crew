import { z } from 'zod';

export const createReviewSchema = z.discriminatedUnion('source', [
  z.object({ source: z.literal('sample') }),
  z.object({
    source: z.literal('github'),
    prUrl: z.string().trim().min(1).max(500),
  }),
  z.object({
    source: z.literal('diff'),
    diff: z.string().min(1).max(1_000_000),
    title: z.string().trim().max(200).optional(),
  }),
]);

export type CreateReviewInput = z.infer<typeof createReviewSchema>;
