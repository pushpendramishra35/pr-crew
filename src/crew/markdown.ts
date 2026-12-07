import { ROSTER } from './roster.js';
import type { ReviewOutcome } from './types.js';

const VERDICT_LABEL = {
  approve: 'Approve',
  comment: 'Comment',
  request_changes: 'Request changes',
} as const;

function cell(text: string): string {
  return text.replace(/\|/g, '\\|').replace(/\n/g, ' ');
}

function html(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Renders the review as a GitHub comment. */
export function renderMarkdown(outcome: Omit<ReviewOutcome, 'markdown'>): string {
  const { review, findings, filtered } = outcome;
  const out: string[] = [
    `### PR Crew review: ${VERDICT_LABEL[review.verdict]}`,
    '',
    `**${review.headline}**`,
    '',
    review.summary,
    '',
  ];

  if (findings.length > 0) {
    out.push('| Severity | Where | Finding |', '| --- | --- | --- |');
    for (const f of findings) {
      const where = f.line ? `${f.file}:${f.line}` : f.file;
      out.push(`| ${f.severity} | \`${cell(where)}\` | ${cell(f.title)} (${f.id}) |`);
    }
    out.push('');
    for (const f of findings) {
      out.push(
        `<details><summary><b>${f.id}</b> ${html(f.title)}</summary>`,
        '',
        f.rationale,
        '',
        `**Fix:** ${f.suggestion}`,
        '',
        '</details>',
      );
    }
    out.push('');
  }

  if (review.strengths.length > 0) {
    out.push('**Good stuff**', '', ...review.strengths.map((s) => `- ${s}`), '');
  }
  if (review.checklist.length > 0) {
    out.push('**Before merging**', '', ...review.checklist.map((s) => `- [ ] ${s}`), '');
  }

  const ran = outcome.agents.filter((a) => a.status === 'done').length;
  const cost = outcome.usage.costUsd === null ? '' : ` · $${outcome.usage.costUsd.toFixed(3)}`;
  const dropped = filtered.length
    ? ` · ${filtered.length} finding(s) dropped by the ${ROSTER.verifier.name.toLowerCase()}`
    : '';
  out.push(`<sub>Reviewed by ${ran} agents${dropped}${cost}</sub>`);
  return out.join('\n');
}
