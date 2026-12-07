import { applyVerdicts, expectedVerdict, fallbackReview, orderFindings } from './findings.js';
import type { Severity } from './schemas.js';
import type { CandidateFinding } from './types.js';

function candidate(id: string, severity: Severity = 'medium'): CandidateFinding {
  const raisedBy = id.startsWith('SEC')
    ? 'security'
    : id.startsWith('BUG')
      ? 'correctness'
      : 'performance';
  return {
    id,
    raisedBy,
    file: 'src/a.ts',
    line: 1,
    severity,
    title: `Finding ${id}`,
    rationale: 'because',
    suggestion: 'fix it',
    confidence: 'high',
  };
}

function ruling(
  findingId: string,
  verdict: 'confirmed' | 'rejected' | 'duplicate',
  extra: { duplicateOf?: string; severity?: Severity } = {},
) {
  return {
    findingId,
    verdict,
    duplicateOf: extra.duplicateOf ?? null,
    severity: extra.severity ?? 'medium',
    reason: `${findingId} is ${verdict}`,
  };
}

describe('applyVerdicts', () => {
  it('keeps everything as unverified when there are no rulings', () => {
    const { kept, filtered } = applyVerdicts([candidate('SEC-1'), candidate('BUG-1')], null);
    expect(kept.map((f) => f.verdict)).toEqual(['unverified', 'unverified']);
    expect(filtered).toEqual([]);
  });

  it('drops rejected findings and recalibrates severity', () => {
    const { kept, filtered } = applyVerdicts(
      [candidate('SEC-1', 'high'), candidate('SEC-2')],
      [ruling('SEC-1', 'confirmed', { severity: 'critical' }), ruling('SEC-2', 'rejected')],
    );
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatchObject({ id: 'SEC-1', severity: 'critical', originalSeverity: 'high' });
    expect(filtered[0]).toMatchObject({
      id: 'SEC-2',
      verdict: 'rejected',
      verifierNote: 'SEC-2 is rejected',
    });
  });

  it('folds duplicates into the finding they repeat', () => {
    const { kept, filtered } = applyVerdicts(
      [candidate('SEC-1'), candidate('BUG-1')],
      [ruling('SEC-1', 'confirmed'), ruling('BUG-1', 'duplicate', { duplicateOf: 'SEC-1' })],
    );
    expect(kept.map((f) => f.id)).toEqual(['SEC-1']);
    expect(kept[0].mergedIds).toEqual(['BUG-1']);
    expect(kept[0].alsoRaisedBy).toEqual(['correctness']);
    expect(filtered[0]).toMatchObject({ id: 'BUG-1', verdict: 'duplicate', duplicateOf: 'SEC-1' });
  });

  it('follows duplicate chains to the finding that is kept', () => {
    const { kept } = applyVerdicts(
      [candidate('SEC-1'), candidate('BUG-1'), candidate('PERF-1')],
      [
        ruling('SEC-1', 'confirmed'),
        ruling('BUG-1', 'duplicate', { duplicateOf: 'SEC-1' }),
        ruling('PERF-1', 'duplicate', { duplicateOf: 'BUG-1' }),
      ],
    );
    expect(kept.map((f) => f.id)).toEqual(['SEC-1']);
    expect(kept[0].mergedIds.sort()).toEqual(['BUG-1', 'PERF-1']);
  });

  it('keeps a "duplicate" whose target was rejected or does not exist', () => {
    const { kept } = applyVerdicts(
      [candidate('SEC-1'), candidate('BUG-1'), candidate('BUG-2')],
      [
        ruling('SEC-1', 'rejected'),
        ruling('BUG-1', 'duplicate', { duplicateOf: 'SEC-1' }),
        ruling('BUG-2', 'duplicate', { duplicateOf: 'SEC-99' }),
      ],
    );
    expect(kept.map((f) => [f.id, f.verdict])).toEqual([
      ['BUG-1', 'confirmed'],
      ['BUG-2', 'confirmed'],
    ]);
  });

  it('keeps one side of a circular duplicate and merges the other', () => {
    const { kept, filtered } = applyVerdicts(
      [candidate('SEC-1'), candidate('BUG-1')],
      [
        ruling('SEC-1', 'duplicate', { duplicateOf: 'BUG-1' }),
        ruling('BUG-1', 'duplicate', { duplicateOf: 'SEC-1' }),
      ],
    );
    expect(kept.map((f) => f.id)).toEqual(['SEC-1']);
    expect(kept[0].mergedIds).toEqual(['BUG-1']);
    expect(filtered.map((f) => f.id)).toEqual(['BUG-1']);
  });

  it('notes findings the verifier skipped', () => {
    const { kept } = applyVerdicts([candidate('SEC-1')], []);
    expect(kept[0]).toMatchObject({
      verdict: 'unverified',
      verifierNote: expect.stringMatching(/did not rule/),
    });
  });
});

describe('ordering and fallbacks', () => {
  const reviewed = applyVerdicts(
    [
      candidate('PERF-1', 'low'),
      candidate('SEC-2', 'high'),
      candidate('SEC-10', 'high'),
      candidate('BUG-1', 'critical'),
    ],
    null,
  ).kept;

  it('puts the lead reviewer priorities first, then severity, then ID', () => {
    expect(orderFindings(reviewed, ['PERF-1']).map((f) => f.id)).toEqual([
      'PERF-1',
      'BUG-1',
      'SEC-2',
      'SEC-10',
    ]);
  });

  it('picks a verdict from the worst severity', () => {
    expect(expectedVerdict([])).toBe('approve');
    expect(expectedVerdict([{ severity: 'low' }])).toBe('comment');
    expect(expectedVerdict([{ severity: 'low' }, { severity: 'high' }])).toBe('request_changes');
  });

  it('builds a usable review without the lead reviewer', () => {
    const review = fallbackReview(reviewed);
    expect(review.verdict).toBe('request_changes');
    expect(review.priorities[0]).toBe('BUG-1');
    expect(review.checklist[0]).toBe('Fix BUG-1: Finding BUG-1');
  });
});
