import type { ChangedFile } from '../github/diff.js';
import {
  SPECIALIST_IDS,
  type FinalReview,
  type Severity,
  type TriagePlan,
  type Verification,
} from './schemas.js';
import type { CandidateFinding, ReviewedFinding } from './types.js';

export const SEVERITY_RANK: Record<Severity, number> = { critical: 0, high: 1, medium: 2, low: 3 };

/**
 * Applies the verifier's rulings. Rejected and duplicate findings move to
 * `filtered`; duplicates are folded into the finding they repeat. With no
 * rulings at all (verifier skipped or failed) everything is kept as unverified.
 */
export function applyVerdicts(
  candidates: CandidateFinding[],
  verdicts: Verification['verdicts'] | null,
): { kept: ReviewedFinding[]; filtered: ReviewedFinding[] } {
  const reviewed: ReviewedFinding[] = candidates.map((c) => ({
    ...c,
    originalSeverity: c.severity,
    verdict: 'unverified',
    verifierNote: null,
    duplicateOf: null,
    mergedIds: [],
    alsoRaisedBy: [],
  }));
  if (!verdicts) return { kept: reviewed, filtered: [] };

  const byId = new Map(reviewed.map((f) => [f.id, f]));
  const rulings = new Map(verdicts.map((v) => [v.findingId, v]));

  for (const finding of reviewed) {
    const ruling = rulings.get(finding.id);
    if (!ruling) {
      finding.verifierNote = 'The verifier did not rule on this finding.';
      continue;
    }
    finding.verifierNote = ruling.reason;
    finding.severity = ruling.severity;
    if (ruling.verdict === 'rejected') {
      finding.verdict = 'rejected';
    } else if (
      ruling.verdict === 'duplicate' &&
      ruling.duplicateOf &&
      ruling.duplicateOf !== finding.id &&
      byId.has(ruling.duplicateOf)
    ) {
      finding.verdict = 'duplicate';
      finding.duplicateOf = ruling.duplicateOf;
    } else {
      finding.verdict = 'confirmed';
    }
  }

  for (const finding of reviewed) {
    if (finding.verdict !== 'duplicate') continue;
    // Follow chains (A dup of B dup of C) to the finding that is actually kept.
    const seen = new Set([finding.id]);
    let target = byId.get(finding.duplicateOf!);
    while (target?.verdict === 'duplicate' && target.duplicateOf && !seen.has(target.id)) {
      seen.add(target.id);
      target = byId.get(target.duplicateOf);
    }
    if (!target || target.verdict === 'rejected' || target.verdict === 'duplicate') {
      // Nothing valid to merge into, so keep it on its own.
      finding.verdict = 'confirmed';
      finding.duplicateOf = null;
      continue;
    }
    finding.duplicateOf = target.id;
    target.mergedIds.push(finding.id);
    if (finding.raisedBy !== target.raisedBy && !target.alsoRaisedBy.includes(finding.raisedBy)) {
      target.alsoRaisedBy.push(finding.raisedBy);
    }
  }

  return {
    kept: reviewed.filter((f) => f.verdict === 'confirmed' || f.verdict === 'unverified'),
    filtered: reviewed.filter((f) => f.verdict === 'rejected' || f.verdict === 'duplicate'),
  };
}

/** Lead reviewer's priority order first, then severity, then ID. */
export function orderFindings(
  findings: ReviewedFinding[],
  priorities: string[],
): ReviewedFinding[] {
  const position = new Map(priorities.map((id, index) => [id, index]));
  return [...findings].sort(
    (a, b) =>
      (position.get(a.id) ?? Infinity) - (position.get(b.id) ?? Infinity) ||
      SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] ||
      a.id.localeCompare(b.id, undefined, { numeric: true }),
  );
}

export function expectedVerdict(findings: Array<{ severity: Severity }>): FinalReview['verdict'] {
  if (findings.some((f) => f.severity === 'critical' || f.severity === 'high'))
    return 'request_changes';
  return findings.length > 0 ? 'comment' : 'approve';
}

/** Used when triage fails: send everyone in. */
export function fallbackPlan(files: ChangedFile[]): TriagePlan {
  return {
    summary: `Changes ${files.length} file(s). Triage was unavailable, so every specialist was dispatched.`,
    risk: 'medium',
    riskFactors: [],
    assignments: SPECIALIST_IDS.map((specialist) => ({
      specialist,
      focus: 'Review every changed file.',
    })),
  };
}

/** Used when the lead reviewer fails: a plain summary built from the findings. */
export function fallbackReview(findings: ReviewedFinding[]): FinalReview {
  const ordered = orderFindings(findings, []);
  const verdict = expectedVerdict(findings);
  return {
    verdict,
    headline:
      findings.length === 0
        ? 'No problems found.'
        : `${findings.length} problem(s) to look at before merging.`,
    summary:
      'The lead reviewer was unavailable, so this summary lists the verified findings by severity.',
    strengths: [],
    priorities: ordered.map((f) => f.id),
    checklist: ordered.slice(0, 6).map((f) => `Fix ${f.id}: ${f.title}`),
  };
}
