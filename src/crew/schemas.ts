import { z } from 'zod';

export const SPECIALIST_IDS = [
  'security',
  'correctness',
  'performance',
  'maintainability',
] as const;
export type SpecialistId = (typeof SPECIALIST_IDS)[number];

export const severitySchema = z.enum(['critical', 'high', 'medium', 'low']);
export type Severity = z.infer<typeof severitySchema>;

export const triagePlanSchema = z.object({
  summary: z
    .string()
    .describe('Two or three sentences on what the PR changes. Describe, do not judge.'),
  risk: z.enum(['low', 'medium', 'high']),
  riskFactors: z.array(z.string()).describe('Short phrases naming what makes this PR risky.'),
  assignments: z
    .array(
      z.object({
        specialist: z.enum(SPECIALIST_IDS),
        focus: z
          .string()
          .describe('What this specialist should check first: files, functions, risks.'),
      }),
    )
    .describe(
      'One entry per specialist you want to dispatch. Leave out the ones with nothing to review.',
    ),
});
export type TriagePlan = z.infer<typeof triagePlanSchema>;

export const findingSchema = z.object({
  file: z.string().describe('Path of the file, as shown in the diff.'),
  line: z
    .number()
    .int()
    .nullable()
    .describe('Line in the new version of the file, or null if the problem is something missing.'),
  severity: severitySchema,
  title: z.string().describe('One line, under 80 characters.'),
  rationale: z.string().describe('Why this is a problem, with the evidence from the code.'),
  suggestion: z.string().describe('A concrete fix.'),
  confidence: z.enum(['high', 'medium', 'low']),
});
export type FindingDraft = z.infer<typeof findingSchema>;

export const specialistReportSchema = z.object({
  summary: z.string().describe('One or two sentences on what you checked and what you found.'),
  findings: z.array(findingSchema),
});
export type SpecialistReport = z.infer<typeof specialistReportSchema>;

export const verificationSchema = z.object({
  verdicts: z.array(
    z.object({
      findingId: z.string(),
      verdict: z.enum(['confirmed', 'rejected', 'duplicate']),
      duplicateOf: z
        .string()
        .nullable()
        .describe('For duplicates: the ID of the finding that covers the same root cause.'),
      severity: severitySchema.describe('Your calibrated severity. May differ from the original.'),
      reason: z.string().describe('One or two sentences, citing the code.'),
    }),
  ),
});
export type Verification = z.infer<typeof verificationSchema>;

export const finalReviewSchema = z.object({
  verdict: z.enum(['approve', 'comment', 'request_changes']),
  headline: z.string().describe('One sentence a busy author can act on.'),
  summary: z.string().describe('Two to four sentences in plain language.'),
  strengths: z.array(z.string()).describe('Up to three things the PR does well. Empty if none.'),
  priorities: z.array(z.string()).describe('Every confirmed finding ID, most urgent first.'),
  checklist: z.array(z.string()).describe('Up to six concrete things to do before merging.'),
});
export type FinalReview = z.infer<typeof finalReviewSchema>;
